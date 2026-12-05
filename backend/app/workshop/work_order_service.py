"""Work orders: creating and assigning them, the technician's clock,
completing for invoicing, and the work order as the technician sees it.

Every lookup is filtered on the tenant, and the composite (id, tenant_id)
foreign keys keep references inside it. The acting user always comes from
the session.
"""

import math
import uuid

from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.audit.service import AuditAction, record
from app.core.config import settings
from app.security.models import UserDB
from app.security.permissions import ASSIGNABLE_ROLES, Permission, has_permission
from app.workshop.common import (
    CLOSED_STATUSES,
    WORK_ORDER_CLOSED,
    commit,
    conflict,
    get_work_order,
    not_found,
    now,
)
from app.workshop.models import CustomerDB, MachineDB, PartDB, StockLotDB, WorkOrderDB
from app.workshop.stock_service import net_lot_quantities, net_quantities


WORK_ORDER_EXISTS = "Work order already exists"
NOT_YOUR_JOB = "The work order is assigned to another technician"
FIRST_ORDER_NUMBER = 1001
SECONDS_PER_QUARTER = 900

# Fields on a work order that only the office may change.
OFFICE_FIELDS = {"description", "assigned_to", "billed_hours"}

_ASSIGNABLE = {role.value for role in ASSIGNABLE_ROLES}


def billable_hours(seconds: int) -> Decimal:
    """Hours to bill: every started quarter counts, at least one quarter."""
    quarters = max(1, math.ceil(seconds / SECONDS_PER_QUARTER))
    return Decimal(quarters) / Decimal(4)


def elapsed_seconds(work_order: WorkOrderDB, at: datetime | None = None) -> int:
    """Finished intervals plus the running one, if the clock runs."""
    seconds = work_order.worked_seconds or 0
    if work_order.timer_started_at is not None:
        at = at or now()
        seconds += max(0, int((at - work_order.timer_started_at).total_seconds()))
    return seconds


def _stop_clock(work_order: WorkOrderDB) -> None:
    if work_order.timer_started_at is not None:
        work_order.worked_seconds = elapsed_seconds(work_order)
        work_order.timer_started_at = None


def _check_assignee(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID | None) -> None:
    """The assignee must be an active technician or admin of the tenant."""
    if user_id is None:
        return
    user = db.scalar(
        select(UserDB).where(UserDB.id == user_id, UserDB.tenant_id == tenant_id)
    )
    if not user or not user.is_active or user.role not in _ASSIGNABLE:
        raise HTTPException(
            status_code=422,
            detail="The assignee must be an active technician in your company",
        )


def _is_office(role: str) -> bool:
    """Plans and assigns work orders, so may act on anyone's job."""
    return has_permission(role, Permission.MANAGE_WORK_ORDERS)


def _check_may_work_on(work_order: WorkOrderDB, user_id: uuid.UUID, role: str) -> None:
    """A technician works on their own jobs and on unassigned ones."""
    if _is_office(role):
        return
    if work_order.assigned_to is not None and work_order.assigned_to != user_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=NOT_YOUR_JOB)


def _next_order_number(db: Session, tenant_id: uuid.UUID) -> str:
    numbers = db.scalars(
        select(WorkOrderDB.order_number).where(WorkOrderDB.tenant_id == tenant_id)
    ).all()
    highest = max((int(n) for n in numbers if n.isdigit()), default=FIRST_ORDER_NUMBER - 1)
    return str(highest + 1)


def _hours(value: Decimal | None) -> str | None:
    return None if value is None else f"{Decimal(value):.2f}"


def _audit(db: Session, work_order: WorkOrderDB, action: AuditAction,
           user_id: uuid.UUID, details: dict) -> None:
    record(db, action, tenant_id=work_order.tenant_id, actor_id=user_id,
           entity_type="work_order", entity_id=work_order.id,
           details={"order_number": work_order.order_number, **details})


def _save(db: Session, work_order: WorkOrderDB) -> WorkOrderDB:
    commit(db)
    db.refresh(work_order)
    return work_order


class WorkOrderService:

    @staticmethod
    def get_work_orders(db: Session, tenant_id: uuid.UUID):
        return db.scalars(
            select(WorkOrderDB)
            .where(WorkOrderDB.tenant_id == tenant_id)
            .order_by(WorkOrderDB.created_at.desc())
        ).all()

    @staticmethod
    def create_work_order(db: Session, tenant_id: uuid.UUID, data) -> WorkOrderDB:
        if data.machine_id is not None and not db.scalar(
            select(MachineDB.id).where(
                MachineDB.id == data.machine_id, MachineDB.tenant_id == tenant_id,
            )
        ):
            raise not_found("Machine")
        _check_assignee(db, tenant_id, data.assigned_to)

        order_number = (data.order_number or "").strip() or _next_order_number(db, tenant_id)
        if db.scalar(
            select(WorkOrderDB.id).where(
                WorkOrderDB.tenant_id == tenant_id,
                WorkOrderDB.order_number == order_number,
            )
        ):
            raise conflict(WORK_ORDER_EXISTS)

        work_order = WorkOrderDB(
            tenant_id=tenant_id,
            order_number=order_number,
            description=data.description,
            machine_id=data.machine_id,
            assigned_to=data.assigned_to,
        )
        db.add(work_order)
        # The pre-check above gives a friendly error in the common case;
        # the unique constraint is the real guard against concurrent inserts.
        commit(
            db,
            unique_constraint="uq_work_orders_tenant_order_number",
            duplicate_detail=WORK_ORDER_EXISTS,
        )
        db.refresh(work_order)
        return work_order

    @staticmethod
    def update_work_order(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID,
                          user_id: uuid.UUID, role: str, data) -> WorkOrderDB:
        try:
            work_order = get_work_order(db, tenant_id, work_order_id, lock=True)
            fields = data.model_fields_set
            office_fields = OFFICE_FIELDS & fields

            if not (_is_office(role) or has_permission(role, Permission.WORK_ON_JOBS)):
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="You cannot change work orders",
                )
            if office_fields and not _is_office(role):
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Only the office can change " + ", ".join(sorted(office_fields)),
                )
            _check_may_work_on(work_order, user_id, role)

            if "work_text" in fields:
                if work_order.status == "invoiced":
                    raise conflict("The work order is already invoiced")
                work_order.work_text = data.work_text
            if "description" in fields:
                work_order.description = data.description
            if "assigned_to" in fields:
                _check_assignee(db, tenant_id, data.assigned_to)
                work_order.assigned_to = data.assigned_to
            if "billed_hours" in fields:
                if work_order.status != "completed":
                    raise conflict("Hours can be adjusted when the job is completed and not yet invoiced")
                if data.billed_hours is None:
                    raise HTTPException(status_code=422, detail="billed_hours must be a number")
                if data.billed_hours != work_order.billed_hours:
                    _audit(db, work_order, AuditAction.WORK_ORDER_HOURS_ADJUSTED, user_id,
                           {"from": _hours(work_order.billed_hours), "to": _hours(data.billed_hours)})
                work_order.billed_hours = data.billed_hours

            return _save(db, work_order)
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def start(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID,
              user_id: uuid.UUID, role: str) -> WorkOrderDB:
        """Start or resume the clock. An unassigned job becomes the caller's."""
        try:
            work_order = get_work_order(db, tenant_id, work_order_id, lock=True)
            _check_may_work_on(work_order, user_id, role)
            if work_order.status in CLOSED_STATUSES:
                raise conflict(WORK_ORDER_CLOSED)

            if work_order.assigned_to is None:
                work_order.assigned_to = user_id
            if work_order.timer_started_at is None:
                work_order.timer_started_at = now()
            work_order.status = "in_progress"

            return _save(db, work_order)
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def pause(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID,
              user_id: uuid.UUID, role: str) -> WorkOrderDB:
        try:
            work_order = get_work_order(db, tenant_id, work_order_id, lock=True)
            _check_may_work_on(work_order, user_id, role)
            if work_order.status in CLOSED_STATUSES:
                raise conflict(WORK_ORDER_CLOSED)

            _stop_clock(work_order)
            work_order.status = "paused"

            return _save(db, work_order)
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def complete(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID,
                 user_id: uuid.UUID, role: str, data) -> WorkOrderDB:
        """Stop the clock and hand the job over for invoicing."""
        try:
            work_order = get_work_order(db, tenant_id, work_order_id, lock=True)
            _check_may_work_on(work_order, user_id, role)
            if work_order.status in CLOSED_STATUSES:
                raise conflict("The work order is already completed")

            _stop_clock(work_order)
            if data.work_text is not None:
                work_order.work_text = data.work_text
            work_order.billed_hours = billable_hours(work_order.worked_seconds)
            work_order.status = "completed"
            work_order.completed_at = now()
            work_order.completed_by = user_id

            return _save(db, work_order)
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def reopen(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID,
               user_id: uuid.UUID) -> WorkOrderDB:
        try:
            work_order = get_work_order(db, tenant_id, work_order_id, lock=True)
            if work_order.status != "completed":
                raise conflict("Only a completed, not yet invoiced work order can be reopened")
            _audit(db, work_order, AuditAction.WORK_ORDER_REOPENED, user_id,
                   {"billed_hours": _hours(work_order.billed_hours)})
            work_order.status = "paused"
            work_order.billed_hours = None
            work_order.completed_at = None
            work_order.completed_by = None
            return _save(db, work_order)
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def mark_invoiced(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID,
                      user_id: uuid.UUID) -> WorkOrderDB:
        try:
            work_order = get_work_order(db, tenant_id, work_order_id, lock=True)
            if work_order.status != "completed":
                raise conflict("Only a completed work order can be invoiced")
            work_order.status = "invoiced"
            work_order.invoiced_at = now()
            work_order.invoiced_by = user_id
            _audit(db, work_order, AuditAction.WORK_ORDER_INVOICED, user_id,
                   {"billed_hours": _hours(work_order.billed_hours)})
            return _save(db, work_order)
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def detail(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID) -> dict:
        """Customer, machine card with history, material and invoice basis."""
        work_order = get_work_order(db, tenant_id, work_order_id)

        machine = customer = None
        history = []
        if work_order.machine_id is not None:
            machine = db.scalar(
                select(MachineDB).where(
                    MachineDB.id == work_order.machine_id, MachineDB.tenant_id == tenant_id,
                )
            )
        if machine is not None:
            customer = db.scalar(
                select(CustomerDB).where(
                    CustomerDB.id == machine.customer_id, CustomerDB.tenant_id == tenant_id,
                )
            )
            earlier = db.scalars(
                select(WorkOrderDB)
                .where(
                    WorkOrderDB.tenant_id == tenant_id,
                    WorkOrderDB.machine_id == machine.id,
                    WorkOrderDB.id != work_order.id,
                    WorkOrderDB.status.in_(CLOSED_STATUSES),
                )
                .order_by(WorkOrderDB.completed_at.desc().nulls_last())
            ).all()
            history = [
                {
                    "work_order_id": w.id,
                    "order_number": w.order_number,
                    "completed_at": w.completed_at,
                    "text": w.work_text or w.description,
                }
                for w in earlier
            ]

        net = net_quantities(db, tenant_id, work_order.id)
        parts = {
            p.id: p
            for p in db.scalars(
                select(PartDB).where(PartDB.tenant_id == tenant_id, PartDB.id.in_(list(net)))
            )
        } if net else {}
        lot_net = {key: quantity for key, quantity in net_lot_quantities(db, tenant_id, work_order.id).items()
                   if quantity > 0}
        lots_by_id = {
            lot.id: lot
            for lot in db.scalars(
                select(StockLotDB).where(
                    StockLotDB.tenant_id == tenant_id,
                    StockLotDB.id.in_([lot_id for _, lot_id in lot_net]),
                )
            )
        } if lot_net else {}
        lines = []
        for part_id, quantity in net.items():
            part = parts.get(part_id)
            if part is None or quantity <= 0:
                continue
            price = Decimal(part.unit_price or 0)
            lines.append({
                "part_id": part.id,
                "article_number": part.article_number,
                "name": part.name,
                "location": part.location,
                "unit": part.unit,
                "quantity": quantity,
                "unit_price": price,
                # Litres and metres have three decimals; amounts are
                # rounded to whole öre, halves up, as on an invoice.
                "amount": (price * quantity).quantize(Decimal("0.01"), ROUND_HALF_UP),
                "lots": sorted(
                    (
                        {
                            "lot_id": lot_id,
                            "number": lots_by_id[lot_id].number,
                            "best_before": lots_by_id[lot_id].best_before,
                            "quantity": lot_quantity,
                        }
                        for (line_part, lot_id), lot_quantity in lot_net.items()
                        if line_part == part.id
                    ),
                    key=lambda lot: lot["number"],
                ),
            })
        lines.sort(key=lambda line: line["name"].lower())

        rate = Decimal(str(settings.WORKSHOP_HOURLY_RATE))
        hours = (
            Decimal(work_order.billed_hours)
            if work_order.billed_hours is not None
            else billable_hours(elapsed_seconds(work_order))
        )
        parts_amount = sum((line["amount"] for line in lines), Decimal("0"))
        labor_amount = hours * rate

        return {
            "work_order": work_order,
            "customer": customer,
            "machine": machine,
            "machine_history": history,
            "lines": lines,
            "hourly_rate": rate,
            "hours": hours,
            "labor_amount": labor_amount,
            "parts_amount": parts_amount,
            "total_amount": labor_amount + parts_amount,
        }


work_order_service = WorkOrderService()
