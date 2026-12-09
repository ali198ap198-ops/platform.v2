"""Assistant action proposals: nothing changes before approval, tenant and
role checked when made and when executed, executed once, audited."""

import uuid

from datetime import timedelta

import pytest
from sqlalchemy import func, select

from conftest import TestingSessionLocal

from app.audit.models import AuditLogDB
from app.security.auth import create_access_token
from app.services.assistant.models import AssistantProposalDB
from app.workshop.common import now
from app.workshop.models import StockCountDB, WorkOrderDB

from test_assistant import ask, counts, rules_mode, shops  # noqa: F401


COUNT = "Skapa kontrollinventering för negativa saldon"
ORDER = "Skapa arbetsorder för MK-1001: byt hydraulslang, akut"
TEXT = "Skriv servicerapport för order 1001: bytt slang; provkört ok"


def propose(as_, who, question):
    [proposal] = ask(as_, who, question)["proposals"]
    assert proposal["status"] == "pending"
    return proposal


def execute(as_, who, proposal, **kwargs):
    return as_(who).post(f"/assistant/proposals/{proposal['id']}/execute", **kwargs)


def executed_entries():
    with TestingSessionLocal() as db:
        return list(db.scalars(select(AuditLogDB).where(AuditLogDB.action == "assistant.proposal_executed")))


def proposal_row(proposal_id):
    with TestingSessionLocal() as db:
        return db.get(AssistantProposalDB, uuid.UUID(proposal_id))


# ---------------------------------------------------------------------------
# Nothing changes before approval
# ---------------------------------------------------------------------------

def test_preparing_proposals_saves_only_the_proposals(shops):
    as_a, _ = shops["a"]
    before = counts()
    made = [propose(as_a, "warehouse", COUNT), propose(as_a, "office", ORDER), propose(as_a, "tech", TEXT)]
    assert counts() == before
    assert {p["kind"] for p in made} == {"stock_count", "work_order", "work_text"}
    assert all(proposal_row(p["id"]).status == "pending" for p in made)


def test_a_cancelled_proposal_can_never_be_executed(shops):
    as_a, _ = shops["a"]
    proposal = propose(as_a, "office", ORDER)
    before = counts()
    cancelled = as_a("office").post(f"/assistant/proposals/{proposal['id']}/cancel")
    assert cancelled.status_code == 200 and cancelled.json()["status"] == "cancelled"
    assert execute(as_a, "office", proposal).status_code == 409
    assert counts() == before


def test_an_expired_proposal_is_refused(shops):
    as_a, _ = shops["a"]
    proposal = propose(as_a, "warehouse", COUNT)
    with TestingSessionLocal() as db:
        db.get(AssistantProposalDB, uuid.UUID(proposal["id"])).expires_at = now() - timedelta(minutes=1)
        db.commit()
    before = counts()
    assert execute(as_a, "warehouse", proposal).status_code == 409
    assert counts() == before


# ---------------------------------------------------------------------------
# Tenant and role, when made and when executed
# ---------------------------------------------------------------------------

def test_another_company_cannot_see_execute_or_cancel_a_proposal(shops):
    as_a, _ = shops["a"]
    as_b, _ = shops["b"]
    proposal = propose(as_a, "admin", COUNT)
    before = counts()
    assert execute(as_b, "admin", proposal).status_code == 404
    assert as_b("admin").post(f"/assistant/proposals/{proposal['id']}/cancel").status_code == 404
    assert counts() == before and proposal_row(proposal["id"]).status == "pending"


def test_only_the_user_it_was_made_for_may_execute_it(shops):
    as_a, _ = shops["a"]
    proposal = propose(as_a, "office", ORDER)
    for who in ("admin", "tech", "warehouse"):
        assert execute(as_a, who, proposal).status_code == 403
    assert proposal_row(proposal["id"]).status == "pending"


def test_a_technician_gets_no_office_or_warehouse_proposals(shops):
    as_a, _ = shops["a"]
    assert ask(as_a, "tech", ORDER)["proposals"] == []
    assert ask(as_a, "tech", COUNT)["proposals"] == []
    # Nor one for someone else's job.
    other = as_a("admin").post("/workshop/work-orders", json={
        "description": "Annans", "assigned_to": str(as_a.users["admin"]),
    }).json()
    assert ask(as_a, "tech", f"Skriv servicerapport för order {other['order_number']}: klart")["proposals"] == []


def test_a_technician_cannot_execute_an_office_action_even_if_one_exists(shops):
    as_a, _ = shops["a"]
    with TestingSessionLocal() as db:
        row = AssistantProposalDB(
            tenant_id=as_a.tenant_id, user_id=as_a.users["tech"], kind="work_order", status="pending",
            title="x", summary="x", preview=[], sources=[], expires_at=now() + timedelta(hours=1),
            params={"machine_id": None, "description": "x", "assigned_to": None, "priority": "normal"},
        )
        db.add(row)
        db.commit()
        proposal_id = str(row.id)
    before = counts()
    assert execute(as_a, "tech", {"id": proposal_id}).status_code == 403
    assert counts() == before


# ---------------------------------------------------------------------------
# Executed once, audited
# ---------------------------------------------------------------------------

def test_an_approved_count_is_created_once_and_audited(shops):
    as_a, seed_a = shops["a"]
    proposal = propose(as_a, "warehouse", COUNT)
    assert any(row["label"].startswith("ART-1001") for row in proposal["preview"])

    first = execute(as_a, "warehouse", proposal)
    assert first.status_code == 200, first.text
    body = first.json()
    assert body["status"] == "executed" and body["proposal"]["status"] == "executed"
    result = body["proposal"]["result"]
    assert result["kind"] == "stock_count"
    assert result["route"] == f"/lager/inventering?inventering={result['id']}"

    again = execute(as_a, "warehouse", proposal)
    assert again.status_code == 200 and again.json()["status"] == "already_executed"
    assert again.json()["proposal"]["result"]["id"] == result["id"]

    with TestingSessionLocal() as db:
        count = db.get(StockCountDB, uuid.UUID(result["id"]))
        assert count.tenant_id == as_a.tenant_id
        assert {line.part_id for line in count.lines} == {uuid.UUID(seed_a["part"]["id"])}
        assert db.scalar(select(func.count()).select_from(StockCountDB)) == 1
    [entry] = executed_entries()
    assert (entry.tenant_id, entry.actor_id, str(entry.entity_id), entry.details["kind"]) == (
        as_a.tenant_id, as_a.users["warehouse"], proposal["id"], "stock_count",
    )


def test_a_repeated_request_with_the_same_key_is_answered_from_the_record(shops):
    as_a, _ = shops["a"]
    proposal = propose(as_a, "office", ORDER)
    # The key is recorded for a signed-in user (a real access token).
    key = {"Idempotency-Key": str(uuid.uuid4()),
           "Authorization": f"Bearer {create_access_token(str(as_a.users['office']))}"}
    first = execute(as_a, "office", proposal, headers=key)
    replay = execute(as_a, "office", proposal, headers=key)
    assert replay.headers.get("Idempotent-Replayed") == "true"
    assert replay.json() == first.json()
    with TestingSessionLocal() as db:
        assert db.scalar(select(func.count()).select_from(WorkOrderDB).where(
            WorkOrderDB.description == "byt hydraulslang, akut")) == 1
    assert len(executed_entries()) == 1


def test_an_approved_work_order_matches_its_preview(shops):
    as_a, seed_a = shops["a"]
    proposal = propose(as_a, "office", ORDER)
    preview = {row["label"]: row["value"] for row in proposal["preview"]}
    assert preview["Maskin"].startswith("MK-1001") and preview["Prioritet"] == "Akut"
    result = execute(as_a, "office", proposal).json()["proposal"]["result"]
    with TestingSessionLocal() as db:
        order = db.get(WorkOrderDB, uuid.UUID(result["id"]))
        assert (str(order.machine_id), order.description, order.priority, order.tenant_id) == (
            seed_a["machine"]["id"], "byt hydraulslang, akut", "urgent", as_a.tenant_id,
        )
        assert order.assigned_to is not None


def test_a_service_report_text_changes_only_when_approved(shops):
    as_a, seed_a = shops["a"]
    path = f"/workshop/work-orders/{seed_a['done']['id']}"
    proposal = propose(as_a, "tech", TEXT)
    preview = {row["label"]: row["value"] for row in proposal["preview"]}
    assert preview["Ny text"] == "Bytt slang.\nProvkört ok."
    assert as_a("tech").get(path).json()["work_order"]["work_text"] == "bytt slang"
    assert execute(as_a, "tech", proposal).status_code == 200
    assert as_a("tech").get(path).json()["work_order"]["work_text"] == "Bytt slang.\nProvkört ok."


@pytest.mark.parametrize("question, who", [(COUNT, "warehouse"), (ORDER, "office")])
def test_a_refused_execution_leaves_the_proposal_pending(shops, question, who):
    as_a, seed_a = shops["a"]
    proposal = propose(as_a, who, question)
    # The machine or the negative stock is gone before approval.
    with TestingSessionLocal() as db:
        row = db.get(AssistantProposalDB, uuid.UUID(proposal["id"]))
        row.params = {**row.params, "machine_id": str(uuid.uuid4())} if who == "office" else {
            **row.params, "part_ids": [str(uuid.uuid4())]}
        db.commit()
    before = counts()
    assert execute(as_a, who, proposal).status_code in (404, 409, 422)
    assert counts() == before
    assert proposal_row(proposal["id"]).status == "pending"
