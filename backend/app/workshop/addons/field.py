"""The floor: favourites, a return against the withdrawal it takes back, and
goods sent from one place to another and received there by hand.

Stock is moved through the ledger like everywhere else. Goods on the way lie
in a place of their own ("På väg"), so that they are in neither van.
"""

import uuid

from collections import defaultdict
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.security.permissions import Permission, has_permission
from app.workshop import ledger, lots
from app.workshop.addons import schemas
from app.workshop.addons.models import (
    AddonFavoriteDB,
    AddonReturnLinkDB,
    AddonShipmentDB,
    AddonShipmentLineDB,
    AddonTransitDB,
)
from app.workshop.addons.shared import ZERO, exact, forbidden, guarded, invalid, log, named, people, quantity
from app.workshop.common import (
    check_may_work_on,
    check_quantity,
    commit,
    conflict,
    get_open_work_order,
    get_work_order,
    is_office,
    lock_part,
    not_found,
    now,
    quantity_text,
)
from app.workshop.dependencies import WorkshopActor
from app.workshop.locations_service import active_location
from app.workshop.models import (
    PartDB,
    PartReturnDB,
    PartWithdrawalDB,
    StockLocationDB,
    StockLotDB,
    StockMovementDB,
    StockTransferDB,
)
from app.workshop.stock_service import net_quantities


RECENT = 12
TOO_MUCH_BACK = "More than what is left of the withdrawal"
LOTS_NEEDED = "Give the batch or serial number that comes back"
LOT_NOT_TAKEN = "That batch or serial number was not taken in this withdrawal"
SAME_PLACE = "The goods are already there"
ALREADY_RECEIVED = "The shipment is already finished"
NOT_RECEIVER = "Only whoever has the van, or the warehouse, receives the shipment"
NOT_SENDER = "Only the sender or the warehouse can take the shipment back"
MORE_THAN_SENT = "More than what is on the way"
TRANSIT_ONLY = "Goods on the way are moved by receiving the shipment"
TWICE = "The same part is listed twice"


# -------------------------
# Favourites
# -------------------------

def favorites(db: Session, actor: WorkshopActor) -> dict:
    mine = list(db.scalars(select(AddonFavoriteDB.part_id).where(
        AddonFavoriteDB.tenant_id == actor.tenant_id, AddonFavoriteDB.user_id == actor.user_id).order_by(AddonFavoriteDB.created_at)))
    last = func.max(PartWithdrawalDB.created_at)
    recent = list(db.scalars(select(PartWithdrawalDB.part_id).where(
        PartWithdrawalDB.tenant_id == actor.tenant_id, PartWithdrawalDB.user_id == actor.user_id)
        .group_by(PartWithdrawalDB.part_id).order_by(last.desc()).limit(RECENT)))
    return {"favorites": mine, "recent": recent}


def set_favorite(db: Session, actor: WorkshopActor, part_id: uuid.UUID, on: bool) -> dict:
    if not named(db, PartDB, actor.tenant_id, [part_id]):
        raise not_found("Part")
    row = db.get(AddonFavoriteDB, (actor.user_id, part_id))
    if on and row is None:
        db.add(AddonFavoriteDB(tenant_id=actor.tenant_id, user_id=actor.user_id, part_id=part_id))
    elif not on and row is not None:
        db.delete(row)
    commit(db)
    return favorites(db, actor)


# -------------------------
# Returns against their withdrawal
# -------------------------

def _lots_of(db: Session, tenant_id: uuid.UUID, column, ids) -> dict[uuid.UUID, dict[uuid.UUID, Decimal]]:
    """Document id -> lot id -> quantity."""
    found = defaultdict(lambda: defaultdict(lambda: ZERO))
    if ids:
        for document, lot_id, amount in db.execute(select(column, StockMovementDB.lot_id, StockMovementDB.quantity).where(
                StockMovementDB.tenant_id == tenant_id, column.in_(ids), StockMovementDB.lot_id.is_not(None))):
            found[document][lot_id] += abs(amount)
    return found


def withdrawals(db: Session, actor: WorkshopActor, order_id: uuid.UUID) -> list[dict]:
    """Every withdrawal on the order: where it was really taken, where the
    part belongs, and how much of it can still come back."""
    order = get_work_order(db, actor.tenant_id, order_id)
    rows = list(db.scalars(select(PartWithdrawalDB).where(
        PartWithdrawalDB.tenant_id == actor.tenant_id, PartWithdrawalDB.work_order_id == order.id)
        .order_by(PartWithdrawalDB.created_at.desc())))
    ids = [row.id for row in rows]
    links = defaultdict(list)
    for link, when in db.execute(select(AddonReturnLinkDB, PartReturnDB.created_at).join(
            PartReturnDB, PartReturnDB.id == AddonReturnLinkDB.return_id).where(
            AddonReturnLinkDB.tenant_id == actor.tenant_id, AddonReturnLinkDB.withdrawal_id.in_(ids))):
        links[link.withdrawal_id].append((link, when))
    parts = named(db, PartDB, actor.tenant_id, (row.part_id for row in rows))
    places = named(db, StockLocationDB, actor.tenant_id,
                   [*(row.location_id for row in rows), *(part.default_location_id for part in parts.values())])
    names = people(db, (row.user_id for row in rows))
    taken = _lots_of(db, actor.tenant_id, StockMovementDB.withdrawal_id, ids)
    numbers = named(db, StockLotDB, actor.tenant_id, (lot for each in taken.values() for lot in each))
    on_order = net_quantities(db, actor.tenant_id, order.id)
    found = []
    for row in rows:
        part, back = parts[row.part_id], sum((link.quantity for link, _ in links[row.id]), ZERO)
        home = places.get(part.default_location_id)
        found.append({
            "id": row.id, "part_id": part.id, "article_number": part.article_number, "part_name": part.name, "unit": part.unit,
            "whole_units": part.whole_units, "quantity": quantity(row.quantity), "returned": quantity(back),
            # What was returned without saying from which withdrawal counts too.
            "may_return": quantity(max(min(row.quantity - back, on_order.get(part.id, ZERO)), ZERO)),
            "location_id": row.location_id, "location_name": places[row.location_id].name, "location_code": places[row.location_id].code,
            "home_name": home.name if home else None, "home_code": home.code if home else None, "user_name": names.get(row.user_id),
            "created_at": row.created_at,
            "lots": [{"number": numbers[lot].number, "quantity": quantity(amount)} for lot, amount in taken[row.id].items()],
            "returns": [{"id": link.return_id, "quantity": quantity(link.quantity), "reason": link.reason, "created_at": when}
                        for link, when in links[row.id]],
        })
    return exact(found)


@guarded
def give_back(db: Session, actor: WorkshopActor, data: schemas.LinkedReturn) -> list[dict]:
    """A counter-entry for one withdrawal: back to where it was taken, in
    the same unit and batch. The withdrawal itself stays."""
    original = db.scalar(select(PartWithdrawalDB).where(
        PartWithdrawalDB.id == data.withdrawal_id, PartWithdrawalDB.tenant_id == actor.tenant_id))
    if original is None:
        raise not_found("Withdrawal")
    order = get_open_work_order(db, actor.tenant_id, original.work_order_id, lock=True)
    check_may_work_on(order, actor.user_id, actor.role)
    part = lock_part(db, actor.tenant_id, original.part_id)
    check_quantity(part, data.quantity)
    earlier = list(db.scalars(select(AddonReturnLinkDB).where(
        AddonReturnLinkDB.tenant_id == actor.tenant_id, AddonReturnLinkDB.withdrawal_id == original.id)))
    left = original.quantity - sum((link.quantity for link in earlier), ZERO)
    if data.quantity > min(left, net_quantities(db, actor.tenant_id, order.id).get(part.id, ZERO)):
        raise conflict(TOO_MUCH_BACK)
    place = active_location(db, actor.tenant_id, data.location_id or original.location_id)

    held = dict(_lots_of(db, actor.tenant_id, StockMovementDB.withdrawal_id, [original.id])[original.id])
    for used in _lots_of(db, actor.tenant_id, StockMovementDB.return_id, [link.return_id for link in earlier]).values():
        for lot_id, amount in used.items():
            held[lot_id] = held.get(lot_id, ZERO) - amount
    held = {lot_id: amount for lot_id, amount in held.items() if amount > 0}
    put_back = [(None, data.quantity)]
    if lots.is_tracked(part) and held:
        if data.lot_number:
            lot = lots.find_lot(db, actor.tenant_id, part.id, data.lot_number)
            if lot is None or held.get(lot.id, ZERO) < data.quantity:
                raise conflict(LOT_NOT_TAKEN)
            put_back = [(lot.id, data.quantity)]
        elif len(held) == 1:
            put_back = [(next(iter(held)), data.quantity)]
        else:
            raise invalid(LOTS_NEEDED)

    returned = PartReturnDB(id=uuid.uuid4(), tenant_id=actor.tenant_id, part_id=part.id, work_order_id=order.id,
                            user_id=actor.user_id, quantity=data.quantity, location_id=place.id)
    db.add(returned)
    db.flush()
    db.add(AddonReturnLinkDB(return_id=returned.id, withdrawal_id=original.id, tenant_id=actor.tenant_id, quantity=data.quantity,
                             reason=data.reason))
    for lot_id, amount in put_back:
        ledger.post(db, tenant_id=actor.tenant_id, part_id=part.id, location_id=place.id, kind="return", quantity=amount,
                    user_id=actor.user_id, return_id=returned.id, lot_id=lot_id)
    log(db, actor, "linked_return", "work_order", order.id, order_number=order.order_number, part=part.name, quantity=data.quantity,
        unit=part.unit, reason=data.reason, place=place.name)
    commit(db)
    return withdrawals(db, actor, order.id)


# -------------------------
# Shipments
# -------------------------

def transit_location(db: Session, tenant_id: uuid.UUID) -> StockLocationDB:
    """The company's place for goods on the way, made the first time."""
    db.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(f"transit:{tenant_id}", 0))))
    row = db.get(AddonTransitDB, tenant_id)
    place = db.get(StockLocationDB, row.location_id) if row else None
    if place is not None and place.archived_at is None:
        return place
    codes = set(db.scalars(select(StockLocationDB.code).where(StockLocationDB.tenant_id == tenant_id)))
    code = next(each for each in ("PA-VAG", *(f"PA-VAG-{number}" for number in range(2, 1000))) if each not in codes)
    place = StockLocationDB(id=uuid.uuid4(), tenant_id=tenant_id, kind="warehouse", code=code, name="På väg", is_default=False)
    db.add(place)
    db.flush()
    if row:
        row.location_id = place.id
    else:
        db.add(AddonTransitDB(tenant_id=tenant_id, location_id=place.id))
    db.flush()
    return place


def _move(db: Session, actor: WorkshopActor, part: PartDB, source: uuid.UUID, target: uuid.UUID, taken: list) -> None:
    """One transfer in the caller's transaction."""
    transfer = StockTransferDB(id=uuid.uuid4(), tenant_id=actor.tenant_id, part_id=part.id, from_location_id=source,
                               to_location_id=target, quantity=sum((amount for _, amount in taken), ZERO), user_id=actor.user_id,
                               idempotency_key=uuid.uuid4())
    db.add(transfer)
    db.flush()
    for lot_id, amount in taken:
        for place, kind, signed in ((source, "transfer_out", -amount), (target, "transfer_in", amount)):
            ledger.post(db, tenant_id=actor.tenant_id, part_id=part.id, location_id=place, kind=kind, quantity=signed,
                        user_id=actor.user_id, transfer_id=transfer.id, lot_id=lot_id)


def _leads_stock(actor: WorkshopActor) -> bool:
    return has_permission(actor.role, Permission.MANAGE_PARTS) or is_office(actor.role)


def _may_receive(actor: WorkshopActor, place: StockLocationDB) -> bool:
    return _leads_stock(actor) or place.technician_id == actor.user_id


def shipments(db: Session, actor: WorkshopActor, shipment_id: uuid.UUID | None = None) -> list[dict]:
    query = select(AddonShipmentDB).where(AddonShipmentDB.tenant_id == actor.tenant_id)
    if shipment_id:
        query = query.where(AddonShipmentDB.id == shipment_id)
    rows = list(db.scalars(query.order_by(AddonShipmentDB.sent_at.desc()).limit(100)))
    lines = defaultdict(list)
    for line in db.scalars(select(AddonShipmentLineDB).where(
            AddonShipmentLineDB.tenant_id == actor.tenant_id, AddonShipmentLineDB.shipment_id.in_([row.id for row in rows]))):
        lines[line.shipment_id].append(line)
    parts = named(db, PartDB, actor.tenant_id, (line.part_id for each in lines.values() for line in each))
    places = named(db, StockLocationDB, actor.tenant_id, (place for row in rows for place in (row.from_location_id, row.to_location_id)))
    names = people(db, (user for row in rows for user in (row.sent_by, row.closed_by)))
    return exact([{
        "id": row.id, "status": row.status, "note": row.note, "from_location_id": row.from_location_id, "to_location_id": row.to_location_id,
        "from_name": places[row.from_location_id].name, "to_name": places[row.to_location_id].name,
        "sent_by": names.get(row.sent_by), "sent_at": row.sent_at, "closed_by": names.get(row.closed_by), "closed_at": row.closed_at,
        "may_receive": row.status in OPEN and _may_receive(actor, places[row.to_location_id]),
        "may_cancel": row.status in OPEN and (_leads_stock(actor) or row.sent_by == actor.user_id),
        "lines": [{"id": line.id, "part_id": line.part_id, "article_number": parts[line.part_id].article_number,
                   "part_name": parts[line.part_id].name, "unit": parts[line.part_id].unit, "quantity": quantity(line.quantity),
                   "received": quantity(line.received)} for line in lines[row.id]],
    } for row in rows])


OPEN = ("sent", "partly_received")


@guarded
def send(db: Session, actor: WorkshopActor, data: schemas.Shipment) -> dict:
    if data.from_location_id == data.to_location_id:
        raise conflict(SAME_PLACE)
    if len({line.part_id for line in data.lines}) != len(data.lines):
        raise invalid(TWICE)
    source = active_location(db, actor.tenant_id, data.from_location_id)
    target = active_location(db, actor.tenant_id, data.to_location_id)
    transit = transit_location(db, actor.tenant_id)
    if transit.id in (source.id, target.id):
        raise conflict(TRANSIT_ONLY)
    shipment = AddonShipmentDB(id=uuid.uuid4(), tenant_id=actor.tenant_id, from_location_id=source.id, to_location_id=target.id,
                               note=data.note, sent_by=actor.user_id, status="sent")
    db.add(shipment)
    db.flush()
    # Always in the same order, so two shipments cannot wait for each other.
    for line in sorted(data.lines, key=lambda each: str(each.part_id)):
        part = lock_part(db, actor.tenant_id, line.part_id)
        check_quantity(part, line.quantity)
        there = max(ledger.balance(db, actor.tenant_id, part.id, source.id), ZERO)
        if line.quantity > there:
            raise conflict(f"Only {quantity_text(there)} of {part.article_number} is in stock at {source.name}")
        taken = [(lot.id if lot else None, amount) for lot, amount in
                 lots.lots_for_taking(db, actor.tenant_id, part, source.id, line.quantity, None, actor.user_id)]
        _move(db, actor, part, source.id, transit.id, taken)
        db.add(AddonShipmentLineDB(tenant_id=actor.tenant_id, shipment_id=shipment.id, part_id=part.id, quantity=line.quantity,
                                   received=ZERO, lots={str(lot_id): str(amount) for lot_id, amount in taken if lot_id}))
    log(db, actor, "shipment_sent", "shipment", shipment.id, source=source.name, target=target.name, lines=len(data.lines))
    commit(db)
    return shipments(db, actor, shipment.id)[0]


def _open_shipment(db: Session, actor: WorkshopActor, shipment_id: uuid.UUID) -> tuple[AddonShipmentDB, list[AddonShipmentLineDB]]:
    row = db.scalar(select(AddonShipmentDB).where(
        AddonShipmentDB.id == shipment_id, AddonShipmentDB.tenant_id == actor.tenant_id).with_for_update())
    if row is None:
        raise not_found("Shipment")
    if row.status not in OPEN:
        raise conflict(ALREADY_RECEIVED)
    return row, list(db.scalars(select(AddonShipmentLineDB).where(
        AddonShipmentLineDB.tenant_id == actor.tenant_id, AddonShipmentLineDB.shipment_id == row.id).order_by(AddonShipmentLineDB.part_id)))


def _from_transit(db: Session, actor: WorkshopActor, line: AddonShipmentLineDB, amount: Decimal, transit: uuid.UUID, target: uuid.UUID) -> None:
    part = lock_part(db, actor.tenant_id, line.part_id)
    check_quantity(part, amount)
    taken, left = [], amount
    for lot_id, held in line.lots.items():
        now_taken = min(left, Decimal(held))
        if now_taken > 0:
            taken.append((uuid.UUID(lot_id), now_taken))
            left -= now_taken
    if left:
        taken.append((None, left))
    used = {str(lot_id): each for lot_id, each in taken}
    line.lots = {lot_id: str(Decimal(held) - used.get(lot_id, ZERO)) for lot_id, held in line.lots.items()}
    _move(db, actor, part, transit, target, taken)


@guarded
def receive(db: Session, actor: WorkshopActor, shipment_id: uuid.UUID, data: schemas.ShipmentReceipt) -> dict:
    """What arrived. Without lines: all that is on the way."""
    row, lines = _open_shipment(db, actor, shipment_id)
    target = active_location(db, actor.tenant_id, row.to_location_id)
    if not _may_receive(actor, target):
        raise forbidden(NOT_RECEIVER)
    arrived = {line.id: line.quantity for line in data.lines} if data.lines is not None else {
        line.id: line.quantity - line.received for line in lines}
    if not set(arrived) <= {line.id for line in lines}:
        raise not_found("Shipment line")
    transit = transit_location(db, actor.tenant_id)
    for line in lines:
        amount = arrived.get(line.id, ZERO)
        if amount > line.quantity - line.received:
            raise conflict(MORE_THAN_SENT)
        if amount > 0:
            _from_transit(db, actor, line, amount, transit.id, target.id)
            line.received += amount
    done = all(line.received == line.quantity for line in lines)
    row.status = "received" if done else "partly_received"
    if done:
        row.closed_at, row.closed_by = now(), actor.user_id
    log(db, actor, "shipment_received", "shipment", row.id, target=target.name, complete=done)
    commit(db)
    return shipments(db, actor, row.id)[0]


@guarded
def cancel(db: Session, actor: WorkshopActor, shipment_id: uuid.UUID) -> dict:
    """What has not arrived goes back to where it came from."""
    row, lines = _open_shipment(db, actor, shipment_id)
    if not _leads_stock(actor) and row.sent_by != actor.user_id:
        raise forbidden(NOT_SENDER)
    source, transit = active_location(db, actor.tenant_id, row.from_location_id), transit_location(db, actor.tenant_id)
    for line in lines:
        if line.quantity > line.received:
            _from_transit(db, actor, line, line.quantity - line.received, transit.id, source.id)
    row.status, row.closed_at, row.closed_by = "cancelled", now(), actor.user_id
    log(db, actor, "shipment_cancelled", "shipment", row.id, source=source.name)
    commit(db)
    return shipments(db, actor, row.id)[0]
