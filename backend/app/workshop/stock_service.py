"""Stock documents: withdrawals to work orders, goods receipts, returns
and transfers between locations.

Every document locks the part row (common.lock_part), so stock changes of
one part are serialized with each other and with count approvals, and
records its change of stock as rows in the ledger (app/workshop/ledger.py):
one row per lot for a part with batch or serial numbers (app/workshop/lots.py).
"""

import uuid

from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.workshop import ledger, lots
from app.workshop.common import (
    internal_order,
    CONFLICTS_WITH_EXISTING,
    check_quantity,
    commit,
    conflict,
    constraint_name,
    get_open_work_order,
    lock_part,
    not_found,
    quantity_text,
)
from app.workshop.locations_service import (
    active_location,
    get_location,
    location_for_part,
    location_for_taking,
)
from app.workshop.models import (
    PartDB,
    PartReturnDB,
    PartWithdrawalDB,
    StockLotDB,
    StockMovementDB,
    StockReceiptDB,
    StockTransferDB,
)
from app.workshop.purchasing_service import receive_on_line
from app.workshop.schemas import MAX_QUANTITY


RECEIPT_KEY_CONSTRAINT = "uq_stock_receipts_tenant_idempotency_key"
TRANSFER_KEY_CONSTRAINT = "uq_stock_transfers_tenant_idempotency_key"
IDEMPOTENCY_KEY_REUSED = (
    "Idempotency-Key has already been used for a different receipt"
)
TRANSFER_KEY_REUSED = (
    "Idempotency-Key has already been used for a different transfer"
)
STOCK_LIMIT = "Stock would exceed the maximum quantity"
RETURN_LOTS_REQUIRED = (
    "Give the batches or serial numbers returned: the work order holds "
    "the part from more than one"
)


def lot_not_on_order(number: str, on_order: Decimal) -> str:
    return f"Only {quantity_text(on_order)} of {number} is on the work order"


def _same_lots(db: Session, tenant_id: uuid.UUID, part_id: uuid.UUID,
               recorded: list[dict], lines) -> bool:
    """Whether a repeated request names the lots the document recorded.
    Numbers are compared as the database normalizes them."""
    if not lines:
        return not recorded
    wanted: dict[uuid.UUID, Decimal] = {}
    for line in lines:
        lot = lots.find_lot(db, tenant_id, part_id, line.number)
        if lot is None:
            return False
        wanted[lot.id] = wanted.get(lot.id, Decimal("0")) + line.quantity
    return wanted == {entry["lot_id"]: entry["quantity"] for entry in recorded}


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


def _replayed_receipt(db: Session, existing: StockReceiptDB, user_id: uuid.UUID, data):
    """Return `existing` if the request repeats it exactly, else refuse.

    A key identifies one logical receipt: reusing it for other content
    (another part, quantity, reference, lots or user) is a client error
    and must not be silently ignored.
    """
    if (
        existing.part_id == data.part_id
        and existing.quantity == data.quantity
        and existing.reference == data.reference
        and existing.work_order_id == data.work_order_id
        and existing.purchase_order_line_id == data.purchase_order_line_id
        and (data.location_id is None or existing.location_id == data.location_id)
        and existing.user_id == user_id
        and _same_lots(db, existing.tenant_id, existing.part_id, existing.lots, data.lots)
    ):
        return existing

    raise conflict(IDEMPOTENCY_KEY_REUSED)


def _check_room(current: Decimal, quantity: Decimal) -> None:
    """409 if adding `quantity` would overflow the balance column."""
    if current > MAX_QUANTITY - quantity:
        raise conflict(STOCK_LIMIT)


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


def net_lot_quantities(
    db: Session,
    tenant_id: uuid.UUID,
    work_order_id: uuid.UUID,
) -> dict[tuple[uuid.UUID, uuid.UUID], Decimal]:
    """(part id, lot id) -> withdrawn minus returned on the work order."""
    net: dict[tuple[uuid.UUID, uuid.UUID], Decimal] = {}
    for document, column in (
        (PartWithdrawalDB, StockMovementDB.withdrawal_id),
        (PartReturnDB, StockMovementDB.return_id),
    ):
        for part_id, lot_id, quantity in db.execute(
            select(StockMovementDB.part_id, StockMovementDB.lot_id, func.sum(StockMovementDB.quantity))
            .join(document, document.id == column)
            .where(
                StockMovementDB.tenant_id == tenant_id,
                document.tenant_id == tenant_id,
                document.work_order_id == work_order_id,
                StockMovementDB.lot_id.is_not(None),
            )
            .group_by(StockMovementDB.part_id, StockMovementDB.lot_id)
        ):
            # What leaves stock goes onto the order: a withdrawal's rows
            # are negative and add to it, a return's positive and take
            # from it.
            key = (part_id, lot_id)
            net[key] = net.get(key, Decimal("0")) - quantity
    return net


def _lots_returned(
    db: Session,
    tenant_id: uuid.UUID,
    user_id: uuid.UUID,
    part: PartDB,
    work_order_id: uuid.UUID,
    on_order: Decimal,
    data,
) -> list[tuple[StockLotDB | None, Decimal]]:
    """The lots a return puts back: of those the order holds.

    Material taken before the part got batch or serial numbers is on the
    order without a lot; it may come back under the lot printed on it.
    """
    if not lots.is_tracked(part):
        if data.lots:
            raise lots.unprocessable(lots.NOT_TRACKED)
        return [(None, data.quantity)]

    held = {
        lot_id: quantity
        for (part_id, lot_id), quantity in net_lot_quantities(db, tenant_id, work_order_id).items()
        if part_id == part.id and quantity > 0
    }
    without_lot = max(Decimal("0"), on_order - sum(held.values(), Decimal("0")))

    if not data.lots:
        if len(held) == 1 and not without_lot:
            (lot_id, quantity), = held.items()
            if data.quantity <= quantity:
                return [(db.get(StockLotDB, lot_id), data.quantity)]
        raise lots.unprocessable(RETURN_LOTS_REQUIRED)

    returned: list[tuple[StockLotDB | None, Decimal]] = []
    seen: set[uuid.UUID] = set()
    for line in data.lots:
        if part.tracking == "serial" and line.quantity != 1:
            raise lots.unprocessable(lots.SERIAL_IS_ONE_UNIT)
        check_quantity(part, line.quantity)
        lot = lots.find_lot(db, tenant_id, part.id, line.number)
        from_lot = held.get(lot.id, Decimal("0")) if lot is not None else Decimal("0")
        beyond = max(Decimal("0"), line.quantity - from_lot)
        if beyond > without_lot:
            raise conflict(lot_not_on_order(lot.number if lot else line.number, from_lot))
        without_lot -= beyond
        if lot is None:
            lot = lots.get_or_create_lot(
                db, tenant_id, part, line.number, line.best_before, user_id,
                require_best_before=False,
            )
        if lot.id in seen:
            raise lots.unprocessable(lots.lot_listed_twice(lot.number))
        seen.add(lot.id)
        returned.append((lot, line.quantity))
    return returned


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
            if data.purpose == "work_order":
                work_order = get_open_work_order(db, tenant_id, data.work_order_id)
            else:
                work_order = internal_order(db, tenant_id, data.purpose)
            location = location_for_taking(db, tenant_id, user_id, part, data.location_id)

            # The technician is never blocked: if the location shows less
            # than was taken, the part was there but not in the system. The
            # balance goes below zero and the ledger flags the location for
            # a count; the uncovered part is kept on the withdrawal.
            available = max(Decimal("0"), ledger.balance(db, tenant_id, part.id, location.id))
            shortfall = max(Decimal("0"), data.quantity - available)
            taken = lots.lots_for_taking(
                db, tenant_id, part, location.id, data.quantity, data.lots, user_id,
            )

            withdrawal = PartWithdrawalDB(
                tenant_id=tenant_id,
                part_id=part.id,
                work_order_id=work_order.id,
                user_id=user_id,
                quantity=data.quantity,
                location_id=location.id,
                shortfall=shortfall,
            )
            db.add(withdrawal)
            db.flush()
            for lot, quantity in taken:
                ledger.post(
                    db, tenant_id=tenant_id, part_id=part.id, location_id=location.id,
                    kind="withdrawal", quantity=-quantity, user_id=user_id,
                    withdrawal_id=withdrawal.id, lot_id=lot.id if lot else None,
                )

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
                replayed = _replayed_receipt(db, existing, user_id, data)
                db.rollback()  # release the part lock; nothing was changed
                return replayed, False

            check_quantity(part, data.quantity)

            work_order = None
            if data.work_order_id is not None:
                work_order = get_open_work_order(db, tenant_id, data.work_order_id)

            location = location_for_part(db, tenant_id, part, data.location_id)
            _check_room(ledger.balance(db, tenant_id, part.id, location.id), data.quantity)
            received = lots.lots_for_receiving(db, tenant_id, part, data.quantity, data.lots, user_id)

            # The key is unique per tenant: a concurrent request with the
            # same key (for another part, so not serialized by the lock
            # above) makes the insert of the receipt wait and then fail,
            # or makes the commit fail.
            try:
                receipt = StockReceiptDB(
                    tenant_id=tenant_id,
                    part_id=part.id,
                    user_id=user_id,
                    quantity=data.quantity,
                    reference=data.reference,
                    work_order_id=data.work_order_id,
                    purchase_order_line_id=data.purchase_order_line_id,
                    location_id=location.id,
                    idempotency_key=idempotency_key,
                )
                db.add(receipt)
                db.flush()
                if data.purchase_order_line_id is not None:
                    receive_on_line(db, tenant_id, data.purchase_order_line_id, part.id, data.quantity)
                for lot, quantity in received:
                    ledger.post(
                        db, tenant_id=tenant_id, part_id=part.id, location_id=location.id,
                        kind="receipt", quantity=quantity, user_id=user_id,
                        receipt_id=receipt.id, lot_id=lot.id if lot else None,
                    )

                if work_order is not None:
                    # Received for a repair: in and straight out to the work
                    # order. The balance is unchanged; both movements are
                    # recorded.
                    withdrawal = PartWithdrawalDB(
                        tenant_id=tenant_id,
                        part_id=part.id,
                        work_order_id=work_order.id,
                        user_id=user_id,
                        quantity=data.quantity,
                        location_id=location.id,
                    )
                    db.add(withdrawal)
                    db.flush()
                    for lot, quantity in received:
                        ledger.post(
                            db, tenant_id=tenant_id, part_id=part.id, location_id=location.id,
                            kind="withdrawal", quantity=-quantity, user_id=user_id,
                            withdrawal_id=withdrawal.id, lot_id=lot.id if lot else None,
                        )
                db.commit()
            except IntegrityError as error:
                db.rollback()
                if constraint_name(error) != RECEIPT_KEY_CONSTRAINT:
                    raise conflict(CONFLICTS_WITH_EXISTING) from error
                # The other request committed first. The unique constraint
                # is the guarantee; decide from its row.
                existing = _receipt_by_key(db, tenant_id, idempotency_key)
                if existing is None:
                    raise conflict(CONFLICTS_WITH_EXISTING) from error
                return _replayed_receipt(db, existing, user_id, data), False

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

            location = location_for_taking(db, tenant_id, user_id, part, data.location_id)
            _check_room(ledger.balance(db, tenant_id, part.id, location.id), data.quantity)
            put_back = _lots_returned(db, tenant_id, user_id, part, work_order.id, on_order, data)

            returned = PartReturnDB(
                tenant_id=tenant_id,
                part_id=part.id,
                work_order_id=work_order.id,
                user_id=user_id,
                quantity=data.quantity,
                location_id=location.id,
            )
            db.add(returned)
            db.flush()
            for lot, quantity in put_back:
                ledger.post(
                    db, tenant_id=tenant_id, part_id=part.id, location_id=location.id,
                    kind="return", quantity=quantity, user_id=user_id,
                    return_id=returned.id, lot_id=lot.id if lot else None,
                )
            commit(db)
            db.refresh(returned)
            return returned
        except Exception:
            db.rollback()
            raise


    @staticmethod
    def create_transfer(
        db: Session,
        tenant_id: uuid.UUID,
        user_id: uuid.UUID,
        idempotency_key: uuid.UUID,
        data,
    ) -> tuple[StockTransferDB, bool]:
        """Move stock between two locations, once per idempotency key.

        Returns (transfer, created) like create_receipt. The source may go
        below zero (the stock was there but not in the system); it is then
        flagged for a count, as for a withdrawal.
        """
        try:
            part = lock_part(db, tenant_id, data.part_id)

            existing = _transfer_by_key(db, tenant_id, idempotency_key)
            if existing is not None:
                replayed = _replayed_transfer(db, existing, user_id, data)
                db.rollback()
                return replayed, False

            check_quantity(part, data.quantity)
            source = active_location(db, tenant_id, data.from_location_id)
            target = active_location(db, tenant_id, data.to_location_id)
            _check_room(ledger.balance(db, tenant_id, part.id, target.id), data.quantity)
            moved = lots.lots_for_taking(
                db, tenant_id, part, source.id, data.quantity, data.lots, user_id,
            )

            # As for receipts: a concurrent request with the same key
            # fails at the insert or at the commit.
            try:
                transfer = StockTransferDB(
                    tenant_id=tenant_id,
                    part_id=part.id,
                    from_location_id=source.id,
                    to_location_id=target.id,
                    quantity=data.quantity,
                    user_id=user_id,
                    idempotency_key=idempotency_key,
                )
                db.add(transfer)
                db.flush()
                for lot, quantity in moved:
                    ledger.post(
                        db, tenant_id=tenant_id, part_id=part.id, location_id=source.id,
                        kind="transfer_out", quantity=-quantity, user_id=user_id,
                        transfer_id=transfer.id, lot_id=lot.id if lot else None,
                    )
                    ledger.post(
                        db, tenant_id=tenant_id, part_id=part.id, location_id=target.id,
                        kind="transfer_in", quantity=quantity, user_id=user_id,
                        transfer_id=transfer.id, lot_id=lot.id if lot else None,
                    )
                db.commit()
            except IntegrityError as error:
                db.rollback()
                if constraint_name(error) != TRANSFER_KEY_CONSTRAINT:
                    raise conflict(CONFLICTS_WITH_EXISTING) from error
                existing = _transfer_by_key(db, tenant_id, idempotency_key)
                if existing is None:
                    raise conflict(CONFLICTS_WITH_EXISTING) from error
                return _replayed_transfer(db, existing, user_id, data), False

            db.refresh(transfer)
            return transfer, True

        except Exception:
            db.rollback()
            raise

    @staticmethod
    def get_transfers(db: Session, tenant_id: uuid.UUID, limit: int):
        return db.scalars(
            select(StockTransferDB)
            .where(StockTransferDB.tenant_id == tenant_id)
            .order_by(StockTransferDB.created_at.desc())
            .limit(limit)
        ).all()

    @staticmethod
    def get_movements(
        db: Session,
        tenant_id: uuid.UUID,
        part_id: uuid.UUID | None,
        location_id: uuid.UUID | None,
        before_sequence: int | None,
        limit: int,
        lot_id: uuid.UUID | None = None,
    ):
        """The ledger, newest first, for a part, a location and/or a lot.
        The next page starts below the last row's sequence."""
        query = select(StockMovementDB).where(StockMovementDB.tenant_id == tenant_id)
        if part_id is not None:
            if db.scalar(select(PartDB.id).where(PartDB.id == part_id, PartDB.tenant_id == tenant_id)) is None:
                raise not_found("Part")
            query = query.where(StockMovementDB.part_id == part_id)
        if location_id is not None:
            # Archived locations too: their history stays readable.
            get_location(db, tenant_id, location_id)
            query = query.where(StockMovementDB.location_id == location_id)
        if lot_id is not None:
            if db.scalar(select(StockLotDB.id).where(
                StockLotDB.id == lot_id, StockLotDB.tenant_id == tenant_id,
            )) is None:
                raise not_found("Lot")
            query = query.where(StockMovementDB.lot_id == lot_id)
        if before_sequence is not None:
            query = query.where(StockMovementDB.sequence < before_sequence)
        return db.scalars(
            query.order_by(StockMovementDB.sequence.desc()).limit(limit)
        ).all()


def _transfer_by_key(db: Session, tenant_id: uuid.UUID, key: uuid.UUID) -> StockTransferDB | None:
    return db.scalar(
        select(StockTransferDB).where(
            StockTransferDB.tenant_id == tenant_id,
            StockTransferDB.idempotency_key == key,
        )
    )


def _replayed_transfer(db: Session, existing: StockTransferDB, user_id: uuid.UUID,
                       data) -> StockTransferDB:
    """As _replayed_receipt. Lots picked first-expired-first-out are not
    named by the request, so a repeat without lots matches them."""
    if (
        existing.part_id == data.part_id
        and existing.from_location_id == data.from_location_id
        and existing.to_location_id == data.to_location_id
        and existing.quantity == data.quantity
        and existing.user_id == user_id
        and (
            data.lots is None
            or _same_lots(db, existing.tenant_id, existing.part_id, existing.lots, data.lots)
        )
    ):
        return existing
    raise conflict(TRANSFER_KEY_REUSED)


stock_service = StockService()
