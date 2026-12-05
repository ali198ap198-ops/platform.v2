"""Stock counts (reconciliations) of one part at one location, and their
review. For a part with batch or serial numbers a count is of one lot at
the location.

Registering a count never changes stock. Only an approved review does,
through a count_adjustment row in the ledger, and only if the stock
counted (of the location, or of the lot there) has not changed since the
count was registered.
"""

import uuid

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.audit.service import AuditAction, record
from app.workshop import ledger, lots
from app.workshop.common import (
    check_quantity,
    commit,
    conflict,
    lock_part,
    not_found,
    now,
    quantity_text,
)
from app.workshop.locations_service import location_for_part
from app.workshop.models import ReconciliationDB
from app.workshop.open_counts import being_counted_in, open_count_of_balance


STOCK_CHANGED_SINCE_COUNT = (
    "Stock has changed since the count was recorded. "
    "Create a new reconciliation."
)
SELF_REVIEW = "You registered this count. Someone else must approve it."


class ReconciliationService:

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
            part = lock_part(db, tenant_id, data.part_id)
            check_quantity(part, data.actual_quantity)
            location = location_for_part(db, tenant_id, part, data.location_id)
            # A balance in an open stock count is counted there: approving
            # this first would make that count's difference stale.
            in_count = open_count_of_balance(db, tenant_id, part.id, location.id)
            if in_count is not None:
                raise conflict(being_counted_in(in_count.name))

            lot = None
            if lots.is_tracked(part):
                if data.lot_number is None:
                    raise lots.unprocessable(lots.LOT_REQUIRED_FOR_COUNT)
                if part.tracking == "serial" and data.actual_quantity > 1:
                    raise lots.unprocessable(lots.SERIAL_IS_ONE_UNIT)
                # A batch found on the shelf that the system did not know
                # of: its date is on the goods, as at a receipt.
                lot = lots.get_or_create_lot(
                    db, tenant_id, part, data.lot_number, data.best_before, user_id,
                    require_best_before=part.tracks_best_before,
                )
                expected = lots.lot_balance(db, tenant_id, part.id, location.id, lot.id)
            elif data.lot_number is not None or data.best_before is not None:
                raise lots.unprocessable(lots.NOT_TRACKED)
            else:
                expected = ledger.balance(db, tenant_id, part.id, location.id)

            reconciliation = ReconciliationDB(
                tenant_id=tenant_id,
                part_id=part.id,
                location_id=location.id,
                lot_id=lot.id if lot else None,
                expected_quantity=expected,
                actual_quantity=data.actual_quantity,
                status="pending",
                notes=data.notes,
                created_by=user_id,
            )

            db.add(reconciliation)
            commit(db)
            db.refresh(reconciliation)

            return reconciliation

        except Exception:
            # Releases the row lock and discards any partial change.
            db.rollback()
            raise

    @staticmethod
    def get_reconciliations(db: Session, tenant_id: uuid.UUID):
        return db.scalars(
            select(ReconciliationDB)
            .where(ReconciliationDB.tenant_id == tenant_id)
            .order_by(ReconciliationDB.created_at.desc())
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
                raise not_found("Reconciliation")

            if reconciliation.status != "pending":
                raise conflict("Reconciliation has already been reviewed")

            if decision == "approved" and reconciliation.created_by == reviewer_id:
                raise conflict(SELF_REVIEW)

            if decision == "approved":
                # Same lock as withdrawals, so stock cannot change between
                # the staleness check and the update.
                part = lock_part(db, tenant_id, reconciliation.part_id)
                if (reconciliation.lot_id is not None) != lots.is_tracked(part):
                    # The part got or lost batch or serial numbers since.
                    raise conflict(STOCK_CHANGED_SINCE_COUNT)
                if reconciliation.lot_id is not None:
                    current = lots.lot_balance(
                        db, tenant_id, part.id, reconciliation.location_id, reconciliation.lot_id,
                    )
                else:
                    current = ledger.balance(db, tenant_id, part.id, reconciliation.location_id)

                if current != reconciliation.expected_quantity:
                    raise conflict(STOCK_CHANGED_SINCE_COUNT)

                difference = reconciliation.actual_quantity - reconciliation.expected_quantity
                if difference:
                    ledger.post(
                        db, tenant_id=tenant_id, part_id=part.id,
                        location_id=reconciliation.location_id,
                        kind="count_adjustment", quantity=difference,
                        user_id=reviewer_id, reconciliation_id=reconciliation.id,
                        lot_id=reconciliation.lot_id,
                    )
                ledger.clear_count_flag(db, tenant_id, part.id, reconciliation.location_id)

            reconciliation.status = decision
            reconciliation.reviewed_by = reviewer_id
            reconciliation.reviewed_at = now()
            record(
                db,
                AuditAction.RECONCILIATION_APPROVED if decision == "approved"
                else AuditAction.RECONCILIATION_REJECTED,
                tenant_id=tenant_id, actor_id=reviewer_id,
                entity_type="reconciliation", entity_id=reconciliation.id,
                details={
                    "part_id": str(reconciliation.part_id),
                    "location_id": str(reconciliation.location_id),
                    "lot": reconciliation.lot_number,
                    "expected": quantity_text(reconciliation.expected_quantity),
                    "counted": quantity_text(reconciliation.actual_quantity),
                    "difference": quantity_text(
                        reconciliation.actual_quantity - reconciliation.expected_quantity
                    ),
                    "counted_by": str(reconciliation.created_by) if reconciliation.created_by else None,
                },
            )

            commit(db)
            db.refresh(reconciliation)

            return reconciliation

        except Exception:
            db.rollback()
            raise


reconciliation_service = ReconciliationService()
