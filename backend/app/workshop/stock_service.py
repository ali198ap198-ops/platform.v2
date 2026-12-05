"""Stock movements: withdrawals to work orders, goods receipts and returns.

Every movement locks the part row first (common.lock_part), so stock
changes on one part are serialized with each other and with count
approvals.
"""

import uuid

from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.workshop.common import (
    CONFLICTS_WITH_EXISTING,
    check_quantity,
    commit,
    conflict,
    constraint_name,
    get_open_work_order,
    lock_part,
    quantity_text,
)
from app.workshop.models import (
    PartReturnDB,
    PartWithdrawalDB,
    StockReceiptDB,
)
from app.workshop.schemas import MAX_QUANTITY


RECEIPT_KEY_CONSTRAINT = "uq_stock_receipts_tenant_idempotency_key"
IDEMPOTENCY_KEY_REUSED = (
    "Idempotency-Key has already been used for a different receipt"
)


def _receipt_by_key(
    db: Session,
    tenant_id: uuid.UUID,
    idempotency_key: uuid.UUID,
) -> StockReceiptDB | None:
    return db.scalar(
        select(StockReceiptDB).where(
            StockReceiptDB.tenant_id == tenant_id,
            StockReceiptDB.idempotency_key == idempotency_key,
        )
    )


def _replayed_receipt(existing: StockReceiptDB, user_id: uuid.UUID, data):
    """Return `existing` if the request repeats it exactly, else refuse.

    A key identifies one logical receipt: reusing it for other content
    (another part, quantity, reference or user) is a client error and must
    not be silently ignored.
    """
    if (
        existing.part_id == data.part_id
        and existing.quantity == data.quantity
        and existing.reference == data.reference
        and existing.work_order_id == data.work_order_id
        and existing.user_id == user_id
    ):
        return existing

    raise conflict(IDEMPOTENCY_KEY_REUSED)


def net_quantities(
    db: Session,
    tenant_id: uuid.UUID,
    work_order_id: uuid.UUID,
) -> dict[uuid.UUID, Decimal]:
    """Part id -> withdrawn minus returned on the work order."""
    net: dict[uuid.UUID, Decimal] = {}
    for part_id, quantity in db.execute(
        select(PartWithdrawalDB.part_id, func.sum(PartWithdrawalDB.quantity))
        .where(
            PartWithdrawalDB.tenant_id == tenant_id,
            PartWithdrawalDB.work_order_id == work_order_id,
        )
        .group_by(PartWithdrawalDB.part_id)
    ):
        net[part_id] = net.get(part_id, Decimal("0")) + quantity
    for part_id, quantity in db.execute(
        select(PartReturnDB.part_id, func.sum(PartReturnDB.quantity))
        .where(
            PartReturnDB.tenant_id == tenant_id,
            PartReturnDB.work_order_id == work_order_id,
        )
        .group_by(PartReturnDB.part_id)
    ):
        net[part_id] = net.get(part_id, Decimal("0")) - quantity
    return net


class StockService:

    @staticmethod
    def create_withdrawal(
        db: Session,
        tenant_id: uuid.UUID,
        user_id: uuid.UUID,
        data,
    ) -> PartWithdrawalDB:

        try:
            part = lock_part(db, tenant_id, data.part_id)
            check_quantity(part, data.quantity)
            work_order = get_open_work_order(db, tenant_id, data.work_order_id)

            # The technician is never blocked: if the system shows less than
            # was taken, the part was on the shelf but not in the system.
            # The stock goes to zero, the difference is recorded on the
            # withdrawal and the part is flagged for count.
            shortfall = max(Decimal("0"), data.quantity - part.stock_quantity)
            part.stock_quantity -= data.quantity - shortfall
            if shortfall:
                part.needs_count = True

            withdrawal = PartWithdrawalDB(
                tenant_id=tenant_id,
                part_id=part.id,
                work_order_id=work_order.id,
                user_id=user_id,
                quantity=data.quantity,
                shortfall=shortfall,
            )

            db.add(withdrawal)
            commit(db)
            db.refresh(withdrawal)

            return withdrawal

        except Exception:
            # Releases the row lock and discards any partial change.
            db.rollback()
            raise

    @staticmethod
    def get_withdrawals(db: Session, tenant_id: uuid.UUID):
        return db.scalars(
            select(PartWithdrawalDB)
            .where(PartWithdrawalDB.tenant_id == tenant_id)
            .order_by(PartWithdrawalDB.created_at.desc())
        ).all()

    @staticmethod
    def create_receipt(
        db: Session,
        tenant_id: uuid.UUID,
        user_id: uuid.UUID,
        idempotency_key: uuid.UUID,
        data,
    ) -> tuple[StockReceiptDB, bool]:
        """Register a receipt once per idempotency key.

        Returns (receipt, created). A repeated request with the same key and
        the same content returns the original receipt with created=False and
        does not change stock again. The same key with different content
        is refused with 409.
        """

        try:
            # Same lock as withdrawals and reconciliations: the increase is
            # serialized with every other stock change of the part, and a
            # pending count becomes stale (and cannot be approved) once a
            # receipt has changed the stock. Repeated requests for the same
            # part are serialized here too, so the second one finds the
            # receipt committed by the first.
            part = lock_part(db, tenant_id, data.part_id)

            existing = _receipt_by_key(db, tenant_id, idempotency_key)
            if existing is not None:
                db.rollback()  # release the part lock; nothing was changed
                return _replayed_receipt(existing, user_id, data), False

            check_quantity(part, data.quantity)

            if part.stock_quantity > MAX_QUANTITY - data.quantity:
                raise conflict("Stock would exceed the maximum quantity")

            work_order = None
            if data.work_order_id is not None:
                work_order = get_open_work_order(db, tenant_id, data.work_order_id)

            if data.location:
                part.location = data.location

            receipt = StockReceiptDB(
                tenant_id=tenant_id,
                part_id=part.id,
                user_id=user_id,
                quantity=data.quantity,
                reference=data.reference,
                work_order_id=data.work_order_id,
                idempotency_key=idempotency_key,
            )
            db.add(receipt)

            if work_order is None:
                part.stock_quantity += data.quantity
            else:
                # Received for a repair: in and straight out to the work
                # order. Stock is unchanged; both movements are recorded.
                db.add(PartWithdrawalDB(
                    tenant_id=tenant_id,
                    part_id=part.id,
                    work_order_id=work_order.id,
                    user_id=user_id,
                    quantity=data.quantity,
                ))

            try:
                db.commit()
            except IntegrityError as error:
                db.rollback()
                if constraint_name(error) != RECEIPT_KEY_CONSTRAINT:
                    raise conflict(CONFLICTS_WITH_EXISTING) from error
                # A concurrent request with the same key (for another part,
                # so not serialized by the lock above) committed first. The
                # unique constraint is the guarantee; decide from its row.
                existing = _receipt_by_key(db, tenant_id, idempotency_key)
                if existing is None:
                    raise conflict(CONFLICTS_WITH_EXISTING) from error
                return _replayed_receipt(existing, user_id, data), False

            db.refresh(receipt)

            return receipt, True

        except Exception:
            # Releases the row lock and discards any partial change.
            db.rollback()
            raise

    @staticmethod
    def get_receipts(db: Session, tenant_id: uuid.UUID):
        return db.scalars(
            select(StockReceiptDB)
            .where(StockReceiptDB.tenant_id == tenant_id)
            .order_by(StockReceiptDB.created_at.desc())
        ).all()

    @staticmethod
    def create_return(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID, data) -> PartReturnDB:
        """Put unused material from a work order back in stock."""
        try:
            # Locking the work order serializes returns on it, so two
            # concurrent returns cannot together exceed what was taken.
            work_order = get_open_work_order(
                db, tenant_id, data.work_order_id, lock=True,
            )
            part = lock_part(db, tenant_id, data.part_id)
            check_quantity(part, data.quantity)

            on_order = net_quantities(db, tenant_id, work_order.id).get(part.id, Decimal("0"))
            if data.quantity > on_order:
                raise conflict(
                    f"Only {quantity_text(on_order)} of this part is on the work order"
                )

            part.stock_quantity += data.quantity
            returned = PartReturnDB(
                tenant_id=tenant_id,
                part_id=part.id,
                work_order_id=work_order.id,
                user_id=user_id,
                quantity=data.quantity,
            )
            db.add(returned)
            commit(db)
            db.refresh(returned)
            return returned
        except Exception:
            db.rollback()
            raise


stock_service = StockService()
