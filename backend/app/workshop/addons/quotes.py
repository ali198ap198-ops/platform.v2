"""Quotes in versions, and what was approved against what was fitted.

A version that has been sent never changes. Once the customer has approved
one, material that it does not hold puts the ordinary hold on the order's
invoice until the customer has said yes: a dearer part cannot slip through.
"""

import uuid

from collections import defaultdict
from decimal import Decimal

from sqlalchemy import event, func, select
from sqlalchemy.orm import Session

from app.workshop import approval, billing
from app.workshop.addons import schemas
from app.workshop.addons.models import AddonQuoteDB, AddonQuoteLineDB, AddonSwitchDB
from app.workshop.addons.shared import ZERO, comma, exact, guarded, log, named, people, quantity
from app.workshop.common import check_quantity, commit, conflict, get_work_order, not_found, now
from app.workshop.dependencies import WorkshopActor
from app.workshop.models import PartDB, PartReturnDB, PartWithdrawalDB, WorkOrderInvoiceHoldDB, WorkOrderPlannedPartDB


NOT_DRAFT = "Only a draft can be changed or sent"
NOT_SENT = "Only a sent quote can be approved or rejected"
DRAFT_EXISTS = "There is already a draft. Send it or change it first."
ORDER_INVOICED = "The work order is invoiced"
# Names the hold among the order's holds.
HOLD = "Kundens godkännande av offert"


def _rows(db: Session, tenant_id: uuid.UUID, order_id: uuid.UUID) -> tuple[list[AddonQuoteDB], dict]:
    quotes = list(db.scalars(select(AddonQuoteDB).where(
        AddonQuoteDB.tenant_id == tenant_id, AddonQuoteDB.work_order_id == order_id).order_by(AddonQuoteDB.version.desc())))
    lines = defaultdict(list)
    for line in db.scalars(select(AddonQuoteLineDB).where(
            AddonQuoteLineDB.tenant_id == tenant_id, AddonQuoteLineDB.quote_id.in_([row.id for row in quotes]))
            .order_by(AddonQuoteLineDB.position)):
        lines[line.quote_id].append(line)
    return quotes, lines


def _line_key(line: AddonQuoteLineDB):
    return (line.kind, line.part_id or line.description.casefold())


def _changes(new: list[AddonQuoteLineDB], old: list[AddonQuoteLineDB]) -> list[dict]:
    """What differs from the approved version, row by row."""
    before, after = {_line_key(line): line for line in old}, {_line_key(line): line for line in new}
    found = []
    for key in [*after, *(key for key in before if key not in after)]:
        one, other = before.get(key), after.get(key)
        if one and other and (one.quantity, one.unit_price) == (other.quantity, other.unit_price):
            continue
        row = other or one
        found.append({"kind": row.kind, "description": row.description, "unit": row.unit,
                      "change": "changed" if one and other else "added" if other else "removed",
                      "old_quantity": quantity(one.quantity) if one else None, "new_quantity": quantity(other.quantity) if other else None,
                      "before": one.unit_price if one else None, "after": other.unit_price if other else None,
                      "difference_value": (other.amount if other else Decimal("0.00")) - (one.amount if one else Decimal("0.00"))})
    return found


def _approved(db: Session, tenant_id: uuid.UUID, order_id: uuid.UUID) -> AddonQuoteDB | None:
    return db.scalar(select(AddonQuoteDB).where(
        AddonQuoteDB.tenant_id == tenant_id, AddonQuoteDB.work_order_id == order_id, AddonQuoteDB.status == "approved")
        .order_by(AddonQuoteDB.version.desc()).limit(1))


def _material(db: Session, tenant_id: uuid.UUID, order_id: uuid.UUID) -> tuple[dict, dict]:
    sums = []
    for model in (PartWithdrawalDB, PartReturnDB):
        sums.append(dict(db.execute(select(model.part_id, func.sum(model.quantity)).where(
            model.tenant_id == tenant_id, model.work_order_id == order_id).group_by(model.part_id)).all()))
    return sums[0], sums[1]


def _beyond(db: Session, tenant_id: uuid.UUID, order_id: uuid.UUID, quote: AddonQuoteDB) -> dict[uuid.UUID, Decimal]:
    """Part id -> how much more is used than the customer has approved."""
    allowed = defaultdict(lambda: ZERO)
    for line in db.scalars(select(AddonQuoteLineDB).where(AddonQuoteLineDB.quote_id == quote.id, AddonQuoteLineDB.part_id.is_not(None))):
        allowed[line.part_id] += line.quantity
    taken, back = _material(db, tenant_id, order_id)
    return {part_id: used - back.get(part_id, ZERO) - allowed[part_id] for part_id, used in taken.items()
            if used - back.get(part_id, ZERO) > allowed[part_id]}


def shown(db: Session, actor: WorkshopActor, order_id: uuid.UUID) -> dict:
    order = get_work_order(db, actor.tenant_id, order_id)
    quotes, lines = _rows(db, actor.tenant_id, order.id)
    approved = next((row for row in quotes if row.status == "approved"), None)
    names = people(db, (user for row in quotes for user in (row.created_by, row.decided_by)))
    parts = named(db, PartDB, actor.tenant_id, (part for each in lines.values() for line in each for part in (line.part_id, line.replaces_part_id)))
    versions = []
    for row in quotes:
        net = sum((line.amount for line in lines[row.id]), Decimal("0.00"))
        # Against the last version the customer had approved before this one.
        earlier = next((each for each in quotes if each.version < row.version and each.decided_at and each.status in ("approved", "superseded")), None)
        versions.append({
            "id": row.id, "version": row.version, "status": row.status, "note": row.note, "created_by": names.get(row.created_by),
            "created_at": row.created_at, "sent_at": row.sent_at, "decided_at": row.decided_at, "decided_name": row.decided_name,
            "decided_how": row.decided_how, "decided_by": names.get(row.decided_by), "vat_percent": row.vat_percent, "net_amount": net,
            "vat_amount": billing.money(net * row.vat_percent / 100), "total_amount": net + billing.money(net * row.vat_percent / 100),
            "compared_with_version": earlier.version if earlier else None,
            "changes": _changes(lines[row.id], lines[earlier.id]) if earlier else [],
            "lines": [{"kind": line.kind, "part_id": line.part_id, "article_number": parts[line.part_id].article_number if line.part_id else None,
                       "replaces_part_id": line.replaces_part_id,
                       "replaces": parts[line.replaces_part_id].article_number if line.replaces_part_id else None,
                       "description": line.description, "quantity": quantity(line.quantity), "unit": line.unit, "unit_price": line.unit_price,
                       "amount": line.amount} for line in lines[row.id]],
        })
    taken, back = _material(db, actor.tenant_id, order.id)
    planned = dict(db.execute(select(WorkOrderPlannedPartDB.part_id, WorkOrderPlannedPartDB.quantity).where(
        WorkOrderPlannedPartDB.tenant_id == actor.tenant_id, WorkOrderPlannedPartDB.work_order_id == order.id)).all())
    allowed = defaultdict(lambda: ZERO)
    for line in lines[approved.id] if approved else []:
        if line.part_id:
            allowed[line.part_id] += line.quantity
    compared = named(db, PartDB, actor.tenant_id, {*taken, *allowed, *planned})
    return exact({
        "work_order_id": order.id, "order_number": order.order_number, "order_status": order.status, "versions": versions,
        "approved_version": approved.version if approved else None,
        "comparison": [{
            "part_id": part.id, "article_number": part.article_number, "part_name": part.name, "unit": part.unit,
            "approved": quantity(allowed[part.id]), "planned": quantity(planned.get(part.id, ZERO)), "taken": quantity(taken.get(part.id, ZERO)),
            "returned": quantity(back.get(part.id, ZERO)), "used": quantity(taken.get(part.id, ZERO) - back.get(part.id, ZERO)),
            "needs_approval": approved is not None and taken.get(part.id, ZERO) - back.get(part.id, ZERO) > allowed[part.id],
        } for part in sorted(compared.values(), key=lambda each: each.name.lower())],
        "waits_for_customer": db.scalar(select(WorkOrderInvoiceHoldDB.id).where(
            WorkOrderInvoiceHoldDB.tenant_id == actor.tenant_id, WorkOrderInvoiceHoldDB.work_order_id == order.id,
            WorkOrderInvoiceHoldDB.supplier == HOLD, WorkOrderInvoiceHoldDB.released_at.is_(None)).limit(1)) is not None,
    })


@guarded
def save(db: Session, actor: WorkshopActor, order_id: uuid.UUID, data: schemas.Quote) -> dict:
    """The draft's contents; the next version when there is no draft."""
    order = get_work_order(db, actor.tenant_id, order_id, lock=True)
    if order.status == "invoiced":
        raise conflict(ORDER_INVOICED)
    quotes, lines = _rows(db, actor.tenant_id, order.id)
    _, customer = billing.machine_and_customer(db, actor.tenant_id, order)
    prices = billing.company_prices(db, actor.tenant_id)
    rate, _ = billing.order_rate(order, customer, prices)
    draft = next((row for row in quotes if row.status == "draft"), None)
    if draft is None:
        draft = AddonQuoteDB(id=uuid.uuid4(), tenant_id=actor.tenant_id, work_order_id=order.id, status="draft", created_by=actor.user_id,
                             version=max((row.version for row in quotes), default=0) + 1, vat_percent=prices.vat_percent)
        db.add(draft)
        db.flush()
    for line in lines[draft.id]:
        db.delete(line)
    db.flush()
    draft.note = data.note
    ids = {part for line in data.lines for part in (line.part_id, line.replaces_part_id) if part}
    parts = named(db, PartDB, actor.tenant_id, ids)
    if set(parts) != ids:
        raise not_found("Part")
    for place, line in enumerate(data.lines):
        part = parts.get(line.part_id)
        if part:
            check_quantity(part, line.quantity)
        price = line.unit_price if line.unit_price is not None else part.unit_price if part else rate
        db.add(AddonQuoteLineDB(
            tenant_id=actor.tenant_id, quote_id=draft.id, position=place, kind=line.kind, part_id=line.part_id,
            replaces_part_id=line.replaces_part_id, description=line.description or (part.name if part else "Arbete"), quantity=line.quantity,
            unit=part.unit if part else "h" if line.kind == "labor" else "st", unit_price=price, amount=billing.money(price * line.quantity)))
    log(db, actor, "quote_saved", "work_order", order.id, order_number=order.order_number, version=draft.version)
    commit(db, unique_constraint="uq_addon_quotes_version", duplicate_detail=DRAFT_EXISTS)
    return shown(db, actor, order.id)


def _quote(db: Session, actor: WorkshopActor, quote_id: uuid.UUID) -> AddonQuoteDB:
    row = db.scalar(select(AddonQuoteDB).where(AddonQuoteDB.id == quote_id, AddonQuoteDB.tenant_id == actor.tenant_id))
    if row is None:
        raise not_found("Quote")
    # The order first, as everywhere else.
    get_work_order(db, actor.tenant_id, row.work_order_id, lock=True)
    db.refresh(row, with_for_update=True)
    return row


@guarded
def send(db: Session, actor: WorkshopActor, quote_id: uuid.UUID) -> dict:
    """Lock the version: it is what the customer gets. Nothing is e-mailed
    from here."""
    row = _quote(db, actor, quote_id)
    if row.status != "draft":
        raise conflict(NOT_DRAFT)
    row.status, row.sent_at = "sent", now()
    log(db, actor, "quote_sent", "work_order", row.work_order_id, version=row.version)
    commit(db)
    return shown(db, actor, row.work_order_id)


@guarded
def decide(db: Session, actor: WorkshopActor, quote_id: uuid.UUID, data: schemas.QuoteDecision) -> dict:
    """What the customer answered, who and how. An approved version takes
    over from the one before it, which is kept."""
    row = _quote(db, actor, quote_id)
    if row.status != "sent":
        raise conflict(NOT_SENT)
    order = get_work_order(db, actor.tenant_id, row.work_order_id)
    if data.status == "approved":
        for other in db.scalars(select(AddonQuoteDB).where(
                AddonQuoteDB.tenant_id == actor.tenant_id, AddonQuoteDB.work_order_id == order.id, AddonQuoteDB.status == "approved")):
            other.status = "superseded"
    row.status, row.decided_at, row.decided_name, row.decided_how, row.decided_by = data.status, now(), data.name, data.how, actor.user_id
    db.flush()
    if data.status == "approved":
        if _beyond(db, actor.tenant_id, order.id, row):
            _hold(db, actor.tenant_id, order.id, actor.user_id, _beyond(db, actor.tenant_id, order.id, row))
        else:
            for hold in _holds(db, actor.tenant_id, order.id):
                hold.released_at, hold.released_by = now(), actor.user_id
        approval.recheck(db, order, actor.user_id)
    log(db, actor, f"quote_{data.status}", "work_order", order.id, order_number=order.order_number, version=row.version, name=data.name, how=data.how)
    commit(db)
    return shown(db, actor, order.id)


# -------------------------
# What the customer has not approved
# -------------------------

def _holds(db: Session, tenant_id: uuid.UUID, order_id: uuid.UUID) -> list[WorkOrderInvoiceHoldDB]:
    return list(db.scalars(select(WorkOrderInvoiceHoldDB).where(
        WorkOrderInvoiceHoldDB.tenant_id == tenant_id, WorkOrderInvoiceHoldDB.work_order_id == order_id,
        WorkOrderInvoiceHoldDB.supplier == HOLD, WorkOrderInvoiceHoldDB.released_at.is_(None))))


def _hold(db: Session, tenant_id: uuid.UUID, order_id: uuid.UUID, user_id: uuid.UUID, beyond: dict[uuid.UUID, Decimal]) -> None:
    if not beyond or _holds(db, tenant_id, order_id):
        return
    parts = named(db, PartDB, tenant_id, beyond)
    what = ", ".join(f"{comma(amount)} {parts[part_id].unit} {parts[part_id].name}" for part_id, amount in beyond.items())
    db.add(WorkOrderInvoiceHoldDB(tenant_id=tenant_id, work_order_id=order_id, supplier=HOLD, created_by=user_id,
                                  note=f"Används utöver godkänd offert: {what}"[:500]))


@event.listens_for(Session, "after_flush")
def _watch_withdrawals(db: Session, _context) -> None:
    """Material taken beyond an approved quote holds the invoice, in the same
    transaction as the withdrawal. Does nothing without the add-on."""
    for row in [each for each in db.new if isinstance(each, PartWithdrawalDB)]:
        with db.no_autoflush:
            quote = db.scalar(select(AddonQuoteDB).join(AddonSwitchDB, AddonSwitchDB.tenant_id == AddonQuoteDB.tenant_id).where(
                AddonSwitchDB.key == "quotes", AddonSwitchDB.enabled, AddonQuoteDB.tenant_id == row.tenant_id,
                AddonQuoteDB.work_order_id == row.work_order_id, AddonQuoteDB.status == "approved"))
            if quote is not None:
                _hold(db, row.tenant_id, row.work_order_id, row.user_id, _beyond(db, row.tenant_id, row.work_order_id, quote))
