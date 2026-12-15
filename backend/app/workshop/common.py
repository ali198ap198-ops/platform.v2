"""Helpers shared by the workshop services.

Transactions, error translation and the row locks that serialize stock
changes. Every lookup here is filtered on the tenant.
"""

import uuid

from datetime import datetime, timezone
from decimal import Decimal

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.security.permissions import Permission, has_permission
from app.workshop.models import PartDB, WorkOrderDB


# A completed or invoiced work order accepts no more material or time.
CLOSED_STATUSES = ("completed", "invoiced")
WORK_ORDER_CLOSED = "The work order is completed. Reopen it first."

CONFLICTS_WITH_EXISTING = "The change conflicts with existing data"
WHOLE_UNITS_ONLY = "The part is counted in whole units"
CONCURRENT_CHANGE = "The change conflicted with a concurrent change. Try again."

# deadlock_detected, lock_not_available, serialization_failure: the
# transaction was aborted by the database because of a concurrent change.
CONCURRENCY_SQLSTATES = {"40P01", "55P03", "40001"}


def now() -> datetime:
    return datetime.now(timezone.utc)


def not_found(what: str) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail=f"{what} not found",
    )


def conflict(detail: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_409_CONFLICT, detail=detail)


def constraint_name(error: IntegrityError) -> str | None:
    diag = getattr(error.orig, "diag", None)
    return getattr(diag, "constraint_name", None)


def sqlstate(error: Exception) -> str | None:
    orig = getattr(error, "orig", None)
    return getattr(orig, "sqlstate", None) or getattr(
        getattr(orig, "diag", None), "sqlstate", None,
    )


def commit(
    db: Session,
    unique_constraint: str | None = None,
    duplicate_detail: str | None = None,
) -> None:
    """Commit the current transaction, rolling back on any failure.

    IntegrityError is translated to 409 Conflict. A violation of
    `unique_constraint` gets `duplicate_detail` as its message.
    """
    try:
        db.commit()

    except IntegrityError as error:
        db.rollback()

        if (
            unique_constraint is not None
            and constraint_name(error) == unique_constraint
        ):
            detail = duplicate_detail
        else:
            detail = CONFLICTS_WITH_EXISTING

        raise conflict(detail) from error

    except Exception:
        db.rollback()
        raise


def quantity_text(quantity: Decimal) -> str:
    """2.500 -> "2.5", 3.000 -> "3": for messages and the audit log."""
    return f"{quantity.normalize():f}"


def check_quantity(part: PartDB, quantity: Decimal) -> None:
    """422 unless `quantity` suits the part: whole for whole-unit parts."""
    if part.whole_units and quantity != quantity.to_integral_value():
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=WHOLE_UNITS_ONLY,
        )


def _codes_key(tenant_id: uuid.UUID) -> str:
    return f"part-codes:{tenant_id}"


def claim_code(db: Session, tenant_id: uuid.UUID, normalized: str) -> None:
    """Hold the tenant's code `normalized` until the transaction ends.

    Article numbers, aliases and barcodes share one namespace: a scanned
    code must give one part. They live in two tables, so no unique index
    covers both; every operation that gives a part a code takes this lock
    first, then checks both tables. It is taken before any row lock and
    at most one per transaction, so it cannot be part of a lock cycle.
    The tenant's shared code lock comes first, so that claim_all_codes
    waits for it.
    """
    db.execute(select(func.pg_advisory_xact_lock_shared(func.hashtextextended(_codes_key(tenant_id), 0))))
    key = f"part-code:{tenant_id}:{normalized}"
    db.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(key, 0))))


def claim_all_codes(db: Session, tenant_id: uuid.UUID) -> None:
    """Hold every code of the tenant until the transaction ends: no other
    transaction can give a part a number, alias or barcode meanwhile. For
    an import that creates many parts in one transaction, in place of one
    claim_code per number. Taken before any row lock, like claim_code."""
    db.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(_codes_key(tenant_id), 0))))


def lock_stock_counts(db: Session, tenant_id: uuid.UUID) -> None:
    """Hold the tenant's stock count lines until the transaction ends.

    Lines are added to counts (when a count is created and when goods are
    found while counting) only under this lock, and a part's tracking
    changes and a location is archived only under it, after checking that
    no open count has lines for them. It is taken before any row lock
    except that of the count itself, so it cannot be part of a lock cycle.
    """
    key = f"stock-counts:{tenant_id}"
    db.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(key, 0))))


def lock_part(db: Session, tenant_id: uuid.UUID, part_id: uuid.UUID) -> PartDB:
    """Lock the part row, or 404.

    Every stock change and every part number change takes this lock first,
    so they are serialized per part.
    """
    part = db.scalar(
        select(PartDB)
        .where(PartDB.id == part_id, PartDB.tenant_id == tenant_id)
        .with_for_update()
        # The part may already be in the session, read before the lock:
        # its stock is read again now that no one else can change it.
        .execution_options(populate_existing=True)
    )
    if not part:
        raise not_found("Part")
    return part


def get_work_order(
    db: Session,
    tenant_id: uuid.UUID,
    work_order_id: uuid.UUID,
    lock: bool = False,
) -> WorkOrderDB:
    query = select(WorkOrderDB).where(
        WorkOrderDB.id == work_order_id,
        WorkOrderDB.tenant_id == tenant_id,
    )
    if lock:
        query = query.with_for_update()
    work_order = db.scalar(query)
    if not work_order:
        raise not_found("Work order")
    return work_order


# Material that goes to no customer job: the 10-second withdrawal books it
# on one standing order per company, so every withdrawal still has an order
# (the table requires one) and the consumption can be followed. These
# orders are never completed, so they never reach the billing queue.
INTERNAL_ORDERS = {
    "internal": ("INTERN", "Intern verkstad – förbrukningsmaterial"),
    "warranty": ("GARANTI", "Garanti/reklamation – material"),
}
INTERNAL_ORDER_NUMBERS = tuple(number for number, _ in INTERNAL_ORDERS.values())
INTERNAL_ORDER_NOT_COMPLETED = "Internal material orders are never completed or invoiced"


def internal_order(db: Session, tenant_id: uuid.UUID, purpose: str) -> WorkOrderDB:
    """The company's standing order for `purpose`, made the first time."""
    number, description = INTERNAL_ORDERS[purpose]
    query = select(WorkOrderDB).where(WorkOrderDB.tenant_id == tenant_id, WorkOrderDB.order_number == number)
    order = db.scalar(query.with_for_update())
    if order is not None:
        if order.status in CLOSED_STATUSES:
            order.status = "open"
        return order
    try:
        with db.begin_nested():
            order = WorkOrderDB(tenant_id=tenant_id, order_number=number, description=description, priority="low")
            db.add(order)
    except IntegrityError:
        # Made at the same moment by someone else.
        order = db.scalar(query.with_for_update())
    return order


def get_open_work_order(
    db: Session,
    tenant_id: uuid.UUID,
    work_order_id: uuid.UUID,
    lock: bool = False,
) -> WorkOrderDB:
    """The work order, or 404; 409 if it is completed or invoiced."""
    work_order = get_work_order(db, tenant_id, work_order_id, lock=lock)
    if work_order.status in CLOSED_STATUSES:
        raise conflict(WORK_ORDER_CLOSED)
    return work_order


NOT_YOUR_JOB = "The work order is assigned to another technician"


def is_office(role: str) -> bool:
    """Plans and assigns work orders, so may act on anyone's job."""
    return has_permission(role, Permission.MANAGE_WORK_ORDERS)


def check_may_work_on(work_order: WorkOrderDB, user_id: uuid.UUID, role: str) -> None:
    """A technician works on their own jobs and on unassigned ones."""
    if is_office(role):
        return
    if work_order.assigned_to is not None and work_order.assigned_to != user_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=NOT_YOUR_JOB)
