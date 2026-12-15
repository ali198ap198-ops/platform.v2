"""Work orders: creating and assigning them, the technician's clock,
completing for invoicing, and the work order as the technician sees it.

Every lookup is filtered on the tenant, and the composite (id, tenant_id)
foreign keys keep references inside it. The acting user always comes from
the session.
"""

import math
import uuid

from datetime import datetime, timedelta
from decimal import Decimal

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.audit.service import AuditAction, record
from app.security.models import UserDB
from app.security.permissions import ASSIGNABLE_ROLES, Permission, has_permission
from app.workshop.common import (
    INTERNAL_ORDER_NOT_COMPLETED,
    INTERNAL_ORDER_NUMBERS,
    CLOSED_STATUSES,
    WORK_ORDER_CLOSED,
    check_may_work_on,
    commit,
    conflict,
    get_work_order,
    is_office,
    not_found,
    now,
)
from app.workshop import billing
from app.workshop.models import (
    CustomerDB,
    MachineDB,
    PartDB,
    StockLotDB,
    WorkOrderDB,
    WorkOrderPartPriceDB,
    WorkOrderTextVersionDB,
    WorkSessionDB,
)
from app.workshop.field_service import charges_of, machine_history, photos_of
from app.workshop.stock_service import net_lot_quantities, net_quantities


WORK_ORDER_EXISTS = "Work order already exists"
FIRST_ORDER_NUMBER = 1001
SECONDS_PER_QUARTER = 900

# Fields on a work order that only the office may change.
OFFICE_FIELDS = {
    "description", "assigned_to", "billed_hours", "priority", "planned_date", "hourly_rate", "machine_id",
    "customer_reference",
}


def _reference(value: str | None) -> str | None:
    """The customer's reference as written, or None when blank."""
    return (value or "").strip() or None
CLOCK_RUNS_FOR_SOMEONE_ELSE = "The clock on this work order runs for someone else. Pause it first."
MACHINE_ARCHIVED = "The machine is archived"
CUSTOMER_ARCHIVED = "The machine's customer is archived"
WORK_ORDER_INVOICED = "The work order is already invoiced"
UNPRICED_ROWS = "Every row needs a price before the work order is invoiced"
PART_NOT_ON_ORDER = "The part is not on the work order"
# A press of Påbörja, Pausa or Klar saved on a phone while offline may be
# sent this long afterwards.
MAX_ACTION_AGE = timedelta(days=30)
ACTION_TOO_OLD = "The time is more than 30 days old"

_ASSIGNABLE = {role.value for role in ASSIGNABLE_ROLES}


def billable_hours(seconds: int) -> Decimal:
    """Hours to bill: every started quarter counts, at least one quarter."""
    quarters = max(1, math.ceil(seconds / SECONDS_PER_QUARTER))
    return Decimal(quarters) / Decimal(4)


def elapsed_seconds(work_order: WorkOrderDB, at: datetime | None = None) -> int:
    """Finished sessions plus the running one, if the clock runs."""
    seconds = work_order.worked_seconds
    started = work_order.timer_started_at
    if started is not None:
        seconds += max(0, int(((at or now()) - started).total_seconds()))
    return seconds


def action_time(at: datetime | None) -> datetime:
    """When a button was pressed: `at` from a phone that was offline, else
    now. A phone clock ahead of the server's counts as now."""
    current = now()
    if at is None or at > current:
        return current
    if at < current - MAX_ACTION_AGE:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=ACTION_TOO_OLD)
    return at


def _end_session(session: WorkSessionDB, at: datetime) -> None:
    # Never before it started, so a late press cannot give negative time.
    session.ended_at = max(at, session.started_at)
    session.seconds = int((session.ended_at - session.started_at).total_seconds())


def _last_end(db: Session, tenant_id: uuid.UUID, **where) -> datetime | None:
    query = select(func.max(WorkSessionDB.ended_at)).where(WorkSessionDB.tenant_id == tenant_id)
    for column, value in where.items():
        query = query.where(getattr(WorkSessionDB, column) == value)
    return db.scalar(query)


def _write_text(db: Session, work_order: WorkOrderDB, text: str | None, based_on: str | None,
                written_at: datetime, user_id: uuid.UUID) -> None:
    """Set the work text, unless a later concurrent text is already saved.

    Writing on from the job's current text is the normal case. When the
    writer started from another text, and the job's text has changed since
    (another person, or a phone that was offline), the two are concurrent:
    the one written last wins, and the other is kept as a text version, so
    no text is lost.
    """
    current = work_order.work_text
    if text == current:
        return
    if current and (based_on or "") != current:
        current_at = work_order.work_text_edited_at
        if current_at is not None and current_at > written_at:
            if text:
                db.add(WorkOrderTextVersionDB(
                    tenant_id=work_order.tenant_id, work_order_id=work_order.id, text=text,
                    reason="older_edit", written_by=user_id, written_at=written_at,
                ))
            return
        db.add(WorkOrderTextVersionDB(
            tenant_id=work_order.tenant_id, work_order_id=work_order.id, text=current,
            reason="replaced", written_by=work_order.work_text_edited_by, written_at=current_at,
        ))
    # The text the customer reads: the office's change after completion is
    # part of the invoicing and logged.
    if work_order.status == "completed":
        _audit(db, work_order, AuditAction.WORK_ORDER_TEXT_ADJUSTED, user_id, {"from": current, "to": text})
    work_order.work_text = text
    work_order.work_text_edited_at = written_at
    work_order.work_text_edited_by = user_id


def _text_versions(db: Session, work_order: WorkOrderDB) -> list[WorkOrderTextVersionDB]:
    return list(db.scalars(
        select(WorkOrderTextVersionDB)
        .where(
            WorkOrderTextVersionDB.tenant_id == work_order.tenant_id,
            WorkOrderTextVersionDB.work_order_id == work_order.id,
        )
        .order_by(WorkOrderTextVersionDB.saved_at.desc(), WorkOrderTextVersionDB.id)
    ))


def _stop_clock(db: Session, work_order: WorkOrderDB, at: datetime) -> None:
    """End the work order's running session at `at`, whoever runs it."""
    running = db.scalar(
        select(WorkSessionDB).where(
            WorkSessionDB.tenant_id == work_order.tenant_id,
            WorkSessionDB.work_order_id == work_order.id,
            WorkSessionDB.started_at.is_not(None),
            WorkSessionDB.ended_at.is_(None),
        ).with_for_update()
    )
    if running is not None:
        _end_session(running, at)
        db.flush()


def _check_machine(db: Session, tenant_id: uuid.UUID, machine_id: uuid.UUID | None) -> None:
    """A new job is for a machine of the tenant that is not archived, nor
    its customer."""
    if machine_id is None:
        return
    machine = db.scalar(
        select(MachineDB).where(MachineDB.id == machine_id, MachineDB.tenant_id == tenant_id)
    )
    if machine is None:
        raise not_found("Machine")
    if machine.archived_at is not None:
        raise conflict(MACHINE_ARCHIVED)
    if db.scalar(
        select(CustomerDB.archived_at).where(
            CustomerDB.id == machine.customer_id, CustomerDB.tenant_id == tenant_id,
        )
    ) is not None:
        raise conflict(CUSTOMER_ARCHIVED)


def _money_text(value: Decimal | None) -> str | None:
    return None if value is None else f"{Decimal(value):.2f}"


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
        _check_machine(db, tenant_id, data.machine_id)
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
            priority=data.priority,
            planned_date=data.planned_date,
            customer_reference=_reference(data.customer_reference),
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

            if not (is_office(role) or has_permission(role, Permission.WORK_ON_JOBS)):
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="You cannot change work orders",
                )
            if office_fields and not is_office(role):
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Only the office can change " + ", ".join(sorted(office_fields)),
                )
            check_may_work_on(work_order, user_id, role)

            if office_fields and work_order.status == "invoiced":
                raise conflict(WORK_ORDER_INVOICED)
            if "work_text" in fields:
                if work_order.status == "invoiced":
                    raise conflict(WORK_ORDER_INVOICED)
                based_on = data.work_text_based_on if "work_text_based_on" in fields else work_order.work_text
                written_at = action_time(data.work_text_edited_at)
                _write_text(db, work_order, data.work_text, based_on, written_at, user_id)
            if "description" in fields:
                work_order.description = data.description
            if "priority" in fields:
                if data.priority is None:
                    raise HTTPException(status_code=422, detail="priority must be one of low, normal, high, urgent")
                work_order.priority = data.priority
            if "planned_date" in fields:
                work_order.planned_date = data.planned_date
            if "customer_reference" in fields:
                work_order.customer_reference = _reference(data.customer_reference)
            if "machine_id" in fields and data.machine_id != work_order.machine_id:
                if work_order.status in CLOSED_STATUSES:
                    raise conflict(WORK_ORDER_CLOSED)
                _check_machine(db, tenant_id, data.machine_id)
                work_order.machine_id = data.machine_id
            if "hourly_rate" in fields and data.hourly_rate != work_order.hourly_rate:
                _audit(db, work_order, AuditAction.WORK_ORDER_RATE_ADJUSTED, user_id,
                       {"from": _money_text(work_order.hourly_rate), "to": _money_text(data.hourly_rate)})
                work_order.hourly_rate = data.hourly_rate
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
              user_id: uuid.UUID, role: str, at: datetime | None = None) -> WorkOrderDB:
        """Start or resume the clock: a new work session of the caller. An
        unassigned job becomes the caller's. A clock the caller has running
        on another job is paused first, since one person works on one job
        at a time.

        `at` is when Påbörja was pressed on a phone that was offline. The
        session never starts before the caller's previous one ended, so a
        person's sessions never overlap."""
        try:
            pressed = action_time(at)
            elsewhere = db.scalar(
                select(WorkSessionDB.work_order_id).where(
                    WorkSessionDB.tenant_id == tenant_id,
                    WorkSessionDB.user_id == user_id,
                    WorkSessionDB.started_at.is_not(None),
                    WorkSessionDB.ended_at.is_(None),
                    WorkSessionDB.work_order_id != work_order_id,
                )
            )
            # Both jobs are locked in id order, so two starts never wait
            # on each other.
            locked = {
                order_id: get_work_order(db, tenant_id, order_id, lock=True)
                for order_id in sorted({work_order_id, elsewhere} - {None})
            }
            work_order = locked[work_order_id]
            check_may_work_on(work_order, user_id, role)
            if work_order.status in CLOSED_STATUSES:
                raise conflict(WORK_ORDER_CLOSED)

            running = work_order.running_session
            if running is not None and running.user_id != user_id:
                raise conflict(CLOCK_RUNS_FOR_SOMEONE_ELSE)
            if elsewhere is not None:
                other = locked[elsewhere]
                _stop_clock(db, other, pressed)
                if other.status == "in_progress":
                    other.status = "paused"

            if work_order.assigned_to is None:
                work_order.assigned_to = user_id
            if running is None:
                previous = _last_end(db, tenant_id, user_id=user_id)
                db.add(WorkSessionDB(
                    tenant_id=tenant_id, work_order_id=work_order.id,
                    user_id=user_id, started_at=max(pressed, previous) if previous else pressed,
                ))
            work_order.status = "in_progress"

            commit(db, unique_constraint="uq_work_sessions_running_user",
                   duplicate_detail="Your clock was started on another job at the same time. Try again.")
            db.refresh(work_order)
            return work_order
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def pause(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID,
              user_id: uuid.UUID, role: str, at: datetime | None = None) -> WorkOrderDB:
        """Stop the clock; `at` as for start."""
        try:
            pressed = action_time(at)
            work_order = get_work_order(db, tenant_id, work_order_id, lock=True)
            check_may_work_on(work_order, user_id, role)
            if work_order.status in CLOSED_STATUSES:
                raise conflict(WORK_ORDER_CLOSED)

            _stop_clock(db, work_order, pressed)
            work_order.status = "paused"

            return _save(db, work_order)
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def complete(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID,
                 user_id: uuid.UUID, role: str, data) -> WorkOrderDB:
        """Stop the clock and hand the job over for invoicing. `data.at` is
        when Klar was pressed on a phone that was offline."""
        try:
            pressed = action_time(data.at)
            work_order = get_work_order(db, tenant_id, work_order_id, lock=True)
            check_may_work_on(work_order, user_id, role)
            if work_order.order_number in INTERNAL_ORDER_NUMBERS:
                raise conflict(INTERNAL_ORDER_NOT_COMPLETED)
            if work_order.status in CLOSED_STATUSES:
                raise conflict("The work order is already completed")

            _stop_clock(db, work_order, pressed)
            if data.work_text is not None:
                _write_text(db, work_order, data.work_text, work_order.work_text, pressed, user_id)
            work_order.billed_hours = billable_hours(work_order.worked_seconds)
            work_order.status = "completed"
            last_end = _last_end(db, tenant_id, work_order_id=work_order.id)
            work_order.completed_at = max(pressed, last_end) if last_end else pressed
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
            priced = _priced_order(db, tenant_id, work_order)
            basis = priced["basis"]
            if basis["unpriced"]:
                raise conflict(UNPRICED_ROWS)
            billing.freeze(db, tenant_id, work_order, user_id, basis, priced["machine"], priced["customer"])
            work_order.status = "invoiced"
            work_order.invoiced_at = now()
            work_order.invoiced_by = user_id
            _audit(db, work_order, AuditAction.WORK_ORDER_INVOICED, user_id, {
                "billed_hours": _hours(work_order.billed_hours),
                "net_amount": _money_text(basis["net_amount"]),
                "vat_amount": _money_text(basis["vat_amount"]),
                "total_amount": _money_text(basis["total_amount"]),
            })
            return _save(db, work_order)
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def set_part_price(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID,
                       part_id: uuid.UUID, user_id: uuid.UUID, unit_price: Decimal | None) -> dict:
        """The office's price of a part on this order; None goes back to the
        part's sales price. Logged with the price before and after."""
        try:
            work_order = get_work_order(db, tenant_id, work_order_id, lock=True)
            if work_order.status == "invoiced":
                raise conflict(WORK_ORDER_INVOICED)
            if net_quantities(db, tenant_id, work_order.id).get(part_id, Decimal("0")) <= 0:
                raise conflict(PART_NOT_ON_ORDER)
            part = db.scalar(select(PartDB).where(PartDB.id == part_id, PartDB.tenant_id == tenant_id))
            current = db.scalar(
                select(WorkOrderPartPriceDB).where(
                    WorkOrderPartPriceDB.tenant_id == tenant_id,
                    WorkOrderPartPriceDB.work_order_id == work_order.id,
                    WorkOrderPartPriceDB.part_id == part_id,
                ).with_for_update()
            )
            before = current.unit_price if current is not None else part.unit_price
            if unit_price is None:
                if current is not None:
                    db.delete(current)
            elif current is None:
                db.add(WorkOrderPartPriceDB(
                    tenant_id=tenant_id, work_order_id=work_order.id, part_id=part_id,
                    unit_price=unit_price, set_by=user_id,
                ))
            else:
                current.unit_price = unit_price
                current.set_by = user_id
                current.set_at = now()
            after = unit_price if unit_price is not None else part.unit_price
            if (current is None) != (unit_price is None) or before != after:
                _audit(db, work_order, AuditAction.WORK_ORDER_PRICE_ADJUSTED, user_id, {
                    "article_number": part.article_number,
                    "from": _money_text(before), "to": _money_text(after),
                    "own_price": unit_price is not None,
                })
            commit(db, unique_constraint="uq_work_order_part_prices_part",
                   duplicate_detail="The change conflicted with a concurrent change. Try again.")
            return WorkOrderService.detail(db, tenant_id, work_order.id)
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def detail(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID) -> dict:
        """Customer, machine card with history, material, sessions, travel,
        photos and the invoice basis."""
        work_order = get_work_order(db, tenant_id, work_order_id)
        priced = _priced_order(db, tenant_id, work_order)
        machine, customer, basis = priced["machine"], priced["customer"], priced["basis"]
        history = machine_history(db, tenant_id, machine.id, exclude=work_order.id) if machine else []

        at = now()
        sessions = [
            {
                "id": session.id,
                "user_id": session.user_id,
                "started_at": session.started_at,
                "ended_at": session.ended_at,
                "seconds": (
                    max(0, int((at - session.started_at).total_seconds())) if session.running
                    else session.seconds
                ),
            }
            for session in work_order.sessions
        ]
        photos = photos_of(db, tenant_id, [work_order.id]).get(work_order.id, [])

        def total(kinds) -> Decimal:
            return sum(
                (line["amount"] for line in basis["lines"] if line["kind"] in kinds and line["amount"] is not None),
                Decimal("0"),
            )

        labor = next(line for line in basis["lines"] if line["kind"] == "labor")
        return {
            "work_order": work_order,
            "customer": customer,
            "machine": machine,
            "machine_history": history,
            "lines": priced["lines"],
            "sessions": sessions,
            "charges": priced["charges"],
            "photos": photos,
            "text_versions": _text_versions(db, work_order),
            "hourly_rate": basis["hourly_rate"],
            "hours": labor["quantity"],
            "labor_amount": labor["amount"],
            "parts_amount": total({"part"}),
            "charges_amount": total({"travel_time", "callout", "mileage"}),
            "unpriced_charges": basis["unpriced"],
            "total_amount": basis["net_amount"],
            "basis": basis,
            "invoice_facts": billing.work_facts(db, tenant_id, work_order),
        }


def _part_lines(db: Session, tenant_id: uuid.UUID, work_order: WorkOrderDB) -> list[dict]:
    """The parts on the order (withdrawn minus returned), with their lots
    and the price they are billed at."""
    net = net_quantities(db, tenant_id, work_order.id)
    parts = {
        p.id: p
        for p in db.scalars(
            select(PartDB).where(PartDB.tenant_id == tenant_id, PartDB.id.in_(list(net)))
        )
    } if net else {}
    own_prices = billing.part_prices(db, tenant_id, work_order.id)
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
        price = own_prices.get(part.id, part.unit_price)
        lines.append({
            "part_id": part.id,
            "article_number": part.article_number,
            "name": part.name,
            "location": part.location,
            "unit": part.unit,
            "quantity": quantity,
            "unit_price": price,
            "list_price": part.unit_price,
            "price_adjusted": part.id in own_prices,
            # Litres and metres have three decimals; amounts are
            # rounded to whole öre, halves up, as on an invoice.
            "amount": billing.money(price * quantity),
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
    return lines


def _priced_order(db: Session, tenant_id: uuid.UUID, work_order: WorkOrderDB) -> dict:
    """The order's machine, customer, parts, travel rows and invoice basis:
    frozen once invoiced, else computed from today's prices."""
    machine, customer = billing.machine_and_customer(db, tenant_id, work_order)
    prices = billing.company_prices(db, tenant_id)
    rate, source = billing.order_rate(work_order, customer, prices)
    lines = _part_lines(db, tenant_id, work_order)
    charges = billing.charge_rows(charges_of(db, tenant_id, work_order.id), prices, rate)
    frozen = billing.basis_of(db, tenant_id, work_order.id)
    if frozen is not None:
        basis = billing.frozen_basis(frozen)
        # The parts at the prices they were invoiced at.
        invoiced = {line["ref_id"]: line["unit_price"] for line in basis["lines"] if line["kind"] == "part"}
        for line in lines:
            if line["part_id"] in invoiced:
                line["unit_price"] = invoiced[line["part_id"]]
                line["amount"] = billing.money(line["unit_price"] * line["quantity"])
    else:
        hours = (
            Decimal(work_order.billed_hours)
            if work_order.billed_hours is not None
            else billable_hours(elapsed_seconds(work_order))
        )
        basis = billing.compute_basis(
            prices=prices, hours=hours, hourly_rate=rate, rate_source=source, customer=customer,
            charges=charges, lines=lines,
        )
    return {"machine": machine, "customer": customer, "lines": lines, "charges": charges, "basis": basis}


work_order_service = WorkOrderService()


def priced_basis(db: Session, tenant_id: uuid.UUID, work_order: WorkOrderDB) -> dict:
    """The order's invoice basis as the office sees it: frozen once
    invoiced, else at today's prices. Read-only."""
    return _priced_order(db, tenant_id, work_order)["basis"]


# -------------------------
# Billing check: suspected leakage before invoicing
# -------------------------

# Many hours with no parts usually means parts were taken but not booked.
MANY_HOURS = Decimal("3")
# Parts sold for less than purchase price × this are flagged.
LOW_MARGIN = Decimal("1.15")
# Billed hours this much under the clock are flagged.
HOURS_SHORTFALL = Decimal("0.75")


def billing_check(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID) -> list[dict]:
    """What may make the invoice too low, for the office before invoicing:
    many hours without material, rows at 0 kr, parts with low margin, and
    billed hours well under the clock. Internal: shows purchase prices."""
    work_order = get_work_order(db, tenant_id, work_order_id)
    priced = _priced_order(db, tenant_id, work_order)
    lines = priced["basis"]["lines"]
    warnings: list[dict] = []
    labor = next(line for line in lines if line["kind"] == "labor")
    parts = [line for line in lines if line["kind"] == "part"]
    hours = Decimal(labor["quantity"])
    if hours >= MANY_HOURS and not parts:
        warnings.append({"code": "hours_without_parts",
                         "text": f"{hours.normalize():f} h arbete men inget material. Har delar tagits utan att "
                                 "registreras?".replace(".", ",", 1)})
    for line in lines:
        if line["unit_price"] is not None and Decimal(line["unit_price"]) == 0:
            warnings.append({"code": "zero_price", "text": f"{line['description']} står på 0 kr."})
    if parts:
        purchase = dict(db.execute(
            select(PartDB.id, PartDB.purchase_price).where(
                PartDB.tenant_id == tenant_id, PartDB.id.in_([line["ref_id"] for line in parts]))
        ).all())
        for line in parts:
            cost = purchase.get(line["ref_id"])
            if cost is None or line["unit_price"] is None or Decimal(line["unit_price"]) == 0:
                continue
            sold = Decimal(line["unit_price"]) * (1 - Decimal(line["discount_percent"]) / 100)
            if sold < Decimal(cost) * LOW_MARGIN:
                warnings.append({"code": "low_margin",
                                 "text": f"Låg marginal på {line['description']}: säljs för "
                                         f"{sold:.2f} kr/{line['unit']}, inköp {Decimal(cost):.2f} kr."
                                         .replace(".", ",")})
    if work_order.billed_hours is not None and work_order.worked_seconds:
        clock = Decimal(work_order.worked_seconds) / Decimal(3600)
        if clock >= 1 and Decimal(work_order.billed_hours) < clock * HOURS_SHORTFALL:
            warnings.append({"code": "hours_below_clock",
                             "text": f"Debiterade timmar ({Decimal(work_order.billed_hours).normalize():f}) är "
                                     f"betydligt färre än klockan visade ({clock:.1f} h).".replace(".", ",")})
    return warnings
