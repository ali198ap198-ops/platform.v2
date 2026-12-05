"""Stock counts (reconciliations) and their review.

Registering a count never changes stock. Only an approved review does,
and only if the stock has not changed since the count was registered.
"""

import uuid

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.audit.service import AuditAction, record
from app.workshop.common import (
    check_quantity,
    commit,
    conflict,
    lock_part,
    not_found,
    now,
    quantity_text,
)
from app.workshop.models import ReconciliationDB


STOCK_CHANGED_SINCE_COUNT = (
    "Stock has changed since the count was recorded. "
    "Create a new reconciliation."
)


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

            if decision == "approved":
                # Same lock as withdrawals, so stock cannot change between
                # the staleness check and the update.
                part = lock_part(db, tenant_id, reconciliation.part_id)

                if part.stock_quantity != reconciliation.expected_quantity:
                    raise conflict(STOCK_CHANGED_SINCE_COUNT)

                # The approved reconciliation is the audit record:
                # expected_quantity -> actual_quantity, by reviewed_by
                # at reviewed_at.
                part.stock_quantity = reconciliation.actual_quantity
                part.needs_count = False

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
