"""Parts and their numbers: primary number, aliases and the full history.

Lock order for part number changes (see the lock analysis in the tests):
  1. the part's own row (lock_part), never another part's row;
  2. row locks on the part's own number rows;
  3. a row lock on another part's number only in the pre-checks of
     create_part and add_alias, which then either abort at once (409) or,
     if the row was retired meanwhile, hold no lock on it;
  4. unique keys: parts.article_number before part_numbers.
No transaction waits for a lock while holding one that another number
change can wait for in the opposite order, so no cycle can form. Any
deadlock that still occurs becomes 409 via _number_transaction.
"""

import uuid

from contextlib import contextmanager
from decimal import Decimal

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session, selectinload

from app.audit.service import AuditAction, record
from app.workshop.common import (
    CONCURRENCY_SQLSTATES,
    CONCURRENT_CHANGE,
    CONFLICTS_WITH_EXISTING,
    commit,
    conflict,
    constraint_name,
    lock_part,
    not_found,
    now,
    sqlstate,
)
from app.workshop.models import PartDB, PartNumberDB


ARTICLE_NUMBER_EXISTS = "Article number already exists"

# Unique constraints that mean "this number is already active in the tenant".
# The pre-checks give the same message in the common case; these are the
# real guards against concurrent changes.
_NUMBER_CONSTRAINTS = {
    "uq_parts_tenant_article_number": ARTICLE_NUMBER_EXISTS,
    "uq_part_numbers_active_number": ARTICLE_NUMBER_EXISTS,
    "uq_part_numbers_active_primary":
        "The part's primary number was changed concurrently",
}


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
        raise conflict(
            _NUMBER_CONSTRAINTS.get(constraint_name(error), CONFLICTS_WITH_EXISTING)
        ) from error

    except OperationalError as error:
        db.rollback()
        if sqlstate(error) in CONCURRENCY_SQLSTATES:
            raise conflict(CONCURRENT_CHANGE) from error
        raise

    except Exception:
        db.rollback()
        raise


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


def _retire(number: PartNumberDB, user_id: uuid.UUID | None) -> None:
    # The only permitted change to an existing history row.
    number.retired_at = now()
    number.retired_by = user_id



def _money(value) -> str:
    return f"{Decimal(value):.2f}"

class PartsService:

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
                raise conflict(ARTICLE_NUMBER_EXISTS)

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
    def get_parts(db: Session, tenant_id: uuid.UUID):
        return db.scalars(
            select(PartDB)
            .where(PartDB.tenant_id == tenant_id)
            .options(selectinload(PartDB.numbers))
            .order_by(PartDB.article_number)
        ).all()

    @staticmethod
    def update_part(db: Session, tenant_id: uuid.UUID, part_id: uuid.UUID, data,
                    user_id: uuid.UUID) -> PartDB:
        """Name, description, price and shelf location. Numbers and stock
        have their own operations with their own history; a price change is
        recorded in the audit log."""
        try:
            part = lock_part(db, tenant_id, part_id)
            fields = data.model_fields_set
            if "name" in fields and data.name is not None:
                part.name = data.name
            if "description" in fields:
                part.description = data.description
            if (
                "unit_price" in fields
                and data.unit_price is not None
                and data.unit_price != part.unit_price
            ):
                record(db, AuditAction.PART_PRICE_CHANGED, tenant_id=tenant_id,
                       actor_id=user_id, entity_type="part", entity_id=part.id,
                       details={"article_number": part.article_number,
                                "from": _money(part.unit_price), "to": _money(data.unit_price)})
                part.unit_price = data.unit_price
            if "location" in fields:
                part.location = data.location or None
            commit(db)
            db.refresh(part)
            return part
        except Exception:
            db.rollback()
            raise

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
            raise not_found("Part")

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
            part = lock_part(db, tenant_id, part_id)

            # Any active number in the tenant blocks the alias, including
            # this part's own numbers and other parts' aliases: an active
            # alias is never moved implicitly, it must be retired first.
            # Locking another part's row here cannot form a cycle, because
            # no operation that holds a number-row lock waits for a lock on
            # another part's number (see change_primary_number).
            if _active_number(
                db, tenant_id, _normalize(db, data.number), lock=True,
            ):
                raise conflict(ARTICLE_NUMBER_EXISTS)

            alias = PartNumberDB(
                tenant_id=tenant_id,
                part_id=part.id,
                number=data.number,
                kind="alias",
                note=data.note,
                created_by=user_id,
                created_at=now(),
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
            part = lock_part(db, tenant_id, part_id)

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
                raise not_found("Part number")

            if number.kind == "primary":
                raise conflict(
                    "The primary number cannot be retired. "
                    "Change the primary number instead."
                )

            if number.retired_at is not None:
                raise conflict("Part number is already retired")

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
            part = lock_part(db, tenant_id, part_id)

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
                raise conflict("Part has no active primary number")

            if data.number == current.number:
                raise conflict("The new primary number is the same as the current one")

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
                    raise conflict(ARTICLE_NUMBER_EXISTS)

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

            created_at = now()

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


parts_service = PartsService()
