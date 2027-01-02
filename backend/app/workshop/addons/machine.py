"""The machine: everything that has happened to it on one line of time, who
pays what on an order, and claims on suppliers under warranty.

Who pays is worked out beside the invoice basis and never changes it. Money
and the events of the economy are left out for roles without prices."""

import uuid

from collections import defaultdict
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.security.permissions import Permission, has_permission
from app.workshop import billing
from app.workshop.addons import schemas
from app.workshop.addons.models import (
    AddonBasisDocumentDB,
    AddonMachineFactsDB,
    AddonPayerDB,
    AddonQuestionDB,
    AddonWarrantyClaimDB,
    AddonWarrantyEventDB,
)
from app.workshop.addons.shared import ZERO, comma, exact, guarded, invalid, log, named, people
from app.workshop.common import commit, conflict, get_work_order, not_found, now
from app.workshop.dependencies import WorkshopActor
from app.workshop.models import (
    IntegrationRunDB,
    IntegrationRunOrderDB,
    MachineDB,
    PartDB,
    PartReturnDB,
    PartWithdrawalDB,
    StockLocationDB,
    WorkOrderDB,
    WorkOrderPhotoDB,
)
from app.workshop.work_order_service import priced_basis


OVER_HUNDRED = "The shares of one part of the order add up to more than 100 percent"
LISTED_TWICE = "The same payer is listed twice"
CLAIM_CLOSED = "The claim is closed"
NOT_IN_ORDER = "The claim has to be sent and decided first"
MORE_THAN_ASKED = "More than what was asked for"
MORE_THAN_APPROVED = "More than what is left of the approved amount"

PHOTO_TEXT = {"damage": "Skada", "nameplate": "Typskylt", "finished": "Färdigt arbete", "other": "Foto"}
DOCUMENT_TEXT = {"received": "Mottaget underlag", "invoice": "Faktura", "credit": "Kredit"}


def _machine(db: Session, actor: WorkshopActor, machine_id: uuid.UUID) -> MachineDB:
    machine = db.scalar(select(MachineDB).where(MachineDB.id == machine_id, MachineDB.tenant_id == actor.tenant_id))
    if machine is None:
        raise not_found("Machine")
    return machine


def facts(db: Session, tenant_id: uuid.UUID) -> dict[uuid.UUID, AddonMachineFactsDB]:
    return {row.machine_id: row for row in db.scalars(select(AddonMachineFactsDB).where(AddonMachineFactsDB.tenant_id == tenant_id))}


@guarded
def set_facts(db: Session, actor: WorkshopActor, machine_id: uuid.UUID, data: schemas.MachineFacts) -> dict:
    machine = _machine(db, actor, machine_id)
    row = db.get(AddonMachineFactsDB, machine.id, with_for_update=True)
    before = {"serial_number": row.serial_number, "meter_hours": row.meter_hours} if row else {}
    if row is None:
        row = AddonMachineFactsDB(machine_id=machine.id, tenant_id=actor.tenant_id, updated_by=actor.user_id)
        db.add(row)
    row.serial_number, row.meter_hours, row.updated_by, row.updated_at = data.serial_number, data.meter_hours, actor.user_id, now()
    log(db, actor, "machine_facts", "machine", machine.id, machine=machine.machine_number, before=before,
        serial_number=data.serial_number, meter_hours=data.meter_hours)
    commit(db)
    return timeline(db, actor, machine_id)


def timeline(db: Session, actor: WorkshopActor, machine_id: uuid.UUID) -> dict:
    machine = _machine(db, actor, machine_id)
    tenant_id, prices = actor.tenant_id, has_permission(actor.role, Permission.VIEW_PRICES)
    orders = {row.id: row for row in db.scalars(select(WorkOrderDB).where(
        WorkOrderDB.tenant_id == tenant_id, WorkOrderDB.machine_id == machine.id))}
    events = []

    def add(kind: str, at, order_id, title: str, detail: str | None = None, ref_id=None, user=None, amount=None) -> None:
        if at is not None:
            events.append({"kind": kind, "at": at, "work_order_id": order_id, "order_number": orders[order_id].order_number,
                           "title": title, "detail": detail, "ref_id": ref_id or order_id, "user": user, "amount": amount})

    for order in orders.values():
        add("job", order.created_at, order.id, f"Arbetsorder {order.order_number} skapad", order.description)
        add("job", order.completed_at, order.id, f"Arbetsorder {order.order_number} klar", order.work_text, user=order.completed_by)
    rows = [(kind, row) for kind, model in (("withdrawal", PartWithdrawalDB), ("return", PartReturnDB))
            for row in db.scalars(select(model).where(model.tenant_id == tenant_id, model.work_order_id.in_(orders)))]
    parts = named(db, PartDB, tenant_id, (row.part_id for _, row in rows))
    places = named(db, StockLocationDB, tenant_id, (row.location_id for _, row in rows))
    for kind, row in rows:
        part = parts[row.part_id]
        add(kind, row.created_at, row.work_order_id, f"{'Uttag' if kind == 'withdrawal' else 'Retur'}: {comma(row.quantity)} {part.unit} {part.name}",
            f"{part.article_number}, {'från' if kind == 'withdrawal' else 'till'} {places[row.location_id].name}", row.id, row.user_id)
    for photo in db.scalars(select(WorkOrderPhotoDB).where(
            WorkOrderPhotoDB.tenant_id == tenant_id, WorkOrderPhotoDB.work_order_id.in_(orders))):
        add("document", photo.created_at, photo.work_order_id, f"Foto: {PHOTO_TEXT.get(photo.kind, 'Foto')}", photo.caption, photo.id, photo.user_id)
    for row in db.scalars(select(AddonQuestionDB).where(AddonQuestionDB.tenant_id == tenant_id, AddonQuestionDB.work_order_id.in_(orders))):
        add("question", row.asked_at, row.work_order_id, "Fråga till teknikern" + ("" if row.answer else ", obesvarad"), row.question, row.id,
            row.asked_by)
    if prices:
        for order in orders.values():
            for basis in billing.bases_of(db, tenant_id, order.id):
                add("receipt", basis.created_at, order.id, "Underlag fakturerat" if basis.kind == "invoice" else "Faktura återtagen",
                    f"Version {basis.version}" + (f", {basis.reason}" if basis.reason else ""), basis.id, basis.created_by, basis.total_amount)
        for run, order_id in db.execute(select(IntegrationRunDB, IntegrationRunOrderDB.work_order_id).join(
                IntegrationRunOrderDB, IntegrationRunOrderDB.run_id == IntegrationRunDB.id).where(
                IntegrationRunOrderDB.tenant_id == tenant_id, IntegrationRunOrderDB.work_order_id.in_(orders))):
            add("receipt", run.created_at, order_id, f"Exporterat till {run.system}", run.file_name, run.id, run.created_by)
        for row in db.scalars(select(AddonBasisDocumentDB).where(
                AddonBasisDocumentDB.tenant_id == tenant_id, AddonBasisDocumentDB.work_order_id.in_(orders),
                AddonBasisDocumentDB.withdrawn_at.is_(None))):
            add("receipt", row.created_at, row.work_order_id, f"{DOCUMENT_TEXT[row.kind]}: {row.system} {row.reference}", row.note, row.id,
                row.created_by, row.net_amount)
        claims = {row.id: row for row in db.scalars(select(AddonWarrantyClaimDB).where(
            AddonWarrantyClaimDB.tenant_id == tenant_id, AddonWarrantyClaimDB.work_order_id.in_(orders)))}
        for claim in claims.values():
            add("warranty", claim.created_at, claim.work_order_id, f"Garantiärende mot {claim.supplier}", claim.grounds, claim.id,
                claim.created_by, claim.requested_amount)
        for row in db.scalars(select(AddonWarrantyEventDB).where(
                AddonWarrantyEventDB.tenant_id == tenant_id, AddonWarrantyEventDB.claim_id.in_(claims))):
            claim = claims[row.claim_id]
            add("warranty", row.created_at, claim.work_order_id, f"{EVENT_TEXT[row.kind]}: {claim.supplier}", row.comment, claim.id,
                row.created_by, row.amount)
    names = people(db, (event["user"] for event in events))
    for event in events:
        event["user_name"] = names.get(event.pop("user"))
    fact = db.get(AddonMachineFactsDB, machine.id)
    return exact({
        "machine": {"id": machine.id, "machine_number": machine.machine_number, "model": machine.model, "year": machine.year,
                    "registration_number": machine.registration_number, "serial_number": fact.serial_number if fact else None,
                    "meter_hours": fact.meter_hours if fact else None},
        "events": sorted(events, key=lambda event: event["at"], reverse=True),
    })


# -------------------------
# Who pays
# -------------------------

def payers(db: Session, actor: WorkshopActor, order_id: uuid.UUID) -> dict:
    """Each part of the order with what every payer pays. What nobody else
    covers, the customer pays; the last payer gets the odd öre."""
    order = get_work_order(db, actor.tenant_id, order_id)
    shares = defaultdict(list)
    for row in db.scalars(select(AddonPayerDB).where(
            AddonPayerDB.tenant_id == actor.tenant_id, AddonPayerDB.work_order_id == order.id).order_by(AddonPayerDB.created_at)):
        shares[row.scope].append(row)
    basis = priced_basis(db, actor.tenant_id, order)
    totals, scopes = defaultdict(lambda: Decimal("0.00")), []
    for group in billing.grouped_lines(basis["lines"]):
        left, rows = group["subtotal"], []
        for share in shares[group["category"]]:
            amount = billing.money(group["subtotal"] * share.percent / 100)
            left -= amount
            rows.append({"payer": share.payer, "share": share.percent, "rule": share.rule, "amount": amount})
            totals[share.payer] += amount
        covered = sum((share.percent for share in shares[group["category"]]), ZERO)
        if covered < 100:
            rows.append({"payer": "customer", "share": 100 - covered, "rule": "Det som ingen annan täcker", "amount": left})
            totals["customer"] += left
        elif left:
            rows[-1]["amount"] += left
            totals[rows[-1]["payer"]] += left
        scopes.append({"scope": group["category"], "title": group["title"], "amount": group["subtotal"], "payers": rows})
    return exact({
        "work_order_id": order.id, "order_number": order.order_number, "net_amount": basis["net_amount"], "scopes": scopes,
        "totals": [{"payer": payer, "amount": amount} for payer, amount in totals.items()],
        "shares": [{"scope": row.scope, "payer": row.payer, "share": row.percent, "rule": row.rule} for each in shares.values() for row in each],
        "claims": claims(db, actor, order.id),
    })


@guarded
def set_payers(db: Session, actor: WorkshopActor, order_id: uuid.UUID, data: schemas.Payers) -> dict:
    order = get_work_order(db, actor.tenant_id, order_id, lock=True)
    sums = defaultdict(lambda: ZERO)
    for share in data.shares:
        sums[share.scope] += share.percent
    if any(each > 100 for each in sums.values()):
        raise invalid(OVER_HUNDRED)
    if len({(share.scope, share.payer) for share in data.shares}) != len(data.shares):
        raise invalid(LISTED_TWICE)
    for row in db.scalars(select(AddonPayerDB).where(AddonPayerDB.tenant_id == actor.tenant_id, AddonPayerDB.work_order_id == order.id)):
        db.delete(row)
    db.flush()
    db.add_all(AddonPayerDB(tenant_id=actor.tenant_id, work_order_id=order.id, created_by=actor.user_id, **share.model_dump())
               for share in data.shares)
    log(db, actor, "payers", "work_order", order.id, order_number=order.order_number,
        shares=[share.model_dump() for share in data.shares])
    commit(db)
    return payers(db, actor, order.id)


# -------------------------
# Warranty
# -------------------------

EVENT_TEXT = {"created": "Ärendet skapat", "sent": "Anspråket skickat", "decided": "Beslut", "paid": "Ersättning", "closed": "Ärendet stängt",
              "comment": "Kommentar"}


def claims(db: Session, actor: WorkshopActor, order_id: uuid.UUID | None = None) -> list[dict]:
    query = select(AddonWarrantyClaimDB).where(AddonWarrantyClaimDB.tenant_id == actor.tenant_id)
    if order_id:
        query = query.where(AddonWarrantyClaimDB.work_order_id == order_id)
    rows = list(db.scalars(query.order_by(AddonWarrantyClaimDB.created_at.desc()).limit(200)))
    events = defaultdict(list)
    for event in db.scalars(select(AddonWarrantyEventDB).where(
            AddonWarrantyEventDB.tenant_id == actor.tenant_id, AddonWarrantyEventDB.claim_id.in_([row.id for row in rows]))
            .order_by(AddonWarrantyEventDB.created_at)):
        events[event.claim_id].append(event)
    orders = named(db, WorkOrderDB, actor.tenant_id, (row.work_order_id for row in rows))
    names = people(db, (event.created_by for each in events.values() for event in each))
    found = []
    for row in rows:
        paid = _paid(events[row.id])
        found.append({
            "id": row.id, "work_order_id": row.work_order_id, "order_number": orders[row.work_order_id].order_number, "supplier": row.supplier,
            "reference": row.reference, "grounds": row.grounds, "status": row.status, "requested_amount": row.requested_amount,
            "approved_amount": row.approved_amount, "paid_amount": paid,
            # What was asked for and has not come, and what of that is approved.
            "outstanding_amount": row.requested_amount - paid,
            "approved_left_amount": None if row.approved_amount is None else row.approved_amount - paid,
            "events": [{"kind": event.kind, "title": EVENT_TEXT[event.kind], "amount": event.amount, "comment": event.comment,
                        "user_name": names.get(event.created_by), "created_at": event.created_at} for event in events[row.id]],
        })
    return exact(found)


def _paid(events: list[AddonWarrantyEventDB]) -> Decimal:
    return sum((event.amount for event in events if event.kind == "paid"), Decimal("0.00"))


@guarded
def add_claim(db: Session, actor: WorkshopActor, order_id: uuid.UUID, data: schemas.Claim) -> list[dict]:
    order = get_work_order(db, actor.tenant_id, order_id)
    claim = AddonWarrantyClaimDB(id=uuid.uuid4(), tenant_id=actor.tenant_id, work_order_id=order.id, created_by=actor.user_id, status="draft",
                                 **data.model_dump())
    db.add(claim)
    db.flush()
    db.add(AddonWarrantyEventDB(tenant_id=actor.tenant_id, claim_id=claim.id, kind="created", created_by=actor.user_id))
    log(db, actor, "warranty_claim", "work_order", order.id, order_number=order.order_number, supplier=data.supplier, amount=data.requested_amount)
    commit(db)
    return claims(db, actor, order.id)


@guarded
def claim_event(db: Session, actor: WorkshopActor, claim_id: uuid.UUID, data: schemas.ClaimEvent) -> list[dict]:
    claim = db.scalar(select(AddonWarrantyClaimDB).where(
        AddonWarrantyClaimDB.id == claim_id, AddonWarrantyClaimDB.tenant_id == actor.tenant_id).with_for_update())
    if claim is None:
        raise not_found("Claim")
    if claim.status == "closed" and data.kind != "comment":
        raise conflict(CLAIM_CLOSED)
    amount = data.amount if data.kind in ("decided", "paid") else None
    if data.kind == "sent":
        if claim.status != "draft":
            raise conflict(NOT_IN_ORDER)
        claim.status = "sent"
    elif data.kind == "decided":
        paid = _paid(list(db.scalars(select(AddonWarrantyEventDB).where(AddonWarrantyEventDB.claim_id == claim.id))))
        if claim.status == "draft":
            raise conflict(NOT_IN_ORDER)
        if amount > claim.requested_amount or amount < paid:
            raise conflict(MORE_THAN_ASKED)
        claim.approved_amount = amount
        claim.status = "rejected" if not amount else "approved" if amount == claim.requested_amount else "partly_approved"
    elif data.kind == "paid":
        if claim.approved_amount is None:
            raise conflict(NOT_IN_ORDER)
        paid = _paid(list(db.scalars(select(AddonWarrantyEventDB).where(AddonWarrantyEventDB.claim_id == claim.id))))
        if not amount or amount > claim.approved_amount - paid:
            raise conflict(MORE_THAN_APPROVED)
    elif data.kind == "closed":
        claim.status = "closed"
    db.add(AddonWarrantyEventDB(tenant_id=actor.tenant_id, claim_id=claim.id, kind=data.kind, amount=amount or None, comment=data.comment,
                                created_by=actor.user_id))
    log(db, actor, f"warranty_{data.kind}", "work_order", claim.work_order_id, supplier=claim.supplier, amount=amount)
    commit(db)
    return claims(db, actor, claim.work_order_id)
