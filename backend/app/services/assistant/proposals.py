"""Action proposals: the assistant prepares, the user approves.

Preparing a proposal reads the workshop data and saves only the proposal
(status pending) with its preview: exactly what will be done. Nothing else
changes until the user it was made for presses "Godkänn och utför"
(execute). Execute locks the proposal, checks tenant, user, role, expiry
and status again, runs the real workshop service and writes the audit
entry; proposal, change and audit entry are committed together, so a
second execute finds it executed and changes nothing. Requests sent with an
Idempotency-Key are also answered from app/core/idempotency.py when
repeated.
"""

import re
import uuid

from datetime import timedelta

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.audit.service import AuditAction, record
from app.security.models import UserDB
from app.security.permissions import ASSIGNABLE_ROLES, Permission, has_permission
from app.services.assistant import tools
from app.services.assistant.facts import Source, number, person
from app.services.assistant.models import AssistantProposalDB
from app.workshop.common import CLOSED_STATUSES, check_may_work_on, commit, now
from app.workshop.dependencies import WorkshopActor
from app.workshop.models import CustomerDB, WorkOrderDB
from app.workshop.schemas import StockCountCreate, WorkOrderCreate, WorkOrderUpdate
from app.workshop.stock_count_service import stock_count_service
from app.workshop.work_order_service import work_order_service

LIFETIME = timedelta(hours=24)

# What each kind needs, checked when it is made and again when executed.
REQUIRED = {
    "stock_count": (Permission.COUNT_STOCK,),
    "work_order": (Permission.MANAGE_WORK_ORDERS,),
    "work_text": (Permission.WORK_ON_JOBS, Permission.MANAGE_WORK_ORDERS),
}

NOT_FOUND = "Förslaget finns inte."
NOT_YOURS = "Förslaget gjordes åt en annan användare."
NOT_ALLOWED = "Din roll kan inte utföra den här åtgärden."
EXPIRED = "Förslaget har gått ut. Be assistenten om ett nytt."
CANCELLED = "Förslaget är avbrutet."
ALREADY = "Förslaget är redan utfört."


def may(actor: WorkshopActor, kind: str) -> bool:
    return any(has_permission(actor.role, permission) for permission in REQUIRED[kind])


def as_dict(proposal: AssistantProposalDB, role: str) -> dict:
    result = proposal.result
    if result is not None:
        result = Source(result["kind"], uuid.UUID(result["id"]), result["label"]).as_dict(role)
    return {
        "id": str(proposal.id),
        "kind": proposal.kind,
        "status": proposal.status,
        "title": proposal.title,
        "summary": proposal.summary,
        "preview": proposal.preview,
        "sources": [
            Source(s["kind"], uuid.UUID(s["id"]), s["label"]).as_dict(role) for s in proposal.sources
        ],
        "expires_at": proposal.expires_at,
        "result": result,
    }


def _save(db: Session, actor: WorkshopActor, kind: str, title: str, summary: str, preview: list[dict],
          params: dict, sources: list[Source]) -> dict:
    proposal = AssistantProposalDB(
        tenant_id=actor.tenant_id, user_id=actor.user_id, kind=kind, status="pending",
        title=title, summary=summary, preview=preview, params=params,
        sources=[{"kind": s.kind, "id": str(s.id), "label": s.label} for s in sources],
        expires_at=now() + LIFETIME,
    )
    db.add(proposal)
    commit(db)
    return as_dict(proposal, actor.role)


# ---------------------------------------------------------------------------
# Preparing proposals: reads workshop data, saves only the proposal
# ---------------------------------------------------------------------------

def stock_count_for_negative(db: Session, actor: WorkshopActor) -> dict | None:
    """A targeted count of every part with a negative balance."""
    if not may(actor, "stock_count"):
        return None
    negative = tools.negative_balances(db, actor.tenant_id)
    if not negative:
        return None
    parts = {}
    for part, _, _ in negative:
        parts.setdefault(part.id, part)
    name = f"Kontroll negativt saldo {now().date().isoformat()}"
    preview = [{"label": "Inventering", "value": name}, {"label": "Artiklar", "value": str(len(parts))}]
    preview += [
        {"label": f"{part.article_number} {part.name}", "value": f"{number(quantity)} {part.unit} på {location.name}"}
        for part, location, quantity in negative[:20]
    ]
    return _save(
        db, actor, "stock_count", "Skapa riktad kontrollinventering",
        f"En inventering av {len(parts)} artiklar med negativt saldo. Lagret räknar dem och den granskas som vanligt.",
        preview, {"name": name, "part_ids": [str(part_id) for part_id in parts]},
        [tools.part_source(part) for part in parts.values()][:20],
    )


def _least_loaded_technician(db: Session, actor: WorkshopActor) -> tuple[uuid.UUID, str, int] | None:
    load = (
        select(WorkOrderDB.assigned_to, func.count().label("jobs"))
        .where(WorkOrderDB.tenant_id == actor.tenant_id, WorkOrderDB.status.not_in(CLOSED_STATUSES))
        .group_by(WorkOrderDB.assigned_to)
        .subquery()
    )
    jobs = func.coalesce(load.c.jobs, 0)
    row = db.execute(
        select(UserDB.id, UserDB.email, jobs)
        .outerjoin(load, load.c.assigned_to == UserDB.id)
        .where(UserDB.tenant_id == actor.tenant_id, UserDB.is_active.is_(True),
               UserDB.role.in_([role.value for role in ASSIGNABLE_ROLES]))
        # Technicians first; an administrator only when there is none.
        .order_by(UserDB.role != "technician", jobs, UserDB.email)
    ).first()
    return (row[0], row[1], int(row[2])) if row else None


def after_colon(text: str) -> str | None:
    if ":" not in text:
        return None
    rest = text.split(":", 1)[1].strip()
    return rest or None


def work_order_draft(db: Session, actor: WorkshopActor, text: str) -> dict | None:
    """A new work order from the question: the machine it names, the text
    after a colon as the description, the technician with the fewest open
    jobs, and urgent priority if the question says so."""
    if not may(actor, "work_order"):
        return None
    machines = tools.find_machines(db, actor.tenant_id, text)
    machine = machines[0] if len(machines) == 1 else None
    description = (after_colon(text) or text.strip())[:500]
    priority = "urgent" if re.search(r"akut|brådsk|snarast|stillastående", text, re.I) else "normal"
    technician = _least_loaded_technician(db, actor)

    preview, sources = [], []
    if machine is not None:
        customer = db.scalar(select(CustomerDB).where(CustomerDB.id == machine.customer_id,
                                                      CustomerDB.tenant_id == actor.tenant_id))
        preview.append({"label": "Kund", "value": customer.name if customer else "–"})
        preview.append({"label": "Maskin", "value": f"{machine.machine_number} {machine.model}"})
        sources.append(Source("machine", machine.id, f"{machine.machine_number} {machine.model}"))
    else:
        preview.append({"label": "Maskin", "value": "Ingen vald (skriv MK-numret i frågan för att koppla en)"
                        if not machines else f"{len(machines)} maskiner matchar, ingen vald"})
    preview.append({"label": "Beskrivning", "value": description})
    preview.append({"label": "Föreslagen tekniker",
                    "value": f"{person(technician[1])} ({technician[2]} öppna jobb)" if technician else "Ingen"})
    preview.append({"label": "Prioritet", "value": "Akut" if priority == "urgent" else "Normal"})
    return _save(
        db, actor, "work_order", "Skapa arbetsorder", "En ny arbetsorder med nästa lediga ordernummer.",
        preview,
        {
            "machine_id": str(machine.id) if machine else None,
            "description": description,
            "assigned_to": str(technician[0]) if technician else None,
            "priority": priority,
        },
        sources,
    )


ORDER_NUMBER = re.compile(r"(?:order|ao|arbetsorder|jobb)\s*(?:nr\.?\s*)?#?\s*([A-Za-z0-9-]{3,})", re.I)


def find_order(db: Session, actor: WorkshopActor, text: str) -> WorkOrderDB | None:
    """The work order the text names ("order 1006"), in the caller's tenant."""
    for candidate in ORDER_NUMBER.findall(text) or re.findall(r"\b(\d{3,})\b", text):
        order = db.scalar(select(WorkOrderDB).where(
            WorkOrderDB.tenant_id == actor.tenant_id, WorkOrderDB.order_number == candidate,
        ))
        if order is not None:
            return order
    return None


def tidy(notes: str) -> str:
    """A technician's quick notes as whole sentences, without a model: one
    sentence per line, capital first letter, full stop last."""
    sentences = []
    for piece in re.split(r"[\n;]+|\s+-\s+|\.\s+", notes):
        piece = piece.strip(" -•*\t")
        if not piece:
            continue
        piece = piece[0].upper() + piece[1:]
        sentences.append(piece if piece[-1] in ".!?" else piece + ".")
    return "\n".join(sentences)


def may_write_text(actor: WorkshopActor, order: WorkOrderDB) -> bool:
    if not may(actor, "work_text") or order.status == "invoiced":
        return False
    try:
        check_may_work_on(order, actor.user_id, actor.role)
    except HTTPException:
        return False
    return True


def work_text_draft(db: Session, actor: WorkshopActor, order: WorkOrderDB, text: str, by_model: bool) -> dict | None:
    """The order's new work text, as the customer will read it."""
    if not may_write_text(actor, order):
        return None
    return _save(
        db, actor, "work_text", f"Uppdatera arbetsbeskrivning på order {order.order_number}",
        "Texten ersätter arbetsbeskrivningen som kunden ser på servicerapporten och fakturaunderlaget."
        + ("" if by_model else " Strukturerad utan AI."),
        [
            {"label": "Order", "value": f"{order.order_number} {order.description or ''}".strip()},
            {"label": "Nuvarande text", "value": order.work_text or "–"},
            {"label": "Ny text", "value": text},
        ],
        {"work_order_id": str(order.id), "text": text, "based_on": order.work_text},
        [tools.order_source(order)],
    )


# ---------------------------------------------------------------------------
# Approving and cancelling
# ---------------------------------------------------------------------------

def _locked(db: Session, actor: WorkshopActor, proposal_id: uuid.UUID) -> AssistantProposalDB:
    """The caller's proposal, locked; another company's is never found."""
    proposal = db.scalar(
        select(AssistantProposalDB)
        .where(AssistantProposalDB.id == proposal_id, AssistantProposalDB.tenant_id == actor.tenant_id)
        .with_for_update()
    )
    if proposal is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=NOT_FOUND)
    if proposal.user_id != actor.user_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=NOT_YOURS)
    return proposal


def execute(db: Session, actor: WorkshopActor, proposal_id: uuid.UUID) -> dict:
    try:
        proposal = _locked(db, actor, proposal_id)
        if not may(actor, proposal.kind):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=NOT_ALLOWED)
        if proposal.status == "executed":
            db.rollback()
            return {"status": "already_executed", "message": ALREADY,
                    "proposal": as_dict(proposal, actor.role)}
        if proposal.status == "cancelled":
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=CANCELLED)
        if proposal.expires_at < now():
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=EXPIRED)

        params = proposal.params
        proposal.status = "executed"
        proposal.executed_at = now()
        record(db, AuditAction.ASSISTANT_PROPOSAL_EXECUTED, tenant_id=actor.tenant_id, actor_id=actor.user_id,
               entity_type="assistant_proposal", entity_id=proposal.id,
               details={"kind": proposal.kind, "title": proposal.title, "params": params})
    except Exception:
        db.rollback()
        raise

    # The service commits its change together with the proposal's new
    # status and the audit entry above, or rolls all of them back.
    try:
        if proposal.kind == "stock_count":
            count = stock_count_service.create_count(db, actor.tenant_id, actor.user_id, StockCountCreate(
                name=params["name"], kind="full", part_ids=[uuid.UUID(each) for each in params["part_ids"]],
            ))
            created = Source("stock_count", count.id, count.name)
            message = f"Inventeringen \"{count.name}\" är skapad."
        elif proposal.kind == "work_order":
            order = work_order_service.create_work_order(db, actor.tenant_id, WorkOrderCreate(
                description=params["description"],
                machine_id=uuid.UUID(params["machine_id"]) if params.get("machine_id") else None,
                assigned_to=uuid.UUID(params["assigned_to"]) if params.get("assigned_to") else None,
                priority=params["priority"],
            ))
            created = tools.order_source(order)
            message = f"Arbetsorder {order.order_number} är skapad."
        else:
            order = work_order_service.update_work_order(
                db, actor.tenant_id, uuid.UUID(params["work_order_id"]), actor.user_id, actor.role,
                WorkOrderUpdate(work_text=params["text"], work_text_based_on=params["based_on"]),
            )
            created = tools.order_source(order)
            message = f"Arbetsbeskrivningen på order {order.order_number} är uppdaterad."
    except Exception:
        db.rollback()
        raise

    proposal = db.get(AssistantProposalDB, proposal_id)
    proposal.result = {"kind": created.kind, "id": str(created.id), "label": created.label}
    commit(db)
    return {"status": "executed", "message": message, "proposal": as_dict(proposal, actor.role)}


def cancel(db: Session, actor: WorkshopActor, proposal_id: uuid.UUID) -> dict:
    try:
        proposal = _locked(db, actor, proposal_id)
        if proposal.status == "executed":
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=ALREADY)
        if proposal.status == "pending":
            proposal.status = "cancelled"
            proposal.cancelled_at = now()
        commit(db)
        return as_dict(proposal, actor.role)
    except Exception:
        db.rollback()
        raise
