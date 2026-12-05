"""The technician's job flow on a work order.

Customers and machine cards, assigning and timing a job, returning unused
material, completing the job for invoicing and marking it invoiced.

Every lookup is filtered on the tenant, and the composite (id, tenant_id)
foreign keys keep references inside it. The acting user always comes from
the session.
"""

import math
import uuid

from datetime import datetime, timezone
from decimal import Decimal

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.security.models import UserDB
from app.security.permissions import UserRole
from app.workshop.models import (
    CustomerDB,
    MachineDB,
    PartDB,
    PartReturnDB,
    PartWithdrawalDB,
    WorkOrderDB,
)
from app.workshop.service import CLOSED_STATUSES, WORK_ORDER_CLOSED, _commit


MACHINE_EXISTS = "Machine number already exists"
WORK_ORDER_EXISTS = "Work order already exists"
NOT_YOUR_JOB = "The work order is assigned to another technician"
FIRST_ORDER_NUMBER = 1001


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _not_found(what: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"{what} not found")


def _conflict(detail: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_409_CONFLICT, detail=detail)


def billable_hours(seconds: int) -> Decimal:
    """Hours to bill: every started quarter counts, at least one quarter."""
    quarters = max(1, math.ceil(seconds / 900))
    return Decimal(quarters) / Decimal(4)


def elapsed_seconds(work_order: WorkOrderDB, now: datetime | None = None) -> int:
    """Finished intervals plus the running one, if the clock runs."""
    seconds = work_order.worked_seconds or 0
    if work_order.timer_started_at is not None:
        now = now or _now()
        seconds += max(0, int((now - work_order.timer_started_at).total_seconds()))
    return seconds


def _stop_clock(work_order: WorkOrderDB) -> None:
    if work_order.timer_started_at is not None:
        work_order.worked_seconds = elapsed_seconds(work_order)
        work_order.timer_started_at = None


def _lock_work_order(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID) -> WorkOrderDB:
    work_order = db.scalar(
        select(WorkOrderDB)
        .where(WorkOrderDB.id == work_order_id, WorkOrderDB.tenant_id == tenant_id)
        .with_for_update()
    )
    if not work_order:
        raise _not_found("Work order")
    return work_order


def _check_assignee(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID | None) -> None:
    """The assignee must be an active technician or admin of the tenant."""
    if user_id is None:
        return
    user = db.scalar(
        select(UserDB).where(UserDB.id == user_id, UserDB.tenant_id == tenant_id)
    )
    if not user or not user.is_active or user.role not in (
        UserRole.TECHNICIAN.value,
        UserRole.CUSTOMER_ADMIN.value,
    ):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="The assignee must be an active technician in your company",
        )


def _check_may_work_on(work_order: WorkOrderDB, user_id: uuid.UUID, role: str) -> None:
    """A technician works on their own jobs and on unassigned ones."""
    if role == UserRole.CUSTOMER_ADMIN.value:
        return
    if work_order.assigned_to is not None and work_order.assigned_to != user_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=NOT_YOUR_JOB)


def _next_order_number(db: Session, tenant_id: uuid.UUID) -> str:
    numbers = db.scalars(
        select(WorkOrderDB.order_number).where(WorkOrderDB.tenant_id == tenant_id)
    ).all()
    highest = max((int(n) for n in numbers if n.isdigit()), default=FIRST_ORDER_NUMBER - 1)
    return str(highest + 1)


class JobsService:

    # ---------- customers and machines ----------

    @staticmethod
    def create_customer(db: Session, tenant_id: uuid.UUID, data) -> CustomerDB:
        customer = CustomerDB(
            tenant_id=tenant_id,
            name=data.name.strip(),
            phone=(data.phone or "").strip() or None,
            address=(data.address or "").strip() or None,
        )
        db.add(customer)
        _commit(db)
        db.refresh(customer)
        return customer

    @staticmethod
    def get_customers(db: Session, tenant_id: uuid.UUID):
        return db.scalars(
            select(CustomerDB)
            .where(CustomerDB.tenant_id == tenant_id)
            .order_by(CustomerDB.name)
        ).all()

    @staticmethod
    def create_machine(db: Session, tenant_id: uuid.UUID, data) -> MachineDB:
        customer = db.scalar(
            select(CustomerDB).where(
                CustomerDB.id == data.customer_id, CustomerDB.tenant_id == tenant_id,
            )
        )
        if not customer:
            raise _not_found("Customer")

        number = data.machine_number.strip()
        if db.scalar(
            select(MachineDB.id).where(
                MachineDB.tenant_id == tenant_id,
                func.upper(MachineDB.machine_number) == number.upper(),
            )
        ):
            raise _conflict(MACHINE_EXISTS)

        machine = MachineDB(
            tenant_id=tenant_id,
            machine_number=number,
            model=data.model.strip(),
            registration_number=(data.registration_number or "").strip() or None,
            year=data.year,
            customer_id=customer.id,
            notes=data.notes,
        )
        db.add(machine)
        _commit(db, unique_constraint="uq_machines_tenant_machine_number", duplicate_detail=MACHINE_EXISTS)
        db.refresh(machine)
        return machine

    @staticmethod
    def get_machines(db: Session, tenant_id: uuid.UUID):
        return db.scalars(
            select(MachineDB)
            .where(MachineDB.tenant_id == tenant_id)
            .order_by(MachineDB.machine_number)
        ).all()

    @staticmethod
    def get_technicians(db: Session, tenant_id: uuid.UUID):
        """Active users of the tenant who can be given a job, as (id, email)."""
        return db.execute(
            select(UserDB.id, UserDB.email)
            .where(
                UserDB.tenant_id == tenant_id,
                UserDB.is_active.is_(True),
                UserDB.role.in_([UserRole.TECHNICIAN.value, UserRole.CUSTOMER_ADMIN.value]),
            )
            .order_by(UserDB.email)
        ).all()

    # ---------- work orders ----------

    @staticmethod
    def create_work_order(db: Session, tenant_id: uuid.UUID, data) -> WorkOrderDB:
        if data.machine_id is not None and not db.scalar(
            select(MachineDB.id).where(
                MachineDB.id == data.machine_id, MachineDB.tenant_id == tenant_id,
            )
        ):
            raise _not_found("Machine")
        _check_assignee(db, tenant_id, data.assigned_to)

        order_number = (data.order_number or "").strip() or _next_order_number(db, tenant_id)
        if db.scalar(
            select(WorkOrderDB.id).where(
                WorkOrderDB.tenant_id == tenant_id,
                WorkOrderDB.order_number == order_number,
            )
        ):
            raise _conflict(WORK_ORDER_EXISTS)

        work_order = WorkOrderDB(
            tenant_id=tenant_id,
            order_number=order_number,
            description=data.description,
            machine_id=data.machine_id,
            assigned_to=data.assigned_to,
        )
        db.add(work_order)
        # The unique constraint is the real guard against concurrent inserts.
        _commit(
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
            work_order = _lock_work_order(db, tenant_id, work_order_id)
            fields = data.model_fields_set
            office_fields = {"description", "assigned_to", "billed_hours"} & fields

            if office_fields and role != UserRole.CUSTOMER_ADMIN.value:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Only the office can change " + ", ".join(sorted(office_fields)),
                )
            _check_may_work_on(work_order, user_id, role)

            if "work_text" in fields:
                if work_order.status == "invoiced":
                    raise _conflict("The work order is already invoiced")
                work_order.work_text = data.work_text
            if "description" in fields:
                work_order.description = data.description
            if "assigned_to" in fields:
                _check_assignee(db, tenant_id, data.assigned_to)
                work_order.assigned_to = data.assigned_to
            if "billed_hours" in fields:
                if work_order.status != "completed":
                    raise _conflict("Hours can be adjusted when the job is completed and not yet invoiced")
                if data.billed_hours is None:
                    raise HTTPException(status_code=422, detail="billed_hours must be a number")
                work_order.billed_hours = data.billed_hours

            _commit(db)
            db.refresh(work_order)
            return work_order
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def start(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID,
              user_id: uuid.UUID, role: str) -> WorkOrderDB:
        """Start or resume the clock. Opening a new job starts it."""
        try:
            work_order = _lock_work_order(db, tenant_id, work_order_id)
            _check_may_work_on(work_order, user_id, role)
            if work_order.status in CLOSED_STATUSES:
                raise _conflict(WORK_ORDER_CLOSED)

            if work_order.assigned_to is None:
                work_order.assigned_to = user_id
            if work_order.timer_started_at is None:
                work_order.timer_started_at = _now()
            work_order.status = "in_progress"

            _commit(db)
            db.refresh(work_order)
            return work_order
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def pause(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID,
              user_id: uuid.UUID, role: str) -> WorkOrderDB:
        try:
            work_order = _lock_work_order(db, tenant_id, work_order_id)
            _check_may_work_on(work_order, user_id, role)
            if work_order.status in CLOSED_STATUSES:
                raise _conflict(WORK_ORDER_CLOSED)

            _stop_clock(work_order)
            work_order.status = "paused"

            _commit(db)
            db.refresh(work_order)
            return work_order
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def complete(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID,
                 user_id: uuid.UUID, role: str, data) -> WorkOrderDB:
        """Stop the clock and hand the job over for invoicing."""
        try:
            work_order = _lock_work_order(db, tenant_id, work_order_id)
            _check_may_work_on(work_order, user_id, role)
            if work_order.status in CLOSED_STATUSES:
                raise _conflict("The work order is already completed")

            _stop_clock(work_order)
            if data.work_text is not None:
                work_order.work_text = data.work_text
            work_order.billed_hours = billable_hours(work_order.worked_seconds)
            work_order.status = "completed"
            work_order.completed_at = _now()
            work_order.completed_by = user_id

            _commit(db)
            db.refresh(work_order)
            return work_order
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def reopen(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID) -> WorkOrderDB:
        try:
            work_order = _lock_work_order(db, tenant_id, work_order_id)
            if work_order.status != "completed":
                raise _conflict("Only a completed, not yet invoiced work order can be reopened")
            work_order.status = "paused"
            work_order.billed_hours = None
            work_order.completed_at = None
            work_order.completed_by = None
            _commit(db)
            db.refresh(work_order)
            return work_order
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def mark_invoiced(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID,
                      user_id: uuid.UUID) -> WorkOrderDB:
        try:
            work_order = _lock_work_order(db, tenant_id, work_order_id)
            if work_order.status != "completed":
                raise _conflict("Only a completed work order can be invoiced")
            work_order.status = "invoiced"
            work_order.invoiced_at = _now()
            work_order.invoiced_by = user_id
            _commit(db)
            db.refresh(work_order)
            return work_order
        except Exception:
            db.rollback()
            raise

    # ---------- material ----------

    @staticmethod
    def net_quantities(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID) -> dict[uuid.UUID, int]:
        """Part id -> withdrawn minus returned on the work order."""
        net: dict[uuid.UUID, int] = {}
        for part_id, quantity in db.execute(
            select(PartWithdrawalDB.part_id, func.sum(PartWithdrawalDB.quantity))
            .where(
                PartWithdrawalDB.tenant_id == tenant_id,
                PartWithdrawalDB.work_order_id == work_order_id,
            )
            .group_by(PartWithdrawalDB.part_id)
        ):
            net[part_id] = net.get(part_id, 0) + int(quantity)
        for part_id, quantity in db.execute(
            select(PartReturnDB.part_id, func.sum(PartReturnDB.quantity))
            .where(
                PartReturnDB.tenant_id == tenant_id,
                PartReturnDB.work_order_id == work_order_id,
            )
            .group_by(PartReturnDB.part_id)
        ):
            net[part_id] = net.get(part_id, 0) - int(quantity)
        return net

    @staticmethod
    def create_return(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID, data) -> PartReturnDB:
        """Put unused material from a work order back in stock."""
        try:
            # Locking the work order serializes returns on it, so two
            # concurrent returns cannot together exceed what was taken.
            work_order = _lock_work_order(db, tenant_id, data.work_order_id)
            if work_order.status in CLOSED_STATUSES:
                raise _conflict(WORK_ORDER_CLOSED)

            part = db.scalar(
                select(PartDB)
                .where(PartDB.id == data.part_id, PartDB.tenant_id == tenant_id)
                .with_for_update()
            )
            if not part:
                raise _not_found("Part")

            on_order = JobsService.net_quantities(db, tenant_id, work_order.id).get(part.id, 0)
            if data.quantity > on_order:
                raise _conflict(f"Only {on_order} of this part is on the work order")

            part.stock_quantity += data.quantity
            returned = PartReturnDB(
                tenant_id=tenant_id,
                part_id=part.id,
                work_order_id=work_order.id,
                user_id=user_id,
                quantity=data.quantity,
            )
            db.add(returned)
            _commit(db)
            db.refresh(returned)
            return returned
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def update_part(db: Session, tenant_id: uuid.UUID, part_id: uuid.UUID, data) -> PartDB:
        try:
            part = db.scalar(
                select(PartDB)
                .where(PartDB.id == part_id, PartDB.tenant_id == tenant_id)
                .with_for_update()
            )
            if not part:
                raise _not_found("Part")
            fields = data.model_fields_set
            if "name" in fields and data.name is not None:
                part.name = data.name
            if "description" in fields:
                part.description = data.description
            if "unit_price" in fields and data.unit_price is not None:
                part.unit_price = data.unit_price
            if "location" in fields:
                part.location = data.location or None
            _commit(db)
            db.refresh(part)
            return part
        except Exception:
            db.rollback()
            raise

    # ---------- the work order as the technician sees it ----------

    @staticmethod
    def detail(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID) -> dict:
        work_order = db.scalar(
            select(WorkOrderDB).where(
                WorkOrderDB.id == work_order_id, WorkOrderDB.tenant_id == tenant_id,
            )
        )
        if not work_order:
            raise _not_found("Work order")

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

        net = JobsService.net_quantities(db, tenant_id, work_order.id)
        parts = {
            p.id: p
            for p in db.scalars(
                select(PartDB).where(PartDB.tenant_id == tenant_id, PartDB.id.in_(list(net)))
            )
        } if net else {}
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
                "quantity": quantity,
                "unit_price": price,
                "amount": price * quantity,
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


jobs_service = JobsService()
