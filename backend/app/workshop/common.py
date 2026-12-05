"""Helpers shared by the workshop services.

Transactions, error translation and the row locks that serialize stock
changes. Every lookup here is filtered on the tenant.
"""

import uuid

from datetime import datetime, timezone

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.workshop.models import PartDB, WorkOrderDB


# A completed or invoiced work order accepts no more material or time.
CLOSED_STATUSES = ("completed", "invoiced")
WORK_ORDER_CLOSED = "The work order is completed. Reopen it first."

CONFLICTS_WITH_EXISTING = "The change conflicts with existing data"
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


def lock_part(db: Session, tenant_id: uuid.UUID, part_id: uuid.UUID) -> PartDB:
    """Lock the part row, or 404.

    Every stock change and every part number change takes this lock first,
    so they are serialized per part.
    """
    part = db.scalar(
        select(PartDB)
        .where(PartDB.id == part_id, PartDB.tenant_id == tenant_id)
        .with_for_update()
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
