"""The stock ledger: every change of a balance is one stock_movements row.

Services never write stock_balances themselves. They post a movement, and
the database trigger stock_movements_apply adds it to the balance of the
part at the location in the same statement (see the migration
a3c9e5f17b42). The caller holds the part's row lock (common.lock_part),
so the movements of a part are serialized.
"""

import uuid

from decimal import Decimal

from sqlalchemy import insert, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.workshop.common import conflict, constraint_name
from app.workshop.models import StockBalanceDB, StockMovementDB


LOCATION_ARCHIVED = "The location is archived"

# Raised by the trigger when a movement points at an archived location.
_ARCHIVED_CONSTRAINT = "ck_stock_movements_location_active"


def balance(
    db: Session,
    tenant_id: uuid.UUID,
    part_id: uuid.UUID,
    location_id: uuid.UUID,
) -> Decimal:
    """The part's recorded stock at the location; 0 if it never had any."""
    quantity = db.scalar(
        select(StockBalanceDB.quantity).where(
            StockBalanceDB.tenant_id == tenant_id,
            StockBalanceDB.part_id == part_id,
            StockBalanceDB.location_id == location_id,
        )
    )
    return quantity if quantity is not None else Decimal("0")


def post(
    db: Session,
    *,
    tenant_id: uuid.UUID,
    part_id: uuid.UUID,
    location_id: uuid.UUID,
    kind: str,
    quantity: Decimal,
    user_id: uuid.UUID | None,
    receipt_id: uuid.UUID | None = None,
    withdrawal_id: uuid.UUID | None = None,
    return_id: uuid.UUID | None = None,
    transfer_id: uuid.UUID | None = None,
    reconciliation_id: uuid.UUID | None = None,
) -> Decimal:
    """Add one movement to the ledger; return the location's new balance.

    `quantity` is signed: positive in, negative out. The document the
    movement belongs to must already be flushed.
    """
    statement = (
        insert(StockMovementDB)
        .values(
            id=uuid.uuid4(),
            tenant_id=tenant_id,
            part_id=part_id,
            location_id=location_id,
            kind=kind,
            quantity=quantity,
            user_id=user_id,
            receipt_id=receipt_id,
            withdrawal_id=withdrawal_id,
            return_id=return_id,
            transfer_id=transfer_id,
            reconciliation_id=reconciliation_id,
        )
        .returning(StockMovementDB.balance_after)
    )
    try:
        return db.execute(statement).scalar_one()
    except IntegrityError as error:
        # The caller rolls back; the transaction is aborted either way.
        if constraint_name(error) == _ARCHIVED_CONSTRAINT:
            raise conflict(LOCATION_ARCHIVED) from error
        raise


def clear_count_flag(
    db: Session,
    tenant_id: uuid.UUID,
    part_id: uuid.UUID,
    location_id: uuid.UUID,
) -> None:
    """An approved count: the location's stock is known again."""
    db.execute(
        update(StockBalanceDB)
        .where(
            StockBalanceDB.tenant_id == tenant_id,
            StockBalanceDB.part_id == part_id,
            StockBalanceDB.location_id == location_id,
        )
        .values(needs_count=False)
    )
