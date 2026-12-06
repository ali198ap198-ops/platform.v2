"""The workshop's registers: customers, machine cards and people.

Every query is filtered on the tenant, and the composite (id, tenant_id)
foreign keys keep references inside it.
"""

import uuid

from decimal import Decimal

from fastapi import HTTPException, status
from sqlalchemy import func, select, union
from sqlalchemy.orm import Session

from app.audit.service import AuditAction, record
from app.security.models import UserDB
from app.security.permissions import ASSIGNABLE_ROLES
from app.workshop.common import commit, conflict, not_found, now
from app.workshop.models import (
    CustomerDB,
    InvoiceBasisDB,
    MachineDB,
    PartNumberDB,
    PartReturnDB,
    PartWithdrawalDB,
    ReconciliationDB,
    StockCountDB,
    StockCountEntryDB,
    StockCountUnknownDB,
    StockLocationDB,
    StockLotDB,
    StockMovementDB,
    StockReceiptDB,
    WorkOrderChargeDB,
    WorkOrderDB,
    WorkOrderPartPriceDB,
    WorkOrderPhotoDB,
    WorkSessionDB,
    WorkshopSettingsDB,
)


MACHINE_EXISTS = "Machine number already exists"
CUSTOMER_NUMBER_EXISTS = "Customer number already exists"
CUSTOMER_NUMBER_INDEX = "uq_customers_tenant_customer_number"
CUSTOMER_ARCHIVED = "The customer is archived"
ALREADY_ARCHIVED = "It is already archived"
NOT_ARCHIVED = "It is not archived"

_ASSIGNABLE = [role.value for role in ASSIGNABLE_ROLES]


def _invalid(detail: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=detail)


def _clean(value: str | None) -> str | None:
    return (value or "").strip() or None


def _logged(value):
    """A value as the audit log keeps it: amounts as text with two decimals."""
    if isinstance(value, Decimal):
        return f"{value:.2f}"
    if isinstance(value, uuid.UUID):
        return str(value)
    return value


def _apply(entity, values: dict) -> dict:
    """Set the values that differ and return them as {field: {from, to}}."""
    changes = {}
    for field, value in values.items():
        current = getattr(entity, field)
        if current != value:
            changes[field] = {"from": _logged(current), "to": _logged(value)}
            setattr(entity, field, value)
    return changes


def _customer(db: Session, tenant_id: uuid.UUID, customer_id: uuid.UUID, lock: bool = False) -> CustomerDB:
    query = select(CustomerDB).where(CustomerDB.id == customer_id, CustomerDB.tenant_id == tenant_id)
    customer = db.scalar(query.with_for_update() if lock else query)
    if customer is None:
        raise not_found("Customer")
    return customer


def _machine(db: Session, tenant_id: uuid.UUID, machine_id: uuid.UUID, lock: bool = False) -> MachineDB:
    query = select(MachineDB).where(MachineDB.id == machine_id, MachineDB.tenant_id == tenant_id)
    machine = db.scalar(query.with_for_update() if lock else query)
    if machine is None:
        raise not_found("Machine")
    return machine


def _machine_number_taken(db: Session, tenant_id: uuid.UUID, number: str,
                          other_than: uuid.UUID | None = None) -> bool:
    query = select(MachineDB.id).where(
        MachineDB.tenant_id == tenant_id, func.upper(MachineDB.machine_number) == number.upper(),
    )
    if other_than is not None:
        query = query.where(MachineDB.id != other_than)
    return db.scalar(query) is not None


def _set_archived(db: Session, entity, archive: bool, user_id: uuid.UUID, action_archived: AuditAction,
                  action_restored: AuditAction, entity_type: str, details: dict) -> None:
    if archive and entity.archived_at is not None:
        raise conflict(ALREADY_ARCHIVED)
    if not archive and entity.archived_at is None:
        raise conflict(NOT_ARCHIVED)
    entity.archived_at = now() if archive else None
    entity.archived_by = user_id if archive else None
    record(db, action_archived if archive else action_restored, tenant_id=entity.tenant_id,
           actor_id=user_id, entity_type=entity_type, entity_id=entity.id, details=details)


class RegistryService:

    @staticmethod
    def create_customer(db: Session, tenant_id: uuid.UUID, data) -> CustomerDB:
        customer = CustomerDB(
            tenant_id=tenant_id,
            name=data.name.strip(),
            customer_number=_clean(data.customer_number),
            phone=_clean(data.phone),
            address=_clean(data.address),
            email=_clean(data.email),
            org_number=_clean(data.org_number),
            hourly_rate=data.hourly_rate,
            parts_discount_percent=data.parts_discount_percent,
            terms=_clean(data.terms),
        )
        db.add(customer)
        commit(db, CUSTOMER_NUMBER_INDEX, CUSTOMER_NUMBER_EXISTS)
        db.refresh(customer)
        return customer

    @staticmethod
    def update_customer(db: Session, tenant_id: uuid.UUID, customer_id: uuid.UUID,
                        user_id: uuid.UUID, data) -> CustomerDB:
        """Change the fields sent. Every change is logged with the value
        before and after, since rates and discounts change what is billed."""
        try:
            customer = _customer(db, tenant_id, customer_id, lock=True)
            fields = data.model_fields_set
            if "name" in fields and data.name is None:
                raise _invalid("The customer must have a name")
            if "parts_discount_percent" in fields and data.parts_discount_percent is None:
                raise _invalid("The discount cannot be empty; use 0 for none")
            values = {}
            for field in ("name", "customer_number", "phone", "address", "email", "org_number", "terms"):
                if field in fields:
                    values[field] = _clean(getattr(data, field))
            for field in ("hourly_rate", "parts_discount_percent"):
                if field in fields:
                    values[field] = getattr(data, field)
            changes = _apply(customer, values)
            if changes:
                record(db, AuditAction.CUSTOMER_UPDATED, tenant_id=tenant_id, actor_id=user_id,
                       entity_type="customer", entity_id=customer.id,
                       details={"name": customer.name, "changes": changes})
            commit(db, CUSTOMER_NUMBER_INDEX, CUSTOMER_NUMBER_EXISTS)
            db.refresh(customer)
            return customer
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def set_customer_archived(db: Session, tenant_id: uuid.UUID, customer_id: uuid.UUID,
                              user_id: uuid.UUID, archive: bool) -> CustomerDB:
        try:
            customer = _customer(db, tenant_id, customer_id, lock=True)
            _set_archived(db, customer, archive, user_id, AuditAction.CUSTOMER_ARCHIVED,
                          AuditAction.CUSTOMER_RESTORED, "customer", {"name": customer.name})
            commit(db)
            db.refresh(customer)
            return customer
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def get_customers(db: Session, tenant_id: uuid.UUID):
        return db.scalars(
            select(CustomerDB)
            .where(CustomerDB.tenant_id == tenant_id)
            .order_by(CustomerDB.name)
        ).all()

    @staticmethod
    def create_machine(db: Session, tenant_id: uuid.UUID, data) -> MachineDB:
        customer = _customer(db, tenant_id, data.customer_id)
        if customer.archived_at is not None:
            raise conflict(CUSTOMER_ARCHIVED)

        number = data.machine_number.strip()
        if _machine_number_taken(db, tenant_id, number):
            raise conflict(MACHINE_EXISTS)

        machine = MachineDB(
            tenant_id=tenant_id,
            machine_number=number,
            model=data.model.strip(),
            registration_number=_clean(data.registration_number),
            year=data.year,
            customer_id=customer.id,
            notes=data.notes,
        )
        db.add(machine)
        commit(
            db,
            unique_constraint="uq_machines_tenant_machine_number",
            duplicate_detail=MACHINE_EXISTS,
        )
        db.refresh(machine)
        return machine

    @staticmethod
    def update_machine(db: Session, tenant_id: uuid.UUID, machine_id: uuid.UUID,
                       user_id: uuid.UUID, data) -> MachineDB:
        """Change the fields sent; a new owner must be an active customer.
        Logged with the value before and after."""
        try:
            machine = _machine(db, tenant_id, machine_id, lock=True)
            fields = data.model_fields_set
            for required in ("machine_number", "model", "customer_id"):
                if required in fields and getattr(data, required) is None:
                    raise _invalid(f"{required} cannot be empty")
            values = {}
            if "machine_number" in fields:
                number = data.machine_number.strip()
                if _machine_number_taken(db, tenant_id, number, other_than=machine.id):
                    raise conflict(MACHINE_EXISTS)
                values["machine_number"] = number
            if "model" in fields:
                values["model"] = data.model.strip()
            if "registration_number" in fields:
                values["registration_number"] = _clean(data.registration_number)
            if "year" in fields:
                values["year"] = data.year
            if "notes" in fields:
                values["notes"] = _clean(data.notes)
            if "customer_id" in fields and data.customer_id != machine.customer_id:
                owner = _customer(db, tenant_id, data.customer_id)
                if owner.archived_at is not None:
                    raise conflict(CUSTOMER_ARCHIVED)
                values["customer_id"] = owner.id
            changes = _apply(machine, values)
            if changes:
                record(db, AuditAction.MACHINE_UPDATED, tenant_id=tenant_id, actor_id=user_id,
                       entity_type="machine", entity_id=machine.id,
                       details={"machine_number": machine.machine_number, "changes": changes})
            commit(db, unique_constraint="uq_machines_tenant_machine_number", duplicate_detail=MACHINE_EXISTS)
            db.refresh(machine)
            return machine
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def set_machine_archived(db: Session, tenant_id: uuid.UUID, machine_id: uuid.UUID,
                             user_id: uuid.UUID, archive: bool) -> MachineDB:
        try:
            machine = _machine(db, tenant_id, machine_id, lock=True)
            _set_archived(db, machine, archive, user_id, AuditAction.MACHINE_ARCHIVED,
                          AuditAction.MACHINE_RESTORED, "machine", {"machine_number": machine.machine_number})
            commit(db)
            db.refresh(machine)
            return machine
        except Exception:
            db.rollback()
            raise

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
                UserDB.role.in_(_ASSIGNABLE),
            )
            .order_by(UserDB.email)
        ).all()

    @staticmethod
    def get_user_identities(db: Session, tenant_id: uuid.UUID):
        """Users that appear in the tenant's workshop records, as (id, email).

        Only users referenced by withdrawals, stock receipts, returns, part
        number history, reconciliations, work orders and their sessions,
        travel, photos, prices and invoice bases, archived customers and
        machines, the company's prices, the stock ledger, locations, lots or
        stock counts are returned, so the endpoint does
        not list every user of the tenant. Users outside the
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
                .where(model.tenant_id == tenant_id, column.is_not(None))
                for model, column in (
                    (WorkOrderDB, WorkOrderDB.assigned_to),
                    (WorkOrderDB, WorkOrderDB.completed_by),
                    (WorkOrderDB, WorkOrderDB.invoiced_by),
                    (StockMovementDB, StockMovementDB.user_id),
                    (StockLocationDB, StockLocationDB.created_by),
                    (StockLocationDB, StockLocationDB.archived_by),
                    (StockLotDB, StockLotDB.created_by),
                    (StockCountDB, StockCountDB.created_by),
                    (StockCountDB, StockCountDB.submitted_by),
                    (StockCountDB, StockCountDB.approved_by),
                    (StockCountDB, StockCountDB.cancelled_by),
                    (StockCountEntryDB, StockCountEntryDB.user_id),
                    (StockCountUnknownDB, StockCountUnknownDB.user_id),
                    (StockCountUnknownDB, StockCountUnknownDB.resolved_by),
                    (WorkSessionDB, WorkSessionDB.user_id),
                    (WorkOrderChargeDB, WorkOrderChargeDB.user_id),
                    (WorkOrderPhotoDB, WorkOrderPhotoDB.user_id),
                    (WorkOrderPartPriceDB, WorkOrderPartPriceDB.set_by),
                    (InvoiceBasisDB, InvoiceBasisDB.created_by),
                    (CustomerDB, CustomerDB.archived_by),
                    (MachineDB, MachineDB.archived_by),
                    (WorkshopSettingsDB, WorkshopSettingsDB.updated_by),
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


registry_service = RegistryService()
