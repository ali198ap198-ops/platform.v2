"""The workshop's registers: customers, machine cards and people.

Every query is filtered on the tenant, and the composite (id, tenant_id)
foreign keys keep references inside it.
"""

import uuid

from sqlalchemy import func, select, union
from sqlalchemy.orm import Session

from app.security.models import UserDB
from app.security.permissions import UserRole
from app.workshop.common import commit, conflict, not_found
from app.workshop.models import (
    CustomerDB,
    MachineDB,
    PartNumberDB,
    PartReturnDB,
    PartWithdrawalDB,
    ReconciliationDB,
    StockReceiptDB,
    WorkOrderDB,
)


MACHINE_EXISTS = "Machine number already exists"

# Roles that can be given a job.
ASSIGNABLE_ROLES = (UserRole.TECHNICIAN.value, UserRole.CUSTOMER_ADMIN.value)


def _clean(value: str | None) -> str | None:
    return (value or "").strip() or None


class RegistryService:

    @staticmethod
    def create_customer(db: Session, tenant_id: uuid.UUID, data) -> CustomerDB:
        customer = CustomerDB(
            tenant_id=tenant_id,
            name=data.name.strip(),
            phone=_clean(data.phone),
            address=_clean(data.address),
        )
        db.add(customer)
        commit(db)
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
            raise not_found("Customer")

        number = data.machine_number.strip()
        if db.scalar(
            select(MachineDB.id).where(
                MachineDB.tenant_id == tenant_id,
                func.upper(MachineDB.machine_number) == number.upper(),
            )
        ):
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
                UserDB.role.in_(ASSIGNABLE_ROLES),
            )
            .order_by(UserDB.email)
        ).all()

    @staticmethod
    def get_user_identities(db: Session, tenant_id: uuid.UUID):
        """Users that appear in the tenant's workshop records, as (id, email).

        Only users referenced by withdrawals, stock receipts, returns, part
        number history, reconciliations or work orders are returned, so the
        endpoint does not list every user of the tenant. Users outside the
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


registry_service = RegistryService()
