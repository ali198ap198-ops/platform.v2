"""Verksamhetsassistentens realtidsläge (app/services/assistant_ops.py):
tenant-isolering, rollskydd, lageravvikelser, maskinutbyte med
inhämtningstid, och briefing + chatt utan körande språkmodell."""

import uuid

from decimal import Decimal

import pytest

from conftest import TestingSessionLocal

from app.core.config import settings
from app.services import assistant_ops
from app.workshop.dependencies import WorkshopActor

from test_assistant import ROLES, rules_mode, shops  # noqa: F401 - pytest fixtures


def _model_down(monkeypatch):
    """Ollama is configured but does not answer."""
    monkeypatch.setattr(settings, "AI_PROVIDER", "ollama")

    async def refuse(**kwargs):
        raise ConnectionError("Ollama kör inte")

    monkeypatch.setattr("app.services.ollama.client.ollama_client.generate", refuse)


@pytest.fixture
def busy(shops):
    """Shop a: MK-1001 has had five jobs this year (byt snart), a spare
    machine of the same model is in stock, a pending count differs from the
    system, and an open order took more than was in stock."""
    as_, seed = shops["a"]
    admin = as_("admin")
    for _ in range(4):
        made = admin.post("/workshop/work-orders", json={
            "description": "Läcker igen", "machine_id": seed["machine"]["id"], "priority": "urgent",
        })
        assert made.status_code == 201, made.text
    warehouse = next(loc for loc in admin.get("/workshop/locations").json() if loc["is_default"])
    spare = admin.post("/workshop/parts", json={
        "article_number": "ERS-1", "name": "Ersättningsmaskin Volvo L60H", "initial_stock": 1,
        "unit_price": "100.00", "default_location_id": warehouse["id"],
    })
    assert spare.status_code == 201, spare.text
    other = admin.post("/workshop/machines", json={
        "machine_number": "MK-1999", "model": "Volvo L60H", "customer_id": seed["customer"]["id"],
    }).json()
    lone = admin.post("/workshop/machines", json={
        "machine_number": "MK-1888", "model": "Okänd modell", "customer_id": seed["customer"]["id"],
    }).json()
    counted = as_("warehouse").post("/workshop/reconciliations", json={
        "part_id": seed["part"]["id"], "actual_quantity": 4,
    })
    assert counted.status_code == 201, counted.text
    job = as_("admin").post("/workshop/work-orders", json={
        "description": "Akut slangbyte", "assigned_to": str(as_.users["tech"]),
    }).json()
    tech = as_("tech")
    assert tech.post(f"/workshop/work-orders/{job['id']}/start").status_code == 200
    assert tech.post("/workshop/withdrawals", json={
        "part_id": seed["part"]["id"], "work_order_id": job["id"], "quantity": 1,
    }).status_code == 201
    return {"as_": as_, "seed": seed, "other": other, "lone": lone, "job": job}


def _live(as_, who):
    response = as_(who).get("/assistant/briefing")
    assert response.status_code == 200, response.text
    return response.json()["live"]


def _actor(as_, who):
    return WorkshopActor(tenant_id=as_.tenant_id, user_id=as_.users[who], role=ROLES[who].value)


# ---------------------------------------------------------------------------
# Tenant-isolering och rollskydd
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("who", ["admin", "office", "warehouse", "tech"])
def test_live_state_never_shows_another_company(shops, busy, who):
    _, seed_b = shops["b"]
    text = str(_live(busy["as_"], who))
    for value in (seed_b["machine"]["id"], seed_b["part"]["id"], "MK-2002", "ART-2002"):
        assert value not in text


def test_live_state_of_the_other_company_has_none_of_the_first(shops, busy):
    as_b, _ = shops["b"]
    live = _live(as_b, "admin")
    assert "MK-1001" not in str(live) and "ERS-1" not in str(live)
    # Company b has one job on its machine: nothing to replace.
    assert live["machines"]["counts"]["byt_snart"] == 0


def test_technician_sees_no_prices_costs_or_billing(busy):
    live = _live(busy["as_"], "tech")
    assert live["sees_prices"] is False
    assert all("cost_12m" not in machine for machine in live["machines"]["items"])
    assert all(point["key"] != "billing" for point in live["today"])
    assert "\xa0kr" not in str(live) and " kr" not in str(live)


def test_office_sees_costs_and_billing(busy):
    live = _live(busy["as_"], "office")
    assert live["sees_prices"] is True
    machine = next(m for m in live["machines"]["items"] if m["label"].startswith("MK-1001"))
    # 3700 s billed as five quarters at 895 kr/h.
    assert Decimal(str(machine["cost_12m"])) == Decimal("1118.75")
    assert any(point["key"] == "billing" for point in live["today"])


def test_viewer_has_no_assistant(busy):
    assert busy["as_"]("viewer").get("/assistant/briefing").status_code == 403


# ---------------------------------------------------------------------------
# Lager och realtidsavvikelser
# ---------------------------------------------------------------------------

def test_stock_deviations_are_flagged_in_real_time(busy):
    live = _live(busy["as_"], "warehouse")
    counts = live["stock"]["counts"]
    # -2 after the seed, then one more taken for the open order: -3.
    assert counts["negative"] == 1
    assert counts["below_min"] == 1
    assert counts["order_shortages"] == 1
    assert counts["count_diffs"] == 1
    assert live["stock"]["total"] == 4
    # No balances come from the ERP yet; that is said, not invented.
    assert live["stock"]["erp"]["available"] is False
    assert counts["erp_diffs"] == 0
    texts = [item["text"] for item in live["stock"]["items"]]
    assert any("räknat 4, systemet -3 (+7 st)" in text for text in texts), texts
    assert any(busy["job"]["order_number"] in text for text in texts)


def test_count_diff_value_only_for_office(busy):
    as_ = busy["as_"]
    with TestingSessionLocal() as db:
        office = assistant_ops.stock_deviations(db, _actor(as_, "admin"))
        tech = assistant_ops.stock_deviations(db, _actor(as_, "tech"))
    count_text = next(i["text"] for i in office["items"] if i["kind"] == "count")
    assert "värde 1\xa0750,00\xa0kr" in count_text
    assert "kr" not in next(i["text"] for i in tech["items"] if i["kind"] == "count")


# ---------------------------------------------------------------------------
# Maskinutbyte och inhämtningstid
# ---------------------------------------------------------------------------

def test_classify_thresholds():
    assert assistant_ops.classify(5, Decimal("1"))[0] == "byt_snart"
    assert assistant_ops.classify(1, Decimal("40"))[0] == "byt_snart"
    assert assistant_ops.classify(3, Decimal("0"))[0] == "bevaka"
    assert assistant_ops.classify(0, Decimal("15"))[0] == "bevaka"
    status, reason = assistant_ops.classify(2, Decimal("4.5"))
    assert status == "ok" and "2 jobb och 4,5 h" in reason


def test_machine_replacement_and_pickup_time(busy):
    as_ = busy["as_"]
    with TestingSessionLocal() as db:
        fleet = {m["label"].split()[0]: m for m in assistant_ops.machines(db, _actor(as_, "tech"))}
    worn = fleet["MK-1001"]
    assert worn["status"] == "byt_snart"
    assert worn["jobs_12m"] == 5 and worn["open_orders"] == 4
    # Average of its one finished job: 3700 s ≈ 1 h.
    assert worn["pickup"]["basis"] == "maskin" and worn["pickup"]["hours"] == Decimal("1.0")
    assert [s["article_number"] for s in worn["in_stock"]] == ["ERS-1"]
    # Same model, no own history: the model's average.
    assert fleet["MK-1999"]["status"] == "ok"
    assert fleet["MK-1999"]["pickup"]["basis"] == "modell"
    # No history at all: a clearly marked standard time.
    assert fleet["MK-1888"]["pickup"] == {"hours": Decimal("3"), "basis": "schablon",
                                          "text": assistant_ops.STANDARD_TEXT}
    # The most critical machine comes first.
    with TestingSessionLocal() as db:
        assert assistant_ops.machines(db, _actor(as_, "tech"))[0]["label"].startswith("MK-1001")


def test_briefing_counts_machines_to_replace(busy):
    live = _live(busy["as_"], "admin")
    assert live["machines"]["counts"]["byt_snart"] == 1
    keys = [point["key"] for point in live["today"]]
    assert 3 <= len(keys) <= 5
    assert keys[0] in ("urgent", "late", "stock")
    assert "machines" in keys


# ---------------------------------------------------------------------------
# Utan körande Ollama
# ---------------------------------------------------------------------------

def test_briefing_works_without_ollama(busy, monkeypatch):
    _model_down(monkeypatch)
    live = _live(busy["as_"], "admin")
    assert live["stock"]["total"] == 4 and live["machines"]["counts"]["byt_snart"] == 1


def test_chat_falls_back_to_real_numbers_without_ollama(busy, monkeypatch):
    _model_down(monkeypatch)
    as_ = busy["as_"]
    response = as_("office").post("/ai/chat", json={
        "prompt": "Hur lång tid tar det att hämta in och åtgärda mest kritiska maskinen?"})
    assert response.status_code == 200, response.text
    answer = response.json()["answer"]
    assert answer.startswith("AI-motorn svarar inte just nu")
    assert "MK-1001 Volvo L60H: Byt snart" in answer
    assert "Inhämtning/byte i fält: cirka 1 h" in answer
    assert "ERS-1" in answer
    assert "MK-2002" not in answer


def test_technician_chat_fallback_has_no_prices(busy, monkeypatch):
    _model_down(monkeypatch)
    answer = busy["as_"]("tech").post("/ai/chat", json={"prompt": "Vad ska jag ta tag i först idag?"}).json()["answer"]
    assert "kr" not in answer and "ofakturerade" not in answer
    assert "lageravvikelser" in answer


@pytest.mark.parametrize("question", [
    "Vad ska jag ta tag i först idag?",
    "Vilka lageravvikelser har vi mot företagets saldo just nu?",
    "Vilka maskiner bör bytas ut snart?",
    "Hur lång tid tar det att hämta in och åtgärda mest kritiska maskinen?",
])
def test_quick_questions_answer_from_live_state_without_ollama(busy, monkeypatch, question):
    _model_down(monkeypatch)
    reply = busy["as_"]("admin").post("/assistant/ask", json={"question": question})
    assert reply.status_code == 200, reply.text
    body = reply.json()
    assert body["mode"] == "fallback"
    tools_used = {fact["tool"] for fact in body["facts"]}
    assert tools_used & {"today", "stock_deviations", "machine_replacement"}
    assert "MK-2002" not in str(body)


def test_unknown_tenant_gets_an_empty_but_valid_state():
    actor = WorkshopActor(tenant_id=uuid.uuid4(), user_id=uuid.uuid4(), role="customer_admin")
    with TestingSessionLocal() as db:
        result = assistant_ops.snapshot(db, actor)
    assert result["stock"]["total"] == 0 and result["machines"]["items"] == []
    assert result["today"][0]["key"] == "calm"


# ---------------------------------------------------------------------------
# Återkommande fel, anskaffningstid, ovanligt uttag och svinn
# ---------------------------------------------------------------------------

def test_recurring_faults_are_named_in_the_reason(busy):
    as_ = busy["as_"]
    with TestingSessionLocal() as db:
        worn = assistant_ops.machines(db, _actor(as_, "office"))[0]
    assert worn["recurring"][0] == {"text": "Läcker igen", "times": 4}
    assert "Återkommande fel: Läcker igen (4 ggr)" in worn["reason"]


def test_procurement_is_zero_days_when_the_replacement_is_in_stock(busy):
    as_ = busy["as_"]
    with TestingSessionLocal() as db:
        worn = assistant_ops.machines(db, _actor(as_, "office"))[0]
    assert worn["procurement"] == {"days": 0, "missing_data": False, "text": "0 dagar (finns i eget lager)"}


def test_procurement_uses_the_registered_lead_time_or_flags_missing_data(busy):
    as_, seed = busy["as_"], busy["seed"]
    with TestingSessionLocal() as db:
        machine = db.get(assistant_ops.MachineDB, uuid.UUID(busy["lone"]["id"]))
        missing = assistant_ops.procurement(db, as_.tenant_id, machine, [])
    # Never a guessed number.
    assert missing["days"] is None and missing["missing_data"] is True
    made = as_("admin").post("/workshop/parts", json={
        "article_number": "OKM-1", "name": "Motor Okänd modell", "unit_price": "10.00", "lead_time_days": 12,
    })
    assert made.status_code == 201, made.text
    with TestingSessionLocal() as db:
        machine = db.get(assistant_ops.MachineDB, uuid.UUID(busy["lone"]["id"]))
        found = assistant_ops.procurement(db, as_.tenant_id, machine, [])
    assert found["days"] == 12 and found["missing_data"] is False and "OKM-1" in found["text"]
    assert seed  # the shop's own data only


def test_unusually_high_usage_is_flagged(busy):
    from datetime import timedelta

    from app.workshop.common import now
    from app.workshop.models import PartWithdrawalDB

    as_, seed = busy["as_"], busy["seed"]
    part_id = uuid.UUID(seed["part"]["id"])
    with TestingSessionLocal() as db:
        withdrawal = db.query(PartWithdrawalDB).filter_by(tenant_id=as_.tenant_id, part_id=part_id).first()
        # 3 st two months ago (1 per 30 days normally), 1 + 6 now.
        old = PartWithdrawalDB(tenant_id=as_.tenant_id, part_id=part_id, work_order_id=withdrawal.work_order_id,
                               user_id=withdrawal.user_id, quantity=Decimal("3"), location_id=withdrawal.location_id,
                               shortfall=Decimal("0"), created_at=now() - timedelta(days=60))
        new = PartWithdrawalDB(tenant_id=as_.tenant_id, part_id=part_id, work_order_id=withdrawal.work_order_id,
                               user_id=withdrawal.user_id, quantity=Decimal("6"), location_id=withdrawal.location_id,
                               shortfall=Decimal("0"))
        db.add_all([old, new])
        db.commit()
        usage = assistant_ops._high_usage(db, as_.tenant_id)
    assert [u["part"].id for u in usage] == [part_id]
    assert usage[0]["baseline"] == Decimal("1") and usage[0]["recent"] >= Decimal("7")
    live = _live(as_, "warehouse")
    assert live["stock"]["counts"]["high_usage"] == 1
    assert any(i["kind"] == "high_usage" and "ovanligt högt uttag" in i["text"] for i in live["stock"]["items"])


def test_live_points_and_machines_link_to_their_source(busy):
    live = _live(busy["as_"], "office")
    linked = [point for point in live["today"] if point["source"]]
    assert linked and all(point["source"]["id"] for point in linked)
    assert all(item["source"]["kind"] == "machine" for item in live["machines"]["items"])
    tech = _live(busy["as_"], "tech")
    # A technician has no customer register: machine links are plain text.
    assert all(item["source"]["route"] is None for item in tech["machines"]["items"])
