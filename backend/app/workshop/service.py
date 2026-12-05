
import uuid

from contextlib import contextmanager
from datetime import datetime, timezone

from sqlalchemy import func, select, union
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session, selectinload

from fastapi import HTTPException, status

from app.security.models import UserDB
from app.workshop.models import (
    WorkOrderDB,
    PartDB,
    PartNumberDB,
    PartReturnDB,
    PartWithdrawalDB,
    ReconciliationDB,
    StockReceiptDB,
)
from app.workshop.schemas import MAX_QUANTITY


def _constraint_name(error: IntegrityError) -> str | None:
    diag = getattr(error.orig, "diag", None)
    return getattr(diag, "constraint_name", None)


def _commit(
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
            and _constraint_name(error) == unique_constraint
        ):
            detail = duplicate_detail
        else:
            detail = "The change conflicts with existing data"

        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=detail,
        )

    except Exception:
        db.rollback()
        raise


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

    raise HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail=IDEMPOTENCY_KEY_REUSED,
    )


ARTICLE_NUMBER_EXISTS = "Article number already exists"

# A completed or invoiced work order accepts no more material.
CLOSED_STATUSES = ("completed", "invoiced")
WORK_ORDER_CLOSED = "The work order is completed. Reopen it first."

# Unique constraints that mean "this number is already active in the tenant".
# The pre-checks give the same message in the common case; these are the
# real guards against concurrent changes.
_NUMBER_CONSTRAINTS = {
    "uq_parts_tenant_article_number": ARTICLE_NUMBER_EXISTS,
    "uq_part_numbers_active_number": ARTICLE_NUMBER_EXISTS,
    "uq_part_numbers_active_primary":
        "The part's primary number was changed concurrently",
}


CONCURRENT_CHANGE = "The change conflicted with a concurrent change. Try again."

# deadlock_detected, lock_not_available, serialization_failure: the
# transaction was aborted by the database because of a concurrent change.
_CONCURRENCY_SQLSTATES = {"40P01", "55P03", "40001"}


def _sqlstate(error: Exception) -> str | None:
    orig = getattr(error, "orig", None)
    return getattr(orig, "sqlstate", None) or getattr(
        getattr(orig, "diag", None), "sqlstate", None,
    )


@contextmanager
def _number_transaction(db: Session):
    """Run a part number change as one transaction.

    Any failure rolls back (releasing row locks). Unique index violations
    become 409 with a specific message; a deadlock or other concurrency
    abort becomes 409 asking the client to retry, instead of a 500.
    """
    try:
        yield

    except HTTPException:
        db.rollback()
        raise

    except IntegrityError as error:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=_NUMBER_CONSTRAINTS.get(
                _constraint_name(error),
                "The change conflicts with existing data",
            ),
        )

    except OperationalError as error:
        db.rollback()
        if _sqlstate(error) in _CONCURRENCY_SQLSTATES:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=CONCURRENT_CHANGE,
            )
        raise

    except Exception:
        db.rollback()
        raise


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _normalize(db: Session, number: str) -> str:
    # Same expression as the part_numbers.normalized_number column, so
    # application checks and the unique index always agree.
    return db.scalar(select(func.upper(func.btrim(number))))


def _active_number(
    db: Session,
    tenant_id: uuid.UUID,
    normalized: str,
    lock: bool = False,
) -> PartNumberDB | None:
    query = select(PartNumberDB).where(
        PartNumberDB.tenant_id == tenant_id,
        PartNumberDB.normalized_number == normalized,
        PartNumberDB.retired_at.is_(None),
    )
    if lock:
        query = query.with_for_update()
    return db.scalar(query)


# Lock order for part number changes (see the lock analysis in the tests):
#   1. the part's own row (_lock_part), never another part's row;
#   2. row locks on the part's own number rows;
#   3. a row lock on another part's number only in the pre-checks of
#      create_part and add_alias, which then either abort at once (409) or,
#      if the row was retired meanwhile, hold no lock on it;
#   4. unique keys: parts.article_number before part_numbers.
# No transaction waits for a lock while holding one that another number
# change can wait for in the opposite order, so no cycle can form. Any
# deadlock that still occurs becomes 409 via _number_transaction.
def _lock_part(db: Session, tenant_id: uuid.UUID, part_id: uuid.UUID) -> PartDB:
    # Serializes every number change (and withdrawal/reconciliation) on the
    # same part.
    part = db.scalar(
        select(PartDB)
        .where(
            PartDB.id == part_id,
            PartDB.tenant_id == tenant_id,
        )
        .with_for_update()
    )

    if not part:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Part not found",
        )

    return part


def _retire(number: PartNumberDB, user_id: uuid.UUID | None) -> None:
    # The only permitted change to an existing history row.
    number.retired_at = _now()
    number.retired_by = user_id


class WorkshopService:

    @staticmethod
    def create_work_order(
        db: Session,
        tenant_id: uuid.UUID,
        data,
    ) -> WorkOrderDB:

        existing = db.scalar(
            select(WorkOrderDB).where(
                WorkOrderDB.tenant_id == tenant_id,
                WorkOrderDB.order_number == data.order_number,
            )
        )

        if existing:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Work order already exists",
            )

        work_order = WorkOrderDB(
            tenant_id=tenant_id,
            order_number=data.order_number,
            description=data.description,
        )

        db.add(work_order)

        # The pre-check above gives a friendly error in the common case;
        # the unique constraint is the real guard against concurrent inserts.
        _commit(
            db,
            unique_constraint="uq_work_orders_tenant_order_number",
            duplicate_detail="Work order already exists",
        )

        try:
            db.refresh(work_order)
        except Exception:
            db.rollback()
            raise

        return work_order

    @staticmethod
    def get_work_orders(
        db: Session,
        tenant_id: uuid.UUID,
    ):
        return db.scalars(
            select(WorkOrderDB)
            .where(WorkOrderDB.tenant_id == tenant_id)
            .order_by(WorkOrderDB.created_at.desc())
        ).all()

    @staticmethod
    def create_part(
        db: Session,
        tenant_id: uuid.UUID,
        data,
        created_by: uuid.UUID | None = None,
    ) -> PartDB:

        with _number_transaction(db):
            # Active numbers include other parts' aliases, not only their
            # primary numbers. Retired numbers may be reused. Locked so a
            # concurrent retirement is waited for and re-checked; this takes
            # no lock on any part row, so it cannot form a lock cycle.
            existing = _active_number(
                db, tenant_id, _normalize(db, data.article_number), lock=True,
            )

            if existing:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=ARTICLE_NUMBER_EXISTS,
                )

            part = PartDB(
                id=uuid.uuid4(),
                tenant_id=tenant_id,
                article_number=data.article_number,
                name=data.name,
                description=data.description,
                stock_quantity=data.initial_stock,
                unit_price=data.unit_price,
                location=data.location or None,
            )

            db.add(part)
            # The part row must exist before the composite foreign key of
            # its primary number row can reference it.
            db.flush()

            db.add(PartNumberDB(
                tenant_id=tenant_id,
                part_id=part.id,
                number=data.article_number,
                kind="primary",
                created_by=created_by,
                created_at=part.created_at,
            ))

            db.commit()
            db.refresh(part)

            return part

    @staticmethod
    def get_parts(
        db: Session,
        tenant_id: uuid.UUID,
    ):
        return db.scalars(
            select(PartDB)
            .where(PartDB.tenant_id == tenant_id)
            .options(selectinload(PartDB.numbers))
            .order_by(PartDB.article_number)
        ).all()

    @staticmethod
    def get_part_numbers(
        db: Session,
        tenant_id: uuid.UUID,
        part_id: uuid.UUID,
    ):
        """Full history of a part's numbers, in insertion order."""
        part = db.scalar(
            select(PartDB).where(
                PartDB.id == part_id,
                PartDB.tenant_id == tenant_id,
            )
        )

        if not part:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Part not found",
            )

        return db.scalars(
            select(PartNumberDB)
            .where(
                PartNumberDB.part_id == part.id,
                PartNumberDB.tenant_id == tenant_id,
            )
            .order_by(PartNumberDB.sequence)
        ).all()

    @staticmethod
    def add_alias(
        db: Session,
        tenant_id: uuid.UUID,
        part_id: uuid.UUID,
        user_id: uuid.UUID,
        data,
    ) -> PartNumberDB:

        with _number_transaction(db):
            part = _lock_part(db, tenant_id, part_id)

            # Any active number in the tenant blocks the alias, including
            # this part's own numbers and other parts' aliases: an active
            # alias is never moved implicitly, it must be retired first.
            # Locking another part's row here cannot form a cycle, because
            # no operation that holds a number-row lock waits for a lock on
            # another part's number (see change_primary_number).
            if _active_number(
                db, tenant_id, _normalize(db, data.number), lock=True,
            ):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=ARTICLE_NUMBER_EXISTS,
                )

            alias = PartNumberDB(
                tenant_id=tenant_id,
                part_id=part.id,
                number=data.number,
                kind="alias",
                note=data.note,
                created_by=user_id,
                created_at=_now(),
            )

            db.add(alias)
            db.commit()
            db.refresh(alias)

            return alias

    @staticmethod
    def retire_alias(
        db: Session,
        tenant_id: uuid.UUID,
        part_id: uuid.UUID,
        number_id: uuid.UUID,
        user_id: uuid.UUID,
    ) -> PartNumberDB:

        with _number_transaction(db):
            part = _lock_part(db, tenant_id, part_id)

            number = db.scalar(
                select(PartNumberDB)
                .where(
                    PartNumberDB.id == number_id,
                    PartNumberDB.part_id == part.id,
                    PartNumberDB.tenant_id == tenant_id,
                )
                .with_for_update()
            )

            if not number:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Part number not found",
                )

            if number.kind == "primary":
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        "The primary number cannot be retired. "
                        "Change the primary number instead."
                    ),
                )

            if number.retired_at is not None:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Part number is already retired",
                )

            _retire(number, user_id)

            db.commit()
            db.refresh(number)

            return number

    @staticmethod
    def change_primary_number(
        db: Session,
        tenant_id: uuid.UUID,
        part_id: uuid.UUID,
        user_id: uuid.UUID,
        data,
    ) -> PartDB:

        with _number_transaction(db):
            part = _lock_part(db, tenant_id, part_id)

            current = db.scalar(
                select(PartNumberDB)
                .where(
                    PartNumberDB.part_id == part.id,
                    PartNumberDB.tenant_id == tenant_id,
                    PartNumberDB.kind == "primary",
                    PartNumberDB.retired_at.is_(None),
                )
                .with_for_update()
            )

            if current is None:
                # Every part gets a primary row on creation and from the
                # migration backfill; a missing row is a data error.
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Part has no active primary number",
                )

            if data.number == current.number:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="The new primary number is the same as the current one",
                )

            normalized = _normalize(db, data.number)
            case_only = normalized == current.normalized_number

            if not case_only:
                # Ownership is checked WITHOUT a lock. This transaction
                # already holds locks on this part and its primary row;
                # waiting for a lock on another part's number here is what
                # allowed two parts swapping numbers to deadlock.
                existing = _active_number(db, tenant_id, normalized)

                if existing and existing.part_id != part.id:
                    # Never take over another part's active number. If it
                    # is being retired concurrently, the caller retries.
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail=ARTICLE_NUMBER_EXISTS,
                    )

                if existing:
                    # This part's own active alias is promoted. Its rows
                    # only change under this part's lock, which we hold, so
                    # locking it cannot wait on anyone else.
                    own = db.scalar(
                        select(PartNumberDB)
                        .where(
                            PartNumberDB.id == existing.id,
                            PartNumberDB.retired_at.is_(None),
                        )
                        .with_for_update()
                    )
                    if own is not None:
                        _retire(own, user_id)

                # A number inserted concurrently by another part after the
                # check above is caught by uq_part_numbers_active_number.

            _retire(current, user_id)
            # Retirements must reach the database before the inserts below,
            # because the partial unique indexes are checked per statement.
            db.flush()

            # Unique keys are taken in the same order as create_part: first
            # parts.article_number, then part_numbers. Otherwise a concurrent
            # create_part of the same number could hold one key while waiting
            # for the other (deadlock). Flushed explicitly so the order does
            # not depend on the ORM's statement ordering.
            part.article_number = data.number
            db.flush()

            created_at = _now()

            # A case-only correction is the same number, so it never
            # becomes an alias of itself.
            if data.keep_old_as_alias and not case_only:
                db.add(PartNumberDB(
                    tenant_id=tenant_id,
                    part_id=part.id,
                    number=current.number,
                    kind="alias",
                    note=data.note,
                    created_by=user_id,
                    created_at=created_at,
                ))
                # Flushed on its own so its sequence precedes the new
                # primary's.
                db.flush()

            db.add(PartNumberDB(
                tenant_id=tenant_id,
                part_id=part.id,
                number=data.number,
                kind="primary",
                note=data.note,
                created_by=user_id,
                created_at=created_at,
            ))

            db.commit()
            db.refresh(part)

            return part

    @staticmethod
    def create_withdrawal(
        db: Session,
        tenant_id: uuid.UUID,
        user_id: uuid.UUID,
        data,
    ) -> PartWithdrawalDB:

        try:
            # Lock the part row to prevent concurrent withdrawals.
            part = db.scalar(
                select(PartDB)
                .where(
                    PartDB.id == data.part_id,
                    PartDB.tenant_id == tenant_id,
                )
                .with_for_update()
            )

            if not part:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Part not found",
                )

            work_order = db.scalar(
                select(WorkOrderDB).where(
                    WorkOrderDB.id == data.work_order_id,
                    WorkOrderDB.tenant_id == tenant_id,
                )
            )

            if not work_order:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Work order not found",
                )

            if work_order.status in CLOSED_STATUSES:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=WORK_ORDER_CLOSED,
                )

            # The technician is never blocked: if the system shows less than
            # was taken, the part was on the shelf but not in the system.
            # The stock goes to zero, the difference is recorded on the
            # withdrawal and the part is flagged for count.
            shortfall = max(0, data.quantity - part.stock_quantity)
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
            _commit(db)
            db.refresh(withdrawal)

            return withdrawal

        except Exception:
            # Releases the row lock and discards any partial change.
            db.rollback()
            raise

    @staticmethod
    def get_withdrawals(
        db: Session,
        tenant_id: uuid.UUID,
    ):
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
            part = db.scalar(
                select(PartDB)
                .where(
                    PartDB.id == data.part_id,
                    PartDB.tenant_id == tenant_id,
                )
                .with_for_update()
            )

            if not part:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Part not found",
                )

            existing = _receipt_by_key(db, tenant_id, idempotency_key)
            if existing is not None:
                db.rollback()  # release the part lock; nothing was changed
                return _replayed_receipt(existing, user_id, data), False

            if part.stock_quantity > MAX_QUANTITY - data.quantity:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Stock would exceed the maximum quantity",
                )

            work_order = None
            if data.work_order_id is not None:
                work_order = db.scalar(
                    select(WorkOrderDB).where(
                        WorkOrderDB.id == data.work_order_id,
                        WorkOrderDB.tenant_id == tenant_id,
                    )
                )
                if not work_order:
                    raise HTTPException(
                        status_code=status.HTTP_404_NOT_FOUND,
                        detail="Work order not found",
                    )
                if work_order.status in CLOSED_STATUSES:
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail=WORK_ORDER_CLOSED,
                    )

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
                if _constraint_name(error) != RECEIPT_KEY_CONSTRAINT:
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail="The change conflicts with existing data",
                    )
                # A concurrent request with the same key (for another part,
                # so not serialized by the lock above) committed first. The
                # unique constraint is the guarantee; decide from its row.
                existing = _receipt_by_key(db, tenant_id, idempotency_key)
                if existing is None:
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail="The change conflicts with existing data",
                    )
                return _replayed_receipt(existing, user_id, data), False

            db.refresh(receipt)

            return receipt, True

        except Exception:
            # Releases the row lock and discards any partial change.
            db.rollback()
            raise

    @staticmethod
    def get_receipts(
        db: Session,
        tenant_id: uuid.UUID,
    ):
        return db.scalars(
            select(StockReceiptDB)
            .where(StockReceiptDB.tenant_id == tenant_id)
            .order_by(StockReceiptDB.created_at.desc())
        ).all()

    @staticmethod
    def create_reconciliation(
        db: Session,
        tenant_id: uuid.UUID,
        user_id: uuid.UUID,
        data,
    ) -> ReconciliationDB:

        try:
            # Same lock as withdrawals and approval: expected_quantity is read
            # only after any in-flight withdrawal has committed, and the lock
            # is held until this reconciliation is committed.
            part = db.scalar(
                select(PartDB)
                .where(
                    PartDB.id == data.part_id,
                    PartDB.tenant_id == tenant_id,
                )
                .with_for_update()
            )

            if not part:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Part not found",
                )

            # Creating a reconciliation only records the count. Stock is
            # changed exclusively by an approved review.
            reconciliation = ReconciliationDB(
                tenant_id=tenant_id,
                part_id=part.id,
                expected_quantity=part.stock_quantity,
                actual_quantity=data.actual_quantity,
                status="pending",
                notes=data.notes,
                created_by=user_id,
            )

            db.add(reconciliation)
            _commit(db)
            db.refresh(reconciliation)

            return reconciliation

        except Exception:
            # Releases the row lock and discards any partial change.
            db.rollback()
            raise

    @staticmethod
    def get_reconciliations(
        db: Session,
        tenant_id: uuid.UUID,
    ):
        return db.scalars(
            select(ReconciliationDB)
            .where(ReconciliationDB.tenant_id == tenant_id)
            .order_by(ReconciliationDB.created_at.desc())
        ).all()

    @staticmethod
    def get_user_identities(
        db: Session,
        tenant_id: uuid.UUID,
    ):
        """Users that appear in the tenant's workshop records, as (id, email).

        Only users referenced by withdrawals, stock receipts, part number
        history or reconciliations (registered or reviewed) are returned, so
        the endpoint does not list every user of the tenant. Users outside the
        tenant are never returned, even if referenced; the frontend shows
        them as unknown.
        """
        referenced = union(
            select(PartWithdrawalDB.user_id.label("user_id"))
            .where(PartWithdrawalDB.tenant_id == tenant_id),
            select(StockReceiptDB.user_id)
            .where(StockReceiptDB.tenant_id == tenant_id),
            select(PartNumberDB.created_by)
            .where(
                PartNumberDB.tenant_id == tenant_id,
                PartNumberDB.created_by.is_not(None),
            ),
            select(PartNumberDB.retired_by)
            .where(
                PartNumberDB.tenant_id == tenant_id,
                PartNumberDB.retired_by.is_not(None),
            ),
            select(ReconciliationDB.created_by)
            .where(
                ReconciliationDB.tenant_id == tenant_id,
                ReconciliationDB.created_by.is_not(None),
            ),
            select(ReconciliationDB.reviewed_by)
            .where(
                ReconciliationDB.tenant_id == tenant_id,
                ReconciliationDB.reviewed_by.is_not(None),
            ),
            select(PartReturnDB.user_id)
            .where(PartReturnDB.tenant_id == tenant_id),
            *(
                select(column)
                .where(WorkOrderDB.tenant_id == tenant_id, column.is_not(None))
                for column in (
                    WorkOrderDB.assigned_to,
                    WorkOrderDB.completed_by,
                    WorkOrderDB.invoiced_by,
                )
            ),
        ).subquery()

        return db.execute(
            select(UserDB.id, UserDB.email)
            .where(
                UserDB.tenant_id == tenant_id,
                UserDB.id.in_(select(referenced.c.user_id)),
            )
            .order_by(UserDB.email)
        ).all()

    @staticmethod
    def review_reconciliation(
        db: Session,
        tenant_id: uuid.UUID,
        reconciliation_id: uuid.UUID,
        reviewer_id: uuid.UUID,
        decision: str,
    ) -> ReconciliationDB:

        try:
            # Lock the reconciliation so it can only be reviewed once.
            reconciliation = db.scalar(
                select(ReconciliationDB)
                .where(
                    ReconciliationDB.id == reconciliation_id,
                    ReconciliationDB.tenant_id == tenant_id,
                )
                .with_for_update()
            )

            if not reconciliation:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Reconciliation not found",
                )

            if reconciliation.status != "pending":
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Reconciliation has already been reviewed",
                )

            if decision == "approved":
                # Same lock as withdrawals, so stock cannot change between
                # the staleness check and the update.
                part = db.scalar(
                    select(PartDB)
                    .where(
                        PartDB.id == reconciliation.part_id,
                        PartDB.tenant_id == tenant_id,
                    )
                    .with_for_update()
                )

                if not part:
                    raise HTTPException(
                        status_code=status.HTTP_404_NOT_FOUND,
                        detail="Part not found",
                    )

                if part.stock_quantity != reconciliation.expected_quantity:
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail=(
                            "Stock has changed since the count was recorded. "
                            "Create a new reconciliation."
                        ),
                    )

                # The approved reconciliation is the audit record:
                # expected_quantity -> actual_quantity, by reviewed_by
                # at reviewed_at.
                part.stock_quantity = reconciliation.actual_quantity
                part.needs_count = False

            reconciliation.status = decision
            reconciliation.reviewed_by = reviewer_id
            reconciliation.reviewed_at = datetime.now(timezone.utc)

            _commit(db)
            db.refresh(reconciliation)

            return reconciliation

        except Exception:
            db.rollback()
            raise


workshop_service = WorkshopService()
