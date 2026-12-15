"""The assistant's read-only tools.

Each tool reads through the workshop's own models and services, filtered
on the caller's tenant, and checks the caller's role before it reads
anything (app/security/permissions.py). Nothing here writes, and the
language model never writes SQL: it only gets the facts these functions
return.
"""

import uuid

from collections import defaultdict
from datetime import timedelta
from decimal import Decimal

from fastapi import HTTPException, status
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.security.models import UserDB
from app.security.permissions import Permission, has_permission
from app.services.assistant.facts import Source, ToolResult, kronor, number, person
from app.services.knowledge.models import KnowledgeChunkDB, KnowledgeDocumentDB
from app.workshop.common import CLOSED_STATUSES, INTERNAL_ORDER_NUMBERS
from app.workshop.dependencies import WorkshopActor
from app.workshop.field_service import machine_history
from app.workshop.lots import today
from app.workshop.models import (
    CustomerDB,
    MachineDB,
    PartDB,
    ReconciliationDB,
    StockBalanceDB,
    StockCountDB,
    StockLocationDB,
    StockLotBalanceDB,
    StockLotDB,
    WorkOrderDB,
)
from app.workshop.work_order_service import billable_hours, elapsed_seconds, priced_basis

# A batch whose best-before date is this close is "about to expire".
EXPIRY_DAYS = 30
# At most this many objects are listed per fact group.
LIST_LIMIT = 8

OFFICE_ONLY = "Den uppgiften finns bara för kontoret och administratören."

STATUS_TEXT = {
    "open": "ej påbörjad", "in_progress": "pågår", "paused": "pausad",
    "completed": "klar att fakturera", "invoiced": "fakturerad",
}


def denied(detail: str = OFFICE_ONLY) -> HTTPException:
    return HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=detail)


def plans_work(actor: WorkshopActor) -> bool:
    """Sees every job and every technician's load (office, administrator)."""
    return has_permission(actor.role, Permission.MANAGE_WORK_ORDERS)


def sees_finance(actor: WorkshopActor) -> bool:
    """Invoice amounts, prices and the billing queue."""
    return has_permission(actor.role, Permission.INVOICE)


def sees_all_vans(actor: WorkshopActor) -> bool:
    return plans_work(actor) or has_permission(actor.role, Permission.MANAGE_PARTS)


def order_source(order: WorkOrderDB) -> Source:
    label = f"Order {order.order_number}"
    if order.description:
        label += f" – {order.description[:40]}"
    return Source("work_order", order.id, label)


def part_source(part: PartDB) -> Source:
    return Source("part", part.id, f"{part.article_number} {part.name}")


def _emails(db: Session, tenant_id: uuid.UUID, ids) -> dict[uuid.UUID, str]:
    ids = {each for each in ids if each is not None}
    if not ids:
        return {}
    return dict(db.execute(
        select(UserDB.id, UserDB.email).where(UserDB.tenant_id == tenant_id, UserDB.id.in_(ids))
    ).all())


def open_orders(db: Session, actor: WorkshopActor) -> list[WorkOrderDB]:
    query = select(WorkOrderDB).where(
        WorkOrderDB.tenant_id == actor.tenant_id,
        WorkOrderDB.status.not_in(CLOSED_STATUSES),
        WorkOrderDB.order_number.not_in(INTERNAL_ORDER_NUMBERS),
    )
    if not plans_work(actor):
        query = query.where(or_(WorkOrderDB.assigned_to == actor.user_id, WorkOrderDB.assigned_to.is_(None)))
    return list(db.scalars(query.order_by(WorkOrderDB.planned_date.asc().nulls_last(), WorkOrderDB.order_number)))


# ---------------------------------------------------------------------------
# Work orders and planning
# ---------------------------------------------------------------------------

def work_orders(db: Session, actor: WorkshopActor) -> ToolResult:
    """Open, running, late and unassigned orders; the load per technician
    for the office. A technician sees their own jobs and unassigned ones."""
    result = ToolResult("work_orders", "Arbetsordrar och planering")
    orders = open_orders(db, actor)
    day = today()

    groups = {
        "Ej påbörjade": [o for o in orders if o.status == "open"],
        "Pågående eller pausade": [o for o in orders if o.status in ("in_progress", "paused")],
        "Försenade (planerat datum passerat)": [
            o for o in orders if o.planned_date is not None and o.planned_date < day
        ],
        "Otilldelade": [o for o in orders if o.assigned_to is None],
    }
    if not plans_work(actor):
        groups = {"Dina jobb": [o for o in orders if o.assigned_to == actor.user_id], **groups}
    for label, found in groups.items():
        listed = ", ".join(o.order_number for o in found[:LIST_LIMIT])
        result.add(f"{label}: {len(found)}" + (f" ({listed})" if found else ""),
                   *(order_source(o) for o in found[:LIST_LIMIT]))

    if plans_work(actor):
        load: dict[uuid.UUID, int] = defaultdict(int)
        for order in orders:
            if order.assigned_to is not None:
                load[order.assigned_to] += 1
        emails = _emails(db, actor.tenant_id, load)
        for user_id, count in sorted(load.items(), key=lambda item: (-item[1], emails.get(item[0], ""))):
            result.add(f"Beläggning {person(emails.get(user_id))}: {count} öppna jobb")
    return result


# ---------------------------------------------------------------------------
# Office and finance
# ---------------------------------------------------------------------------

def billing_queue(db: Session, actor: WorkshopActor) -> list[tuple[WorkOrderDB, dict]]:
    """The completed jobs waiting for invoicing, each with its invoice
    basis at today's prices. Office only."""
    if not sees_finance(actor):
        raise denied()
    queue = db.scalars(
        select(WorkOrderDB)
        .where(WorkOrderDB.tenant_id == actor.tenant_id, WorkOrderDB.status == "completed")
        .order_by(WorkOrderDB.completed_at.asc().nulls_last())
    )
    return [(order, priced_basis(db, actor.tenant_id, order)) for order in queue]


def billing(db: Session, actor: WorkshopActor) -> ToolResult:
    """The billing queue: completed jobs, the exact uninvoiced value
    (excluding VAT) and jobs whose hours or prices deviate. Office only."""
    queue = billing_queue(db, actor)
    result = ToolResult("billing", "Fakturering")
    total = sum((basis["net_amount"] for _, basis in queue), Decimal("0"))
    result.add(f"Klara jobb som väntar på fakturering: {len(queue)}")
    result.add(f"Ofakturerat värde totalt: {kronor(total)} exkl. moms")
    deviations = []
    for order, basis in queue:
        result.add(f"Order {order.order_number}: {kronor(basis['net_amount'])} exkl. moms", order_source(order))
        reasons = []
        worked = billable_hours(elapsed_seconds(order))
        if order.billed_hours is not None and Decimal(order.billed_hours) != worked:
            reasons.append(f"timmar ändrade från {number(worked)} till {number(order.billed_hours)} h")
        if basis["unpriced"]:
            reasons.append(f"{basis['unpriced']} rad(er) utan pris")
        adjusted = sum(1 for line in basis["lines"] if line["price_adjusted"])
        if adjusted:
            reasons.append(f"{adjusted} rad(er) med justerat pris")
        if reasons:
            deviations.append((order, reasons))
    for order, reasons in deviations:
        result.add(f"Avvikelse order {order.order_number}: " + "; ".join(reasons), order_source(order))
    if queue and not deviations:
        result.add("Inga avvikande timmar eller priser i kön.")
    return result


# ---------------------------------------------------------------------------
# Stock and service vans
# ---------------------------------------------------------------------------

def negative_balances(db: Session, tenant_id: uuid.UUID) -> list[tuple[PartDB, StockLocationDB, Decimal]]:
    return [
        (part, location, quantity)
        for part, location, quantity in db.execute(
            select(PartDB, StockLocationDB, StockBalanceDB.quantity)
            .join(StockBalanceDB, (StockBalanceDB.part_id == PartDB.id) & (StockBalanceDB.tenant_id == PartDB.tenant_id))
            .join(StockLocationDB, StockLocationDB.id == StockBalanceDB.location_id)
            .where(StockBalanceDB.tenant_id == tenant_id, StockBalanceDB.quantity < 0)
            .order_by(StockBalanceDB.quantity, PartDB.article_number)
        ).all()
    ]


def below_minimum(db: Session, tenant_id: uuid.UUID) -> list[tuple[PartDB, Decimal]]:
    """Parts whose total stock (every location) is below their minimum."""
    total = (
        select(StockBalanceDB.part_id, func.sum(StockBalanceDB.quantity).label("quantity"))
        .where(StockBalanceDB.tenant_id == tenant_id)
        .group_by(StockBalanceDB.part_id)
        .subquery()
    )
    quantity = func.coalesce(total.c.quantity, 0)
    return [
        (part, Decimal(found))
        for part, found in db.execute(
            select(PartDB, quantity)
            .outerjoin(total, total.c.part_id == PartDB.id)
            .where(PartDB.tenant_id == tenant_id, PartDB.min_level.is_not(None), quantity < PartDB.min_level)
            .order_by(PartDB.article_number)
        ).all()
    ]


def expiring_lots(db: Session, tenant_id: uuid.UUID) -> list[tuple[PartDB, StockLotDB, Decimal]]:
    """Batches in stock whose best-before date is within EXPIRY_DAYS (or
    passed)."""
    limit = today() + timedelta(days=EXPIRY_DAYS)
    return [
        (part, lot, Decimal(quantity))
        for part, lot, quantity in db.execute(
            select(PartDB, StockLotDB, func.sum(StockLotBalanceDB.quantity))
            .join(StockLotDB, (StockLotDB.part_id == PartDB.id) & (StockLotDB.tenant_id == PartDB.tenant_id))
            .join(StockLotBalanceDB, StockLotBalanceDB.lot_id == StockLotDB.id)
            .where(StockLotDB.tenant_id == tenant_id, StockLotDB.best_before.is_not(None),
                   StockLotDB.best_before <= limit)
            .group_by(PartDB.id, StockLotDB.id)
            .having(func.sum(StockLotBalanceDB.quantity) > 0)
            .order_by(StockLotDB.best_before)
        ).all()
    ]


def counts_to_review(db: Session, tenant_id: uuid.UUID) -> list[StockCountDB]:
    return list(db.scalars(
        select(StockCountDB)
        .where(StockCountDB.tenant_id == tenant_id, StockCountDB.status == "review")
        .order_by(StockCountDB.submitted_at)
    ))


def pending_reconciliations(db: Session, tenant_id: uuid.UUID) -> list[ReconciliationDB]:
    return list(db.scalars(
        select(ReconciliationDB)
        .where(ReconciliationDB.tenant_id == tenant_id, ReconciliationDB.status == "pending")
        .order_by(ReconciliationDB.created_at)
    ))


def van_of(db: Session, actor: WorkshopActor) -> StockLocationDB | None:
    return db.scalar(select(StockLocationDB).where(
        StockLocationDB.tenant_id == actor.tenant_id,
        StockLocationDB.technician_id == actor.user_id,
        StockLocationDB.archived_at.is_(None),
    ))


def van_shortages(db: Session, tenant_id: uuid.UUID, van: StockLocationDB) -> list[tuple[PartDB, Decimal]]:
    """Parts in the van with nothing left, or less than nothing."""
    return [
        (part, Decimal(quantity))
        for part, quantity in db.execute(
            select(PartDB, StockBalanceDB.quantity)
            .join(StockBalanceDB, StockBalanceDB.part_id == PartDB.id)
            .where(StockBalanceDB.tenant_id == tenant_id, StockBalanceDB.location_id == van.id,
                   (StockBalanceDB.quantity <= 0) | StockBalanceDB.needs_count)
            .order_by(PartDB.article_number)
        ).all()
    ]


def stock(db: Session, actor: WorkshopActor) -> ToolResult:
    """Negative balances, parts below minimum, counts and single counts
    waiting for review, batches about to expire, and the vans against the
    main stock. No prices. A technician sees their own van only."""
    result = ToolResult("stock", "Lager och servicebilar")
    tenant_id = actor.tenant_id

    negative = negative_balances(db, tenant_id)
    result.add(f"Saldon som är negativa: {len(negative)}")
    for part, location, quantity in negative[:LIST_LIMIT]:
        result.add(f"{part.article_number} {part.name}: {number(quantity)} {part.unit} på {location.name}",
                   part_source(part))

    low = below_minimum(db, tenant_id)
    result.add(f"Artiklar under miniminivå: {len(low)}")
    for part, quantity in low[:LIST_LIMIT]:
        result.add(f"{part.article_number} {part.name}: {number(quantity)} av minst {number(part.min_level)} {part.unit}",
                   part_source(part))

    lots = expiring_lots(db, tenant_id)
    expired = sum(1 for _, lot, _ in lots if lot.best_before < today())
    result.add(f"Partier som redan har gått ut: {expired}; som går ut inom {EXPIRY_DAYS} dagar: {len(lots) - expired}")
    for part, lot, quantity in lots[:LIST_LIMIT]:
        result.add(f"{part.article_number} {part.name}, parti {lot.number}: bäst före {lot.best_before.isoformat()}, "
                   f"{number(quantity)} {part.unit} i lager", part_source(part))

    counts = list(db.scalars(
        select(StockCountDB).where(StockCountDB.tenant_id == tenant_id, StockCountDB.status.in_(("counting", "review")))
        .order_by(StockCountDB.created_at)
    ))
    result.add(f"Öppna inventeringar: {len(counts)} "
               f"(varav {sum(1 for c in counts if c.status == 'review')} väntar på granskning)",
               *(Source("stock_count", c.id, c.name) for c in counts[:LIST_LIMIT]))
    pending = pending_reconciliations(db, tenant_id)
    result.add(f"Avstämningar som väntar på granskning: {len(pending)}",
               *(Source("reconciliation", r.id, "Avstämning") for r in pending[:LIST_LIMIT]))

    _vans(db, actor, result)
    return result


def _vans(db: Session, actor: WorkshopActor, result: ToolResult) -> None:
    query = select(StockLocationDB).where(
        StockLocationDB.tenant_id == actor.tenant_id, StockLocationDB.kind == "vehicle",
        StockLocationDB.archived_at.is_(None),
    )
    if not sees_all_vans(actor):
        query = query.where(StockLocationDB.technician_id == actor.user_id)
    vans = list(db.scalars(query.order_by(StockLocationDB.name)))
    if not vans:
        result.add("Ingen servicebil registrerad." if not sees_all_vans(actor) else "Inga servicebilar registrerade.")
        return

    in_vans = {
        (part_id, location_id): Decimal(quantity)
        for part_id, location_id, quantity in db.execute(
            select(StockBalanceDB.part_id, StockBalanceDB.location_id, StockBalanceDB.quantity)
            .where(StockBalanceDB.tenant_id == actor.tenant_id,
                   StockBalanceDB.location_id.in_([van.id for van in vans]))
        )
    }
    part_ids = {part_id for part_id, _ in in_vans}
    parts = {
        part.id: part for part in db.scalars(
            select(PartDB).where(PartDB.tenant_id == actor.tenant_id, PartDB.id.in_(part_ids))
        )
    } if part_ids else {}
    main = {
        part_id: Decimal(quantity)
        for part_id, quantity in db.execute(
            select(StockBalanceDB.part_id, func.sum(StockBalanceDB.quantity))
            .join(StockLocationDB, StockLocationDB.id == StockBalanceDB.location_id)
            .where(StockBalanceDB.tenant_id == actor.tenant_id, StockLocationDB.kind != "vehicle",
                   StockBalanceDB.part_id.in_(part_ids))
            .group_by(StockBalanceDB.part_id)
        )
    } if part_ids else {}

    for van in vans:
        rows = sorted(
            ((parts[part_id], quantity) for (part_id, location_id), quantity in in_vans.items()
             if location_id == van.id and part_id in parts),
            key=lambda row: (row[1], row[0].article_number),
        )
        result.add(f"Artiklar i {van.name}: {len(rows)}")
        for part, quantity in rows[:LIST_LIMIT]:
            result.add(
                f"{van.name}: {part.article_number} {part.name} {number(quantity)} {part.unit} "
                f"(huvudlager {number(main.get(part.id, Decimal('0')))} {part.unit})",
                part_source(part),
            )


# ---------------------------------------------------------------------------
# Customers and machine cards
# ---------------------------------------------------------------------------

def find_machines(db: Session, tenant_id: uuid.UUID, text: str) -> list[MachineDB]:
    """Machines the text names by machine number (MK-nr), registration
    number or their customer's name."""
    machines = list(db.execute(
        select(MachineDB, CustomerDB.name)
        .join(CustomerDB, CustomerDB.id == MachineDB.customer_id)
        .where(MachineDB.tenant_id == tenant_id)
    ).all())
    lowered = text.lower()
    found = []
    for machine, customer_name in machines:
        names = [machine.machine_number, machine.registration_number, customer_name]
        if any(name and len(name) >= 3 and name.lower() in lowered for name in names):
            found.append(machine)
    return found


def machine_card(db: Session, actor: WorkshopActor, text: str) -> ToolResult:
    """The full history of the machines (or the customer's machines) the
    question names: earlier jobs, parts fitted and what was written."""
    result = ToolResult("machine_history", "Kunder och maskinkort")
    machines = find_machines(db, actor.tenant_id, text)
    if not machines:
        result.add("Ingen maskin eller kund i frågan hittades. Ange MK-nummer, registreringsnummer eller kundnamn.")
        return result
    customers = {
        c.id: c for c in db.scalars(
            select(CustomerDB).where(CustomerDB.tenant_id == actor.tenant_id,
                                     CustomerDB.id.in_({m.customer_id for m in machines}))
        )
    }
    for machine in machines[:LIST_LIMIT]:
        customer = customers.get(machine.customer_id)
        machine_src = Source("machine", machine.id, f"{machine.machine_number} {machine.model}")
        customer_src = Source("customer", customer.id, customer.name) if customer else None
        result.add(f"Maskin {machine.machine_number} {machine.model}"
                   + (f", årsmodell {machine.year}" if machine.year else "")
                   + (f", kund {customer.name}" if customer else ""),
                   *(s for s in (machine_src, customer_src) if s))
        if machine.notes:
            result.add(f"Anteckning på maskinkortet {machine.machine_number}: {machine.notes}", machine_src)
        open_jobs = list(db.scalars(select(WorkOrderDB).where(
            WorkOrderDB.tenant_id == actor.tenant_id, WorkOrderDB.machine_id == machine.id,
            WorkOrderDB.status.not_in(CLOSED_STATUSES),
        )))
        for order in open_jobs:
            result.add(f"Öppen order {order.order_number} ({STATUS_TEXT[order.status]}): {order.description or ''}",
                       order_source(order))
        history = machine_history(db, actor.tenant_id, machine.id)
        result.add(f"Tidigare jobb på {machine.machine_number}: {len(history)}")
        for job in history[:LIST_LIMIT]:
            when = job["completed_at"].date().isoformat() if job["completed_at"] else "okänt datum"
            parts = ", ".join(f"{number(p['quantity'])} {p['unit']} {p['name']} ({p['article_number']})"
                              for p in job["parts"]) or "inga delar"
            result.add(f"Order {job['order_number']} {when}: {job['text'] or 'ingen text'}. Delar: {parts}",
                       Source("work_order", job["work_order_id"], f"Order {job['order_number']}"))
    return result


# ---------------------------------------------------------------------------
# Knowledge base (uploaded manuals)
# ---------------------------------------------------------------------------

def _keyword_chunks(db: Session, tenant_id: uuid.UUID, text: str, limit: int) -> list[KnowledgeChunkDB]:
    """Without the embedding model: chunks that share the most words with
    the question."""
    words = {word.strip("?.,!:;").lower() for word in text.split()}
    words = {word for word in words if len(word) >= 4}
    if not words:
        return []
    chunks = list(db.scalars(
        select(KnowledgeChunkDB)
        .where(KnowledgeChunkDB.tenant_id == tenant_id,
               or_(*(KnowledgeChunkDB.content.ilike(f"%{word}%") for word in words)))
        .limit(200)
    ))
    chunks.sort(key=lambda chunk: -sum(word in chunk.content.lower() for word in words))
    return chunks[:limit]


async def manuals(db: Session, actor: WorkshopActor, text: str, limit: int = 3) -> ToolResult:
    """Passages from the company's uploaded manuals: by meaning with the
    embedding model, else by shared words."""
    from app.services.knowledge.search_service import knowledge_search_service

    result = ToolResult("manuals", "Manualer och dokument")
    passages: list[tuple[uuid.UUID, str]] = []
    try:
        found = await knowledge_search_service.search(db=db, tenant_id=actor.tenant_id, query=text, limit=limit)
        passages = [(uuid.UUID(item["document_id"]), item["content"]) for item in found if item["score"] > 0.3]
    except Exception:
        passages = [(chunk.document_id, chunk.content) for chunk in _keyword_chunks(db, actor.tenant_id, text, limit)]
    if not passages:
        result.add("Inget i de uppladdade manualerna matchar frågan.")
        return result
    names = dict(db.execute(
        select(KnowledgeDocumentDB.id, KnowledgeDocumentDB.filename).where(
            KnowledgeDocumentDB.tenant_id == actor.tenant_id,
            KnowledgeDocumentDB.id.in_({document_id for document_id, _ in passages}),
        )
    ).all())
    for document_id, content in passages:
        if document_id not in names:
            continue
        excerpt = " ".join(content.split())[:600]
        result.add(f"Ur {names[document_id]}: {excerpt}", Source("document", document_id, names[document_id]))
    return result
