"""The business assistant (app/services/assistant): tenant isolation, role
protection, read-only tools, Dagens läge and answers without a language
model, and sources that point at real objects."""

import uuid

from datetime import date, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import func, select

from conftest import TestingSessionLocal

from app.audit.models import AuditLogDB
from app.core.config import settings
from app.security.permissions import UserRole
from app.services.assistant.facts import kronor
from app.services.knowledge.models import KnowledgeChunkDB, KnowledgeDocumentDB
from app.workshop.models import (
    CustomerDB,
    MachineDB,
    PartDB,
    StockCountDB,
    WorkOrderDB,
)

from test_jobs import shift_clock
from test_workshop import act_as, create_tenant, create_user


ROLES = {
    "admin": UserRole.CUSTOMER_ADMIN,
    "office": UserRole.OFFICE,
    "warehouse": UserRole.WAREHOUSE,
    "tech": UserRole.TECHNICIAN,
    "viewer": UserRole.VIEWER,
}


@pytest.fixture(autouse=True)
def rules_mode(monkeypatch):
    """No language model unless a test sets one."""
    monkeypatch.setattr(settings, "AI_PROVIDER", "none")


def _seed(as_, number: str):
    """A machine, a job done by the technician with more parts than in
    stock (negative balance), waiting for invoicing, and a late
    unassigned job."""
    admin = as_("admin")
    customer = admin.post("/workshop/customers", json={"name": f"Kund {number}"}).json()
    machine = admin.post("/workshop/machines", json={
        "machine_number": f"MK-{number}", "model": "Volvo L60H", "customer_id": customer["id"],
    }).json()
    warehouse = next(loc for loc in admin.get("/workshop/locations").json() if loc["is_default"])
    part = admin.post("/workshop/parts", json={
        "article_number": f"ART-{number}", "name": "Hydraulslang", "initial_stock": 1,
        "unit_price": "250.00", "default_location_id": warehouse["id"], "min_level": 5,
    })
    assert part.status_code == 201, part.text
    part = part.json()
    done = admin.post("/workshop/work-orders", json={
        "description": "Läckande slang", "machine_id": machine["id"], "assigned_to": str(as_.users["tech"]),
    }).json()
    tech = as_("tech")
    assert tech.post(f"/workshop/work-orders/{done['id']}/start").status_code == 200
    assert tech.post("/workshop/withdrawals", json={
        "part_id": part["id"], "work_order_id": done["id"], "quantity": 3,
    }).status_code == 201
    shift_clock(done["id"], 3700)
    assert tech.post(f"/workshop/work-orders/{done['id']}/complete",
                     json={"work_text": "bytt slang"}).status_code == 200
    late = as_("admin").post("/workshop/work-orders", json={
        "description": "Service", "planned_date": (date.today() - timedelta(days=3)).isoformat(),
    }).json()
    return {"customer": customer, "machine": machine, "part": part, "done": done, "late": late}


@pytest.fixture
def shops(client):
    """Two companies, each with one user per role and the same kind of data."""
    made = {}
    for key, number in (("a", "1001"), ("b", "2002")):
        with TestingSessionLocal() as db:
            tenant_id = create_tenant(db, name=f"Shop{key}").id
            users = {who: create_user(db, tenant_id, role=role.value).id for who, role in ROLES.items()}

        def as_(who, tenant_id=tenant_id, users=users):
            act_as(client, ROLES[who], tenant_id, users[who])
            return client
        as_.users = users
        as_.tenant_id = tenant_id
        made[key] = (as_, _seed(as_, number))
    return made


def ask(as_, who, question):
    response = as_(who).post("/assistant/ask", json={"question": question})
    assert response.status_code == 200, response.text
    return response.json()


def counts():
    with TestingSessionLocal() as db:
        return {
            model.__tablename__: db.scalar(select(func.count()).select_from(model))
            for model in (WorkOrderDB, StockCountDB, AuditLogDB, CustomerDB, MachineDB, PartDB)
        } | {
            "work_texts": tuple(db.scalars(select(WorkOrderDB.work_text).order_by(WorkOrderDB.id))),
        }


QUESTIONS = [
    "Vad ska jag ta tag i först idag?",
    "Vilka jobb väntar på fakturering?",
    "Vad behöver inventeras eller beställas?",
    "Visa historiken för MK-1001 och MK-2002",
    "Vilka partier går snart ut och vad finns i servicebilarna?",
    "Hur byter man hydraulslang på MK-1001 enligt manualen?",
]


# ---------------------------------------------------------------------------
# 1. Tenant isolation
# ---------------------------------------------------------------------------

def _ids_of(seed):
    return {str(seed[key]["id"]) for key in ("customer", "machine", "part", "done", "late")}


@pytest.mark.parametrize("who", ["admin", "office", "warehouse", "tech"])
def test_no_tool_answer_or_briefing_shows_another_company(shops, who):
    as_a, seed_a = shops["a"]
    _, seed_b = shops["b"]
    other = _ids_of(seed_b)
    for question in QUESTIONS:
        reply = ask(as_a, who, question)
        text = str(reply)
        assert not any(each in text for each in other), question
        assert "2002" not in reply["answer"], question
    briefing = as_a(who).get("/assistant/briefing").json()
    assert not any(each in str(briefing) for each in other)


# ---------------------------------------------------------------------------
# 2. Roles
# ---------------------------------------------------------------------------

def test_a_technician_never_gets_billing_amounts(shops):
    as_a, seed_a = shops["a"]
    reply = ask(as_a, "tech", "Vilka jobb väntar på fakturering? Hur mycket kr är ofakturerat?")
    assert reply["refused"] and "kontoret" in reply["refused"][0]
    assert all(fact["tool"] != "billing" for fact in reply["facts"])
    assert " kr" not in reply["answer"] and " kr" not in reply["answer"]
    briefing = as_a("tech").get("/assistant/briefing").json()
    assert all(item["key"] != "billing" for item in briefing["items"])
    assert "kr" not in str(briefing)


def test_a_technician_sees_only_own_and_unassigned_jobs(shops):
    as_a, seed_a = shops["a"]
    other = as_a("admin").post("/workshop/work-orders", json={
        "description": "Annans jobb", "assigned_to": str(as_a.users["admin"]),
    }).json()
    reply = ask(as_a, "tech", "Vilka jobb har jag?")
    assert other["id"] not in str(reply)
    assert seed_a["late"]["id"] in str(reply)  # unassigned


@pytest.mark.parametrize("path, method", [
    ("/assistant/briefing", "get"), ("/assistant/briefing/summary", "get"),
    ("/assistant/status", "get"), ("/assistant/ask", "post"),
])
def test_viewers_and_platform_admins_have_no_assistant(shops, client, path, method):
    as_a, _ = shops["a"]
    body = {"json": {"question": "Vad ska jag göra?"}} if method == "post" else {}
    assert getattr(as_a("viewer"), method)(path, **body).status_code == 403
    act_as(client, UserRole.PLATFORM_ADMIN, None, uuid.uuid4())
    assert getattr(client, method)(path, **body).status_code == 403


# ---------------------------------------------------------------------------
# 3. Tools only read; Dagens läge and answers without a model
# ---------------------------------------------------------------------------

def test_asking_changes_nothing(shops):
    as_a, _ = shops["a"]
    before = counts()
    for who in ("admin", "office", "warehouse", "tech"):
        for question in QUESTIONS:
            ask(as_a, who, question)
        as_a(who).get("/assistant/briefing")
    assert counts() == before


def test_briefing_per_role_is_exact_without_any_model(shops, monkeypatch):
    # Ollama is configured but nothing listens: the briefing does not care.
    monkeypatch.setattr(settings, "AI_PROVIDER", "ollama")
    monkeypatch.setattr(settings, "OLLAMA_BASE_URL", "http://127.0.0.1:9")
    as_a, seed_a = shops["a"]
    basis = as_a("office").get(f"/workshop/work-orders/{seed_a['done']['id']}").json()["basis"]

    office = as_a("office").get("/assistant/briefing").json()["items"]
    keys = [item["key"] for item in office]
    assert keys[:2] == ["billing", "late"] and "unassigned" in keys
    billing = office[0]
    assert billing["title"].startswith("1 jobb")
    assert kronor(Decimal(basis["net_amount"])) in billing["detail"]
    assert billing["source"] == {"kind": "work_order", "id": seed_a["done"]["id"],
                                 "label": "Order 1001 – Läckande slang",
                                 "route": f"/arbetsordrar/{seed_a['done']['id']}"}

    warehouse = {item["key"] for item in as_a("warehouse").get("/assistant/briefing").json()["items"]}
    assert {"negative", "below_min"} <= warehouse

    admin = as_a("admin").get("/assistant/briefing").json()["items"]
    assert 3 <= len(admin) <= 6

    tech = as_a("tech").get("/assistant/briefing").json()
    assert all(item["severity"] in ("high", "normal", "info") for item in tech["items"])

    summary = as_a("office").get("/assistant/briefing/summary").json()
    assert summary == {"summary": None, "model": None}


def test_an_answer_falls_back_to_facts_when_the_model_is_down(shops, monkeypatch):
    monkeypatch.setattr(settings, "AI_PROVIDER", "ollama")
    monkeypatch.setattr(settings, "OLLAMA_BASE_URL", "http://127.0.0.1:9")
    as_a, _ = shops["a"]
    reply = ask(as_a, "office", "Vilka jobb väntar på fakturering?")
    assert reply["mode"] == "fallback" and "svarar inte" in reply["notice"]
    assert "Ofakturerat värde totalt" in reply["answer"]
    assert reply["sources"]


def test_rules_mode_answers_the_same_every_time(shops):
    as_a, _ = shops["a"]
    first = ask(as_a, "warehouse", "Vad behöver inventeras eller beställas?")
    assert first["mode"] == "rules" and first["model"] is None
    assert "Saldon som är negativa: 1" in first["answer"]
    assert ask(as_a, "warehouse", "Vad behöver inventeras eller beställas?")["answer"] == first["answer"]


def test_the_model_gets_the_facts_and_only_words_them(shops, monkeypatch):
    monkeypatch.setattr(settings, "AI_PROVIDER", "ollama")
    seen = {}

    async def fake_generate(prompt=None, system_prompt=None, history=None):
        seen.update(prompt=prompt, system=system_prompt, history=history)
        return "Fakturera order 1001 först."

    from app.services.ollama.client import ollama_client
    monkeypatch.setattr(ollama_client, "generate", fake_generate)
    as_a, _ = shops["a"]
    response = as_a("office").post("/assistant/ask", json={
        "question": "Vilka jobb väntar på fakturering?",
        "history": [{"role": "user", "content": "Hej"}],
    }).json()
    assert response["mode"] == "ai" and response["answer"] == "Fakturera order 1001 först."
    assert "Ofakturerat värde totalt" in seen["prompt"]
    assert "hitta aldrig på" in seen["system"]
    assert seen["history"] == [{"role": "user", "content": "Hej"}]
    assert response["sources"]


def test_openai_compatible_provider_is_used_when_chosen(shops, monkeypatch):
    monkeypatch.setattr(settings, "AI_PROVIDER", "openai")
    monkeypatch.setattr(settings, "OPENAI_MODEL", "eu-model")

    async def fake_generate(prompt=None, system_prompt=None, history=None):
        return "Svar från EU-modellen."

    from app.services.ai_router.openai_client import openai_client
    monkeypatch.setattr(openai_client, "generate", fake_generate)
    as_a, _ = shops["a"]
    reply = ask(as_a, "office", "Vad ska jag ta tag i först idag?")
    assert (reply["answer"], reply["model"]) == ("Svar från EU-modellen.", "eu-model")
    assert as_a("office").get("/assistant/status").json() == {"provider": "openai", "model": "eu-model"}


# ---------------------------------------------------------------------------
# 4. Sources point at real objects of the caller's company
# ---------------------------------------------------------------------------

MODELS = {"work_order": WorkOrderDB, "part": PartDB, "stock_count": StockCountDB,
          "machine": MachineDB, "customer": CustomerDB}


def test_every_source_is_an_existing_object_of_the_company(shops):
    as_a, seed_a = shops["a"]
    seen = set()
    with TestingSessionLocal() as db:
        for who in ("admin", "office", "warehouse", "tech"):
            replies = [ask(as_a, who, question) for question in QUESTIONS]
            sources = [s for reply in replies for s in reply["sources"]]
            sources += [item["source"] for item in as_a(who).get("/assistant/briefing").json()["items"]
                        if item["source"]]
            for source in sources:
                model = MODELS[source["kind"]]
                found = db.get(model, uuid.UUID(source["id"]))
                assert found is not None and found.tenant_id == as_a.tenant_id, source
                seen.add(source["kind"])
    assert {"work_order", "part", "machine", "customer"} <= seen

    history = ask(as_a, "tech", "Visa historiken för MK-1001")
    labels = {s["label"] for s in history["sources"]}
    assert "MK-1001 Volvo L60H" in labels and "Order 1001" in labels


def test_routes_open_the_object_where_the_role_works_with_it(shops):
    as_a, seed_a = shops["a"]
    order_id, part_id = seed_a["done"]["id"], seed_a["part"]["id"]
    routes = {}
    for who in ("tech", "office"):
        reply = ask(as_a, who, "Visa historiken för MK-1001 och vad som behöver inventeras")
        routes[who] = {(s["kind"], s["id"]): s["route"] for s in reply["sources"]}
    assert routes["tech"][("work_order", order_id)] == f"/jobb/{order_id}"
    assert routes["office"][("work_order", order_id)] == f"/arbetsordrar/{order_id}"
    assert routes["tech"][("part", part_id)] == f"/lager/artiklar?artikel={part_id}"
    # A technician has no customer register: the machine is shown as text.
    assert routes["tech"][("machine", seed_a["machine"]["id"])] is None
    assert routes["office"][("machine", seed_a["machine"]["id"])] == "/kunder"


def test_manual_passages_are_found_without_the_embedding_model(shops, monkeypatch):
    monkeypatch.setattr(settings, "OLLAMA_BASE_URL", "http://127.0.0.1:9")
    as_a, _ = shops["a"]
    with TestingSessionLocal() as db:
        document = KnowledgeDocumentDB(tenant_id=as_a.tenant_id, uploaded_by=as_a.users["admin"],
                                       filename="L60H-manual.pdf", storage_path="x", status="processed")
        db.add(document)
        db.flush()
        db.add(KnowledgeChunkDB(document_id=document.id, tenant_id=as_a.tenant_id, chunk_index=0,
                                content="Hydraulslang byts med trycklöst system. Åtdragning 45 Nm."))
        db.commit()
        document_id = str(document.id)
    reply = ask(as_a, "tech", "Hur byter man hydraulslang på MK-1001 enligt manualen?")
    assert "Åtdragning 45 Nm" in reply["answer"]
    assert {"kind": "document", "id": document_id, "label": "L60H-manual.pdf", "route": None} in reply["sources"]
    # The other company never sees it.
    as_b, _ = shops["b"]
    assert document_id not in str(ask(as_b, "admin", "Hur byter man hydraulslang enligt manualen?"))
