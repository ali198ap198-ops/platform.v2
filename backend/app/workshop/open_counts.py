"""Whether stock is being counted in an open stock count (inventering).

Other services ask before they change what a count is counting: a part's
batch or serial tracking, a location's existence, or a balance counted
on its own. They hold common.lock_stock_counts while they ask and act.
"""

import uuid

from sqlalchemy import exists, or_, select
from sqlalchemy.orm import Session

from app.workshop.models import StockCountDB, StockCountLineDB, StockCountUnknownDB


# counting or in review: lines may still be counted, recounted or approved.
OPEN_STATUSES = ("counting", "review")

PART_BEING_COUNTED = (
    "The part is being counted in an open stock count. Approve or cancel the count first."
)
LOCATION_BEING_COUNTED = (
    "The location is being counted in an open stock count. Approve or cancel the count first."
)


def being_counted_in(name: str) -> str:
    return f'The stock is being counted in the stock count "{name}". Count it there.'


def open_count_of_balance(
    db: Session, tenant_id: uuid.UUID, part_id: uuid.UUID, location_id: uuid.UUID,
) -> StockCountDB | None:
    """The open count with a line for the part at the location, if any."""
    return db.scalar(
        select(StockCountDB)
        .join(StockCountLineDB, StockCountLineDB.count_id == StockCountDB.id)
        .where(
            StockCountDB.tenant_id == tenant_id,
            StockCountDB.status.in_(OPEN_STATUSES),
            StockCountLineDB.part_id == part_id,
            StockCountLineDB.location_id == location_id,
        )
        .limit(1)
    )


def part_in_open_count(db: Session, tenant_id: uuid.UUID, part_id: uuid.UUID) -> bool:
    return db.scalar(
        select(exists().where(
            StockCountLineDB.tenant_id == tenant_id,
            StockCountLineDB.part_id == part_id,
            StockCountLineDB.count_id == StockCountDB.id,
            StockCountDB.status.in_(OPEN_STATUSES),
        ))
    )


def location_in_open_count(db: Session, tenant_id: uuid.UUID, location_id: uuid.UUID) -> bool:
    """A line, or an unknown item not yet resolved, at the location in an
    open count."""
    line = exists().where(
        StockCountLineDB.tenant_id == tenant_id,
        StockCountLineDB.location_id == location_id,
        StockCountLineDB.count_id == StockCountDB.id,
        StockCountDB.status.in_(OPEN_STATUSES),
    )
    unknown = exists().where(
        StockCountUnknownDB.tenant_id == tenant_id,
        StockCountUnknownDB.location_id == location_id,
        StockCountUnknownDB.resolution.is_(None),
        StockCountUnknownDB.count_id == StockCountDB.id,
        StockCountDB.status.in_(OPEN_STATUSES),
    )
    return db.scalar(select(or_(line, unknown)))
