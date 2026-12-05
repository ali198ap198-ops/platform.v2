"""Batches and serial numbers (stock lots) and their best-before dates.

A part tracked per batch or serial number (PartDB.tracking) names a lot on
every ledger row; the trigger stock_movements_apply refuses a row without
one. This module resolves the lots a request names, creates lots that the
system has not seen yet, and picks lots first-expired-first-out (FEFO)
when a withdrawal or a transfer of a batch-tracked part names none.

Every function here runs under the part's row lock (common.lock_part),
which serializes the creation of lots and the reading of lot balances
with every other stock change of the part.
"""

import uuid

from datetime import date, datetime
from decimal import Decimal
from zoneinfo import ZoneInfo

from fastapi import HTTPException, status
from sqlalchemy import func, literal, select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.workshop.common import check_quantity, conflict, quantity_text
from app.workshop.models import PartDB, StockLotBalanceDB, StockLotDB


NOT_TRACKED = "The part is not tracked per batch or serial number"
SERIALS_REQUIRED = "Give the serial number of every unit"
BATCH_REQUIRED = (
    "Give the batch number: no batch of the part within its best-before "
    "date is in stock at the location"
)
BATCH_REQUIRED_RECEIPT = "Give the batch number of the goods"
SERIAL_IS_ONE_UNIT = "A serial number is one unit"
LOT_REQUIRED_FOR_COUNT = "Give the batch or serial number counted"


def lot_listed_twice(number: str) -> str:
    return f"{number} is listed twice"


def best_before_required(number: str) -> str:
    return f"Give the best-before date of {number}"


def best_before_differs(number: str, best_before: date) -> str:
    return f"{number} already has the best-before date {best_before.isoformat()}"


def serial_in_stock(number: str) -> str:
    return f"Serial number {number} is already in stock"


def unprocessable(detail: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=detail)


def today() -> date:
    """The workshop's current date (settings.WORKSHOP_TIMEZONE)."""
    return datetime.now(ZoneInfo(settings.WORKSHOP_TIMEZONE)).date()


def is_tracked(part: PartDB) -> bool:
    return part.tracking != "none"


def find_lot(db: Session, tenant_id: uuid.UUID, part_id: uuid.UUID, number: str) -> StockLotDB | None:
    """The part's lot with `number`, compared as the database normalizes it."""
    return db.scalar(
        select(StockLotDB).where(
            StockLotDB.tenant_id == tenant_id,
            StockLotDB.part_id == part_id,
            StockLotDB.normalized_number == func.upper(func.btrim(literal(number))),
        )
    )


def get_or_create_lot(
    db: Session,
    tenant_id: uuid.UUID,
    part: PartDB,
    number: str,
    best_before: date | None,
    user_id: uuid.UUID,
    *,
    require_best_before: bool,
) -> StockLotDB:
    """The part's lot `number`, created if it is new.

    `best_before` is the date printed on the goods. A known lot keeps its
    date: a different one is refused (a typing error or another batch),
    and a lot without a date gets the one given. A new lot needs a date
    when `require_best_before` (receipts and counts of a part that tracks
    best-before dates); a lot that first appears at a withdrawal or a
    transfer may have none until it is counted or corrected.
    """
    lot = find_lot(db, tenant_id, part.id, number)
    if lot is not None:
        if best_before is not None:
            if lot.best_before is None:
                lot.best_before = best_before
            elif lot.best_before != best_before:
                raise conflict(best_before_differs(lot.number, lot.best_before))
        return lot

    if best_before is None and require_best_before:
        raise unprocessable(best_before_required(number))
    lot = StockLotDB(
        tenant_id=tenant_id,
        part_id=part.id,
        number=number,
        best_before=best_before,
        created_by=user_id,
    )
    db.add(lot)
    db.flush()
    return lot


def lot_balance(
    db: Session,
    tenant_id: uuid.UUID,
    part_id: uuid.UUID,
    location_id: uuid.UUID,
    lot_id: uuid.UUID,
) -> Decimal:
    quantity = db.scalar(
        select(StockLotBalanceDB.quantity).where(
            StockLotBalanceDB.tenant_id == tenant_id,
            StockLotBalanceDB.part_id == part_id,
            StockLotBalanceDB.location_id == location_id,
            StockLotBalanceDB.lot_id == lot_id,
        )
    )
    return quantity if quantity is not None else Decimal("0")


def total_in_stock(db: Session, tenant_id: uuid.UUID, lot_id: uuid.UUID) -> Decimal:
    """The lot's stock over all locations."""
    return db.scalar(
        select(func.coalesce(func.sum(StockLotBalanceDB.quantity), 0)).where(
            StockLotBalanceDB.tenant_id == tenant_id,
            StockLotBalanceDB.lot_id == lot_id,
        )
    )


def fefo_order():
    """First expired, first out; lots without a date last, then the oldest
    lot first."""
    return (
        StockLotDB.best_before.asc().nulls_last(),
        StockLotDB.created_at.asc(),
        StockLotDB.normalized_number.asc(),
    )


def allocate_fefo(
    db: Session,
    tenant_id: uuid.UUID,
    part: PartDB,
    location_id: uuid.UUID,
    quantity: Decimal,
) -> list[tuple[StockLotDB, Decimal]]:
    """Take `quantity` of a batch-tracked part from the location's lots,
    first expired first.

    Lots past their best-before date are not picked: taking one is a
    choice the user makes by naming it. If the lots in stock do not cover
    the quantity, the rest is taken from the last lot picked, which then
    goes below zero and flags the location for a count, as for a part
    without lots. With no lot to pick, the user must name the batch.
    """
    rows = db.execute(
        select(StockLotDB, StockLotBalanceDB.quantity)
        .join(StockLotBalanceDB, StockLotBalanceDB.lot_id == StockLotDB.id)
        .where(
            StockLotBalanceDB.tenant_id == tenant_id,
            StockLotBalanceDB.part_id == part.id,
            StockLotBalanceDB.location_id == location_id,
            StockLotBalanceDB.quantity > 0,
            (StockLotDB.best_before.is_(None)) | (StockLotDB.best_before >= today()),
        )
        .order_by(*fefo_order())
    ).all()
    if not rows:
        raise conflict(BATCH_REQUIRED)

    picked: list[tuple[StockLotDB, Decimal]] = []
    remaining = quantity
    for lot, available in rows:
        if remaining <= 0:
            break
        take = min(available, remaining)
        picked.append((lot, take))
        remaining -= take
    if remaining > 0:
        lot, take = picked[-1]
        picked[-1] = (lot, take + remaining)
    return picked


def resolve_lines(
    db: Session,
    tenant_id: uuid.UUID,
    part: PartDB,
    lines,
    user_id: uuid.UUID,
    *,
    require_best_before: bool = False,
) -> list[tuple[StockLotDB, Decimal]]:
    """The lots named by a request (schemas.LotLine), created if new.

    Refuses lines for a part without lots, more than one unit of a serial
    number, and the same lot twice.
    """
    if not is_tracked(part):
        raise unprocessable(NOT_TRACKED)
    resolved: list[tuple[StockLotDB, Decimal]] = []
    seen: set[uuid.UUID] = set()
    for line in lines:
        if part.tracking == "serial" and line.quantity != 1:
            raise unprocessable(SERIAL_IS_ONE_UNIT)
        check_quantity(part, line.quantity)
        lot = get_or_create_lot(
            db, tenant_id, part, line.number, line.best_before, user_id,
            require_best_before=require_best_before and part.tracks_best_before,
        )
        if lot.id in seen:
            raise unprocessable(lot_listed_twice(lot.number))
        seen.add(lot.id)
        resolved.append((lot, line.quantity))
    return resolved


def lots_for_taking(
    db: Session,
    tenant_id: uuid.UUID,
    part: PartDB,
    location_id: uuid.UUID,
    quantity: Decimal,
    lines,
    user_id: uuid.UUID,
) -> list[tuple[StockLotDB | None, Decimal]]:
    """What a withdrawal or an outgoing transfer takes from the location.

    A part without lots: one untracked row. Serial numbers must be named.
    Batches are named, or else picked first expired first.
    """
    if lines:
        return resolve_lines(db, tenant_id, part, lines, user_id)
    if not is_tracked(part):
        return [(None, quantity)]
    if part.tracking == "serial":
        raise unprocessable(SERIALS_REQUIRED)
    return allocate_fefo(db, tenant_id, part, location_id, quantity)


def lots_for_receiving(
    db: Session,
    tenant_id: uuid.UUID,
    part: PartDB,
    quantity: Decimal,
    lines,
    user_id: uuid.UUID,
) -> list[tuple[StockLotDB | None, Decimal]]:
    """What a receipt adds: every lot named, with its best-before date if
    the part tracks them. A serial number already in stock is refused."""
    if not is_tracked(part):
        if lines:
            raise unprocessable(NOT_TRACKED)
        return [(None, quantity)]
    if not lines:
        raise unprocessable(SERIALS_REQUIRED if part.tracking == "serial" else BATCH_REQUIRED_RECEIPT)
    resolved = resolve_lines(db, tenant_id, part, lines, user_id, require_best_before=True)
    if part.tracking == "serial":
        for lot, _ in resolved:
            if total_in_stock(db, tenant_id, lot.id) > 0:
                raise conflict(serial_in_stock(lot.number))
    return resolved


def describe(lots: list[tuple[StockLotDB | None, Decimal]]) -> list[dict]:
    """For the audit log: number and quantity of each lot."""
    return [
        {"lot": lot.number, "quantity": quantity_text(quantity)}
        for lot, quantity in lots
        if lot is not None
    ]
