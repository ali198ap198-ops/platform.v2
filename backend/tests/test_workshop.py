import threading
import uuid

from decimal import Decimal

import pytest
from fastapi import HTTPException
from sqlalchemy import delete, insert, select, update
from sqlalchemy.exc import IntegrityError, ProgrammingError

from conftest import TestingSessionLocal

from app.security.dependencies import CurrentUser, get_current_user
from app.security.models import UserDB
from app.security.permissions import UserRole
from app.tenants.db_models import TenantDB
from app.workshop import ledger, schemas
from app.workshop.locations_service import ensure_default_location
from app.workshop.models import (
    PartDB,
    PartWithdrawalDB,
    ReconciliationDB,
    StockBalanceDB,
    StockLocationDB,
    StockMovementDB,
    StockReceiptDB,
    WorkOrderDB,
)
from app.workshop.parts_service import parts_service
from app.workshop.reconciliation_service import reconciliation_service
from app.workshop.registry_service import registry_service
from app.workshop.stock_service import stock_service
from app.workshop.work_order_service import work_order_service


# -------------------------
# Helpers
# -------------------------

def create_tenant(db, name="Workshop"):
    tenant = TenantDB(
        id=uuid.uuid4(),
        name=name,
        slug=f"{name.lower()}-{uuid.uuid4().hex[:8]}",
        is_active=True,
    )
    db.add(tenant)
    db.commit()
    return tenant


def create_user(db, tenant_id, role="technician"):
    user = UserDB(
        id=uuid.uuid4(),
        email=f"{uuid.uuid4().hex}@example.com",
        hashed_password="test-password",
        role=role,
        tenant_id=tenant_id,
        is_active=True,
    )
    db.add(user)
    db.commit()
    return user


def create_part(db, tenant_id, stock=10, article_number=None):
    """A part with `stock` in the tenant's default location (an opening
    balance in the ledger)."""
    part = PartDB(
        tenant_id=tenant_id,
        article_number=article_number or uuid.uuid4().hex[:10],
        name="Filter",
    )
    db.add(part)
    db.flush()
    if stock:
        location = ensure_default_location(db, tenant_id)
        ledger.post(
            db, tenant_id=tenant_id, part_id=part.id, location_id=location.id,
            kind="opening_balance", quantity=Decimal(stock), user_id=None,
        )
    db.commit()
    return part


def create_work_order(db, tenant_id, order_number=None):
    work_order = WorkOrderDB(
        tenant_id=tenant_id,
        order_number=order_number or uuid.uuid4().hex[:10],
    )
    db.add(work_order)
    db.commit()
    return work_order


def create_location(db, tenant_id, code=None, kind="shelf"):
    """A shelf in the tenant's default warehouse."""
    warehouse = ensure_default_location(db, tenant_id)
    location = StockLocationDB(
        tenant_id=tenant_id, kind=kind, code=code or uuid.uuid4().hex[:8].upper(),
        name="Hylla", parent_id=warehouse.id,
    )
    db.add(location)
    db.flush()
    return location


def post_movement(db, part, quantity, location_id=None, kind=None, user_id=None):
    """A ledger row as another document would write it (an opening balance
    or a count adjustment, which need no document row)."""
    if location_id is None:
        location_id = ensure_default_location(db, part.tenant_id).id
    if kind is None:
        kind = "opening_balance" if quantity > 0 else "count_adjustment"
    if kind == "count_adjustment":
        reconciliation = ReconciliationDB(
            tenant_id=part.tenant_id, part_id=part.id, location_id=location_id,
            expected_quantity=0, actual_quantity=0, status="approved",
        )
        db.add(reconciliation)
        db.flush()
        user = db.scalar(select(UserDB.id).where(UserDB.tenant_id == part.tenant_id))
        return ledger.post(
            db, tenant_id=part.tenant_id, part_id=part.id, location_id=location_id,
            kind=kind, quantity=Decimal(quantity), user_id=user_id or user,
            reconciliation_id=reconciliation.id,
        )
    return ledger.post(
        db, tenant_id=part.tenant_id, part_id=part.id, location_id=location_id,
        kind=kind, quantity=Decimal(quantity), user_id=user_id,
    )


def withdrawal_data(part, work_order, quantity=1):
    return schemas.PartWithdrawalCreate(
        part_id=part.id,
        work_order_id=work_order.id,
        quantity=quantity,
    )


def stock_of(part_id):
    with TestingSessionLocal() as db:
        return db.get(PartDB, part_id).stock_quantity


# -------------------------
# Duplicates / IntegrityError
# -------------------------

def test_duplicate_article_number_returns_409(db_session):
    tenant = create_tenant(db_session)
    create_part(db_session, tenant.id, article_number="A-1")

    with pytest.raises(HTTPException) as error:
        parts_service.create_part(
            db=db_session,
            tenant_id=tenant.id,
            data=schemas.PartCreate(article_number="A-1", name="Dup"),
        )

    assert error.value.status_code == 409


def test_same_article_number_allowed_in_other_tenant(db_session):
    tenant_a = create_tenant(db_session, "A")
    tenant_b = create_tenant(db_session, "B")
    create_part(db_session, tenant_a.id, article_number="A-1")

    part = parts_service.create_part(
        db=db_session,
        tenant_id=tenant_b.id,
        data=schemas.PartCreate(article_number="A-1", name="Other"),
    )

    assert part.tenant_id == tenant_b.id


def test_concurrent_duplicate_part_insert_returns_409_and_rolls_back(
    db_session, monkeypatch,
):
    """Simulate a concurrent insert that passes the pre-check."""
    tenant = create_tenant(db_session)
    create_part(db_session, tenant.id, article_number="A-1")

    # The pre-checks see nothing, as if the other insert committed after them.
    from app.workshop import parts_service as parts_module
    monkeypatch.setattr(parts_module, "_active_number", lambda *args, **kwargs: None)
    monkeypatch.setattr(parts_module, "_barcode", lambda *args, **kwargs: None)

    with pytest.raises(HTTPException) as error:
        parts_service.create_part(
            db=db_session,
            tenant_id=tenant.id,
            data=schemas.PartCreate(article_number="A-1", name="Dup"),
        )

    assert error.value.status_code == 409
    assert error.value.detail == "Article number already exists"

    monkeypatch.undo()

    # Session was rolled back and is still usable.
    parts = db_session.scalars(
        select(PartDB).where(PartDB.tenant_id == tenant.id)
    ).all()
    assert len(parts) == 1


def test_concurrent_duplicate_work_order_insert_returns_409(
    db_session, monkeypatch,
):
    tenant = create_tenant(db_session)
    create_work_order(db_session, tenant.id, order_number="WO-1")

    # The pre-checks see nothing, as if the other insert committed after them.
    from app.workshop import parts_service as parts_module
    monkeypatch.setattr(parts_module, "_active_number", lambda *args, **kwargs: None)
    monkeypatch.setattr(parts_module, "_barcode", lambda *args, **kwargs: None)

    with pytest.raises(HTTPException) as error:
        work_order_service.create_work_order(
            db=db_session,
            tenant_id=tenant.id,
            data=schemas.WorkOrderCreate(order_number="WO-1"),
        )

    assert error.value.status_code == 409
    assert error.value.detail == "Work order already exists"


# -------------------------
# Withdrawals
# -------------------------

def test_withdrawal_decreases_stock(db_session):
    tenant = create_tenant(db_session)
    user = create_user(db_session, tenant.id)
    part = create_part(db_session, tenant.id, stock=5)
    work_order = create_work_order(db_session, tenant.id)

    withdrawal = stock_service.create_withdrawal(
        db=db_session,
        tenant_id=tenant.id,
        user_id=user.id,
        data=withdrawal_data(part, work_order, quantity=2),
    )

    assert withdrawal.quantity == 2
    assert stock_of(part.id) == 3


def test_withdrawal_beyond_stock_is_registered_and_flags_part_for_count(db_session):
    """The technician is never blocked when the system shows too little.

    The location's stock goes below zero, the uncovered quantity is
    recorded as shortfall on the withdrawal, and the location is flagged
    for a count.
    """
    tenant = create_tenant(db_session)
    user = create_user(db_session, tenant.id)
    part = create_part(db_session, tenant.id, stock=1)
    work_order = create_work_order(db_session, tenant.id)

    withdrawal = stock_service.create_withdrawal(
        db=db_session,
        tenant_id=tenant.id,
        user_id=user.id,
        data=withdrawal_data(part, work_order, quantity=3),
    )

    assert withdrawal.quantity == 3
    assert withdrawal.shortfall == 2
    assert stock_of(part.id) == -2
    with TestingSessionLocal() as db:
        assert db.get(PartDB, part.id).needs_count is True


def test_approved_count_clears_needs_count(db_session):
    tenant = create_tenant(db_session)
    user = create_user(db_session, tenant.id)
    reviewer = create_user(db_session, tenant.id, role="customer_admin")
    part = create_part(db_session, tenant.id, stock=0)
    work_order = create_work_order(db_session, tenant.id)
    stock_service.create_withdrawal(
        db=db_session, tenant_id=tenant.id, user_id=user.id,
        data=withdrawal_data(part, work_order, quantity=1),
    )
    reconciliation = reconciliation_service.create_reconciliation(
        db=db_session, tenant_id=tenant.id, user_id=user.id,
        data=schemas.ReconciliationCreate(part_id=part.id, actual_quantity=4),
    )
    reconciliation_service.review_reconciliation(
        db=db_session, tenant_id=tenant.id, reconciliation_id=reconciliation.id,
        reviewer_id=reviewer.id, decision="approved",
    )

    with TestingSessionLocal() as db:
        refreshed = db.get(PartDB, part.id)
        assert refreshed.stock_quantity == 4
        assert refreshed.needs_count is False


def test_withdrawal_rejects_part_from_other_tenant(db_session):
    tenant_a = create_tenant(db_session, "A")
    tenant_b = create_tenant(db_session, "B")
    user_b = create_user(db_session, tenant_b.id)
    part_a = create_part(db_session, tenant_a.id, stock=5)
    work_order_b = create_work_order(db_session, tenant_b.id)

    with pytest.raises(HTTPException) as error:
        stock_service.create_withdrawal(
            db=db_session,
            tenant_id=tenant_b.id,
            user_id=user_b.id,
            data=withdrawal_data(part_a, work_order_b),
        )

    assert error.value.status_code == 404
    assert stock_of(part_a.id) == 5


def test_withdrawal_rejects_work_order_from_other_tenant(db_session):
    tenant_a = create_tenant(db_session, "A")
    tenant_b = create_tenant(db_session, "B")
    user_b = create_user(db_session, tenant_b.id)
    part_b = create_part(db_session, tenant_b.id, stock=5)
    work_order_a = create_work_order(db_session, tenant_a.id)

    with pytest.raises(HTTPException) as error:
        stock_service.create_withdrawal(
            db=db_session,
            tenant_id=tenant_b.id,
            user_id=user_b.id,
            data=withdrawal_data(part_b, work_order_a),
        )

    assert error.value.status_code == 404
    assert stock_of(part_b.id) == 5


def test_database_rejects_cross_tenant_withdrawal(db_session):
    """Composite foreign keys enforce tenant consistency below the service."""
    tenant_a = create_tenant(db_session, "A")
    tenant_b = create_tenant(db_session, "B")
    user_b = create_user(db_session, tenant_b.id)
    part_a = create_part(db_session, tenant_a.id)
    work_order_b = create_work_order(db_session, tenant_b.id)

    db_session.add(
        PartWithdrawalDB(
            tenant_id=tenant_b.id,
            part_id=part_a.id,
            work_order_id=work_order_b.id,
            user_id=user_b.id,
            quantity=1,
            location_id=ensure_default_location(db_session, tenant_b.id).id,
        )
    )

    with pytest.raises(IntegrityError):
        db_session.commit()

    db_session.rollback()


def test_database_rejects_cross_tenant_reconciliation(db_session):
    tenant_a = create_tenant(db_session, "A")
    tenant_b = create_tenant(db_session, "B")
    part_a = create_part(db_session, tenant_a.id)

    db_session.add(
        ReconciliationDB(
            tenant_id=tenant_b.id,
            part_id=part_a.id,
            location_id=ensure_default_location(db_session, tenant_b.id).id,
            expected_quantity=1,
            actual_quantity=1,
        )
    )

    with pytest.raises(IntegrityError):
        db_session.commit()

    db_session.rollback()


def test_database_refuses_stock_changes_outside_the_ledger(db_session):
    """Balances change only through stock_movements, which never change."""
    tenant = create_tenant(db_session)
    part = create_part(db_session, tenant.id, stock=2)

    with pytest.raises(IntegrityError):
        db_session.execute(
            update(StockBalanceDB)
            .where(StockBalanceDB.part_id == part.id)
            .values(quantity=5)
        )
    db_session.rollback()

    with pytest.raises(IntegrityError):
        db_session.execute(
            insert(StockBalanceDB).values(
                tenant_id=tenant.id, part_id=part.id,
                location_id=create_location(db_session, tenant.id).id, quantity=1,
            )
        )
    db_session.rollback()

    with pytest.raises(ProgrammingError, match="can only be added to"):
        db_session.execute(update(StockMovementDB).values(quantity=7))
    db_session.rollback()

    with pytest.raises(ProgrammingError, match="can only be added to"):
        db_session.execute(delete(StockMovementDB))
    db_session.rollback()

    assert stock_of(part.id) == 2


def test_withdrawal_waits_for_row_lock_and_rereads_stock(db_session):
    """A withdrawal blocks on a concurrent lock and sees the committed stock."""
    tenant = create_tenant(db_session)
    user = create_user(db_session, tenant.id)
    part = create_part(db_session, tenant.id, stock=1)
    work_order = create_work_order(db_session, tenant.id)

    part_id, work_order_id = part.id, work_order.id
    tenant_id, user_id = tenant.id, user.id

    locker = TestingSessionLocal()
    locked_part = locker.scalar(
        select(PartDB).where(PartDB.id == part_id).with_for_update()
    )

    outcome = {}

    def withdraw():
        with TestingSessionLocal() as db:
            try:
                stock_service.create_withdrawal(
                    db=db,
                    tenant_id=tenant_id,
                    user_id=user_id,
                    data=schemas.PartWithdrawalCreate(
                        part_id=part_id,
                        work_order_id=work_order_id,
                        quantity=1,
                    ),
                )
                outcome["status"] = 201
            except HTTPException as error:
                outcome["status"] = error.status_code

    worker = threading.Thread(target=withdraw)
    worker.start()
    worker.join(timeout=1.0)

    assert worker.is_alive(), "Withdrawal should block on the row lock"

    # The lock holder takes the last one (as a concurrent withdrawal would).
    post_movement(locker, locked_part, -1)
    locker.commit()
    locker.close()

    worker.join(timeout=10)

    assert not worker.is_alive()
    # It read the committed stock (0), not the stale 1: the withdrawal is
    # registered with the whole quantity as shortfall.
    assert outcome["status"] == 201
    assert stock_of(part_id) == -1
    with TestingSessionLocal() as db:
        withdrawal = db.scalar(select(PartWithdrawalDB))
        assert withdrawal.shortfall == 1


def test_concurrent_withdrawals_are_serialized_and_record_the_shortfall(db_session):
    tenant = create_tenant(db_session)
    user = create_user(db_session, tenant.id)
    part = create_part(db_session, tenant.id, stock=3)
    work_order = create_work_order(db_session, tenant.id)

    part_id, work_order_id = part.id, work_order.id
    tenant_id, user_id = tenant.id, user.id

    workers = 6
    barrier = threading.Barrier(workers)
    results = []
    lock = threading.Lock()

    def withdraw():
        with TestingSessionLocal() as db:
            barrier.wait()
            try:
                stock_service.create_withdrawal(
                    db=db,
                    tenant_id=tenant_id,
                    user_id=user_id,
                    data=schemas.PartWithdrawalCreate(
                        part_id=part_id,
                        work_order_id=work_order_id,
                        quantity=1,
                    ),
                )
                status_code = 201
            except HTTPException as error:
                status_code = error.status_code

            with lock:
                results.append(status_code)

    threads = [threading.Thread(target=withdraw) for _ in range(workers)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=20)

    # Every withdrawal is registered, one after the other: the stock ends
    # at exactly 3 - workers and exactly the uncovered quantity is
    # recorded as shortfall.
    assert results == [201] * workers
    assert stock_of(part_id) == 3 - workers
    with TestingSessionLocal() as db:
        shortfalls = db.scalars(select(PartWithdrawalDB.shortfall)).all()
        assert sum(shortfalls) == workers - 3
        balances = db.scalars(select(StockMovementDB.balance_after).order_by(StockMovementDB.balance_after.desc())).all()
        assert balances == [3, 2, 1, 0, -1, -2, -3][:workers + 1]


# -------------------------
# Reconciliation review
# -------------------------

def create_pending_reconciliation(db, tenant_id, part, actual, user_id=None):
    if user_id is None:
        user_id = create_user(db, tenant_id, role="customer_admin").id

    return reconciliation_service.create_reconciliation(
        db=db,
        tenant_id=tenant_id,
        user_id=user_id,
        data=schemas.ReconciliationCreate(
            part_id=part.id,
            actual_quantity=actual,
        ),
    )


def test_creating_reconciliation_does_not_change_stock(db_session):
    tenant = create_tenant(db_session)
    part = create_part(db_session, tenant.id, stock=10)

    reconciliation = create_pending_reconciliation(
        db_session, tenant.id, part, actual=7,
    )

    assert reconciliation.status == "pending"
    assert reconciliation.expected_quantity == 10
    assert reconciliation.reviewed_by is None
    assert reconciliation.reviewed_at is None
    assert stock_of(part.id) == 10


def test_approving_reconciliation_sets_stock_and_records_reviewer(db_session):
    tenant = create_tenant(db_session)
    admin = create_user(db_session, tenant.id, role="customer_admin")
    part = create_part(db_session, tenant.id, stock=10)
    reconciliation = create_pending_reconciliation(
        db_session, tenant.id, part, actual=7,
    )

    reviewed = reconciliation_service.review_reconciliation(
        db=db_session,
        tenant_id=tenant.id,
        reconciliation_id=reconciliation.id,
        reviewer_id=admin.id,
        decision="approved",
    )

    assert reviewed.status == "approved"
    assert reviewed.reviewed_by == admin.id
    assert reviewed.reviewed_at is not None
    assert reviewed.expected_quantity == 10
    assert reviewed.actual_quantity == 7
    assert stock_of(part.id) == 7


def test_rejecting_reconciliation_leaves_stock_unchanged(db_session):
    tenant = create_tenant(db_session)
    admin = create_user(db_session, tenant.id, role="customer_admin")
    part = create_part(db_session, tenant.id, stock=10)
    reconciliation = create_pending_reconciliation(
        db_session, tenant.id, part, actual=7,
    )

    reviewed = reconciliation_service.review_reconciliation(
        db=db_session,
        tenant_id=tenant.id,
        reconciliation_id=reconciliation.id,
        reviewer_id=admin.id,
        decision="rejected",
    )

    assert reviewed.status == "rejected"
    assert reviewed.reviewed_by == admin.id
    assert reviewed.reviewed_at is not None
    assert stock_of(part.id) == 10


def test_creating_reconciliation_records_creator(db_session):
    tenant = create_tenant(db_session)
    admin = create_user(db_session, tenant.id, role="customer_admin")
    part = create_part(db_session, tenant.id, stock=10)

    reconciliation = create_pending_reconciliation(
        db_session, tenant.id, part, actual=7, user_id=admin.id,
    )

    assert reconciliation.created_by == admin.id
    assert reconciliation.reviewed_by is None


@pytest.mark.parametrize("decision", ["approved", "rejected"])
def test_review_keeps_creator_and_records_reviewer_separately(
    db_session, decision,
):
    tenant = create_tenant(db_session)
    counter = create_user(db_session, tenant.id, role="customer_admin")
    reviewer = create_user(db_session, tenant.id, role="customer_admin")
    part = create_part(db_session, tenant.id, stock=10)
    reconciliation = create_pending_reconciliation(
        db_session, tenant.id, part, actual=7, user_id=counter.id,
    )

    reviewed = reconciliation_service.review_reconciliation(
        db=db_session,
        tenant_id=tenant.id,
        reconciliation_id=reconciliation.id,
        reviewer_id=reviewer.id,
        decision=decision,
    )

    assert reviewed.created_by == counter.id
    assert reviewed.reviewed_by == reviewer.id


def create_legacy_reconciliation(db, tenant_id, part, actual):
    """A reconciliation registered before created_by was recorded."""
    reconciliation = ReconciliationDB(
        tenant_id=tenant_id,
        part_id=part.id,
        location_id=ensure_default_location(db, tenant_id).id,
        expected_quantity=part.stock_quantity,
        actual_quantity=actual,
        status="pending",
        created_by=None,
    )
    db.add(reconciliation)
    db.commit()
    return reconciliation


def test_legacy_reconciliation_without_creator_can_be_reviewed(db_session):
    tenant = create_tenant(db_session)
    admin = create_user(db_session, tenant.id, role="customer_admin")
    part = create_part(db_session, tenant.id, stock=10)
    legacy = create_legacy_reconciliation(db_session, tenant.id, part, 7)

    reviewed = reconciliation_service.review_reconciliation(
        db=db_session,
        tenant_id=tenant.id,
        reconciliation_id=legacy.id,
        reviewer_id=admin.id,
        decision="approved",
    )

    assert reviewed.status == "approved"
    assert reviewed.created_by is None
    assert reviewed.reviewed_by == admin.id
    assert stock_of(part.id) == 7


def test_reconciliation_cannot_be_reviewed_twice(db_session):
    tenant = create_tenant(db_session)
    admin = create_user(db_session, tenant.id, role="customer_admin")
    part = create_part(db_session, tenant.id, stock=10)
    reconciliation = create_pending_reconciliation(
        db_session, tenant.id, part, actual=7,
    )

    reconciliation_service.review_reconciliation(
        db=db_session,
        tenant_id=tenant.id,
        reconciliation_id=reconciliation.id,
        reviewer_id=admin.id,
        decision="rejected",
    )

    with pytest.raises(HTTPException) as error:
        reconciliation_service.review_reconciliation(
            db=db_session,
            tenant_id=tenant.id,
            reconciliation_id=reconciliation.id,
            reviewer_id=admin.id,
            decision="approved",
        )

    assert error.value.status_code == 409
    assert stock_of(part.id) == 10


def test_stale_reconciliation_cannot_be_approved(db_session):
    tenant = create_tenant(db_session)
    admin = create_user(db_session, tenant.id, role="customer_admin")
    part = create_part(db_session, tenant.id, stock=10)
    work_order = create_work_order(db_session, tenant.id)
    reconciliation = create_pending_reconciliation(
        db_session, tenant.id, part, actual=7,
    )

    # Stock changes after the count was recorded.
    stock_service.create_withdrawal(
        db=db_session,
        tenant_id=tenant.id,
        user_id=admin.id,
        data=withdrawal_data(part, work_order, quantity=1),
    )

    with pytest.raises(HTTPException) as error:
        reconciliation_service.review_reconciliation(
            db=db_session,
            tenant_id=tenant.id,
            reconciliation_id=reconciliation.id,
            reviewer_id=admin.id,
            decision="approved",
        )

    assert error.value.status_code == 409
    assert stock_of(part.id) == 9

    db_session.expire_all()
    still_pending = db_session.get(ReconciliationDB, reconciliation.id)
    assert still_pending.status == "pending"
    assert still_pending.reviewed_by is None


def test_reconciliation_from_other_tenant_cannot_be_reviewed(db_session):
    tenant_a = create_tenant(db_session, "A")
    tenant_b = create_tenant(db_session, "B")
    admin_b = create_user(db_session, tenant_b.id, role="customer_admin")
    part_a = create_part(db_session, tenant_a.id, stock=10)
    reconciliation_a = create_pending_reconciliation(
        db_session, tenant_a.id, part_a, actual=0,
    )

    with pytest.raises(HTTPException) as error:
        reconciliation_service.review_reconciliation(
            db=db_session,
            tenant_id=tenant_b.id,
            reconciliation_id=reconciliation_a.id,
            reviewer_id=admin_b.id,
            decision="approved",
        )

    assert error.value.status_code == 404
    assert stock_of(part_a.id) == 10


def test_reconciliation_for_other_tenants_part_is_rejected(db_session):
    tenant_a = create_tenant(db_session, "A")
    tenant_b = create_tenant(db_session, "B")
    part_a = create_part(db_session, tenant_a.id)

    with pytest.raises(HTTPException) as error:
        create_pending_reconciliation(db_session, tenant_b.id, part_a, actual=1)

    assert error.value.status_code == 404


def test_reconciliation_list_is_scoped_to_tenant(db_session):
    tenant_a = create_tenant(db_session, "A")
    tenant_b = create_tenant(db_session, "B")
    create_pending_reconciliation(
        db_session, tenant_a.id, create_part(db_session, tenant_a.id), actual=1,
    )

    assert reconciliation_service.get_reconciliations(db_session, tenant_b.id) == []
    assert len(reconciliation_service.get_reconciliations(db_session, tenant_a.id)) == 1


def test_reconciliation_waits_for_inflight_withdrawal(db_session):
    """expected_quantity must reflect a withdrawal that commits concurrently."""
    tenant = create_tenant(db_session)
    admin = create_user(db_session, tenant.id, role="customer_admin")
    reviewer = create_user(db_session, tenant.id, role="customer_admin")
    part = create_part(db_session, tenant.id, stock=10)
    tenant_id, part_id, admin_id, reviewer_id = tenant.id, part.id, admin.id, reviewer.id

    # An in-flight withdrawal: row locked, stock decremented, not committed.
    withdrawer = TestingSessionLocal()
    locked_part = withdrawer.scalar(
        select(PartDB).where(PartDB.id == part_id).with_for_update()
    )
    post_movement(withdrawer, locked_part, -3)
    withdrawer.flush()

    outcome = {}

    def reconcile():
        with TestingSessionLocal() as db:
            reconciliation = reconciliation_service.create_reconciliation(
                db=db,
                tenant_id=tenant_id,
                user_id=admin_id,
                data=schemas.ReconciliationCreate(
                    part_id=part_id,
                    actual_quantity=7,
                ),
            )
            outcome["id"] = reconciliation.id
            outcome["expected"] = reconciliation.expected_quantity

    worker = threading.Thread(target=reconcile)
    worker.start()
    worker.join(timeout=1.0)

    assert worker.is_alive(), "Reconciliation should block on the row lock"

    withdrawer.commit()
    withdrawer.close()
    worker.join(timeout=10)

    assert not worker.is_alive()
    assert outcome["expected"] == 7

    # The count is consistent with stock, so approval is not stale.
    with TestingSessionLocal() as db:
        reviewed = reconciliation_service.review_reconciliation(
            db=db,
            tenant_id=tenant_id,
            reconciliation_id=outcome["id"],
            reviewer_id=reviewer_id,
            decision="approved",
        )
        assert reviewed.status == "approved"

    assert stock_of(part_id) == 7


def test_withdrawal_waits_until_reconciliation_is_committed(
    db_session, monkeypatch,
):
    """The reconciliation keeps the part locked until it has committed."""
    import app.workshop.reconciliation_service as service_module

    tenant = create_tenant(db_session)
    user = create_user(db_session, tenant.id)
    part = create_part(db_session, tenant.id, stock=10)
    work_order = create_work_order(db_session, tenant.id)
    tenant_id, part_id = tenant.id, part.id
    user_id, work_order_id = user.id, work_order.id

    real_commit = service_module.commit
    about_to_commit = threading.Event()
    release = threading.Event()

    def paused_commit(db, *args, **kwargs):
        # Pause only the reconciliation thread, just before its commit.
        if threading.current_thread().name == "reconcile":
            about_to_commit.set()
            assert release.wait(timeout=10)
        return real_commit(db, *args, **kwargs)

    monkeypatch.setattr(service_module, "commit", paused_commit)

    outcome = {}

    def reconcile():
        with TestingSessionLocal() as db:
            reconciliation = reconciliation_service.create_reconciliation(
                db=db,
                tenant_id=tenant_id,
                user_id=user_id,
                data=schemas.ReconciliationCreate(
                    part_id=part_id,
                    actual_quantity=10,
                ),
            )
            outcome["expected"] = reconciliation.expected_quantity

    def withdraw():
        with TestingSessionLocal() as db:
            stock_service.create_withdrawal(
                db=db,
                tenant_id=tenant_id,
                user_id=user_id,
                data=schemas.PartWithdrawalCreate(
                    part_id=part_id,
                    work_order_id=work_order_id,
                    quantity=1,
                ),
            )
            outcome["withdrawn"] = True

    reconciler = threading.Thread(target=reconcile, name="reconcile")
    reconciler.start()
    assert about_to_commit.wait(timeout=10)

    withdrawer = threading.Thread(target=withdraw, name="withdraw")
    withdrawer.start()
    withdrawer.join(timeout=1.0)

    assert withdrawer.is_alive(), "Withdrawal should wait for the reconciliation"
    assert stock_of(part_id) == 10

    release.set()
    reconciler.join(timeout=10)
    withdrawer.join(timeout=10)

    assert not reconciler.is_alive() and not withdrawer.is_alive()
    assert outcome["expected"] == 10
    assert outcome["withdrawn"] is True
    assert stock_of(part_id) == 9


# -------------------------
# Permissions (API)
# -------------------------

@pytest.fixture
def workshop_tenant(client):
    with TestingSessionLocal() as db:
        tenant = create_tenant(db)
        users = {
            role: create_user(db, tenant.id, role=role.value)
            for role in (
                UserRole.CUSTOMER_ADMIN,
                UserRole.WAREHOUSE,
                UserRole.TECHNICIAN,
                UserRole.VIEWER,
            )
        }
        return tenant.id, {role: user.id for role, user in users.items()}


def act_as(client, role, tenant_id, user_id):
    client.app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        user_id=str(user_id),
        role=role,
        tenant_id=str(tenant_id) if tenant_id else None,
    )


READ_ENDPOINTS = [
    "/workshop/work-orders",
    "/workshop/parts",
    "/workshop/withdrawals",
    "/workshop/reconciliations",
    "/workshop/receipts",
    "/workshop/users",
]


def manage_requests():
    random_id = uuid.uuid4()
    return [
        ("/workshop/work-orders", {"order_number": "WO-1"}),
        ("/workshop/parts", {"article_number": "A-1", "name": "Filter"}),
        (
            "/workshop/reconciliations",
            {"part_id": str(random_id), "actual_quantity": 1},
        ),
        (
            f"/workshop/reconciliations/{random_id}/review",
            {"decision": "approved"},
        ),
        (
            "/workshop/receipts",
            {"part_id": str(random_id), "quantity": 1},
        ),
    ]


def withdrawal_request():
    return (
        "/workshop/withdrawals",
        {
            "part_id": str(uuid.uuid4()),
            "work_order_id": str(uuid.uuid4()),
            "quantity": 1,
        },
    )


@pytest.mark.parametrize(
    "role",
    [UserRole.CUSTOMER_ADMIN, UserRole.TECHNICIAN, UserRole.VIEWER],
)
def test_tenant_roles_can_read_workshop_data(client, workshop_tenant, role):
    tenant_id, users = workshop_tenant
    act_as(client, role, tenant_id, users[role])

    for path in READ_ENDPOINTS:
        assert client.get(path).status_code == 200, path


def test_viewer_cannot_modify_workshop_data(client, workshop_tenant):
    tenant_id, users = workshop_tenant
    act_as(client, UserRole.VIEWER, tenant_id, users[UserRole.VIEWER])

    for path, body in manage_requests() + [withdrawal_request()]:
        assert client.post(path, json=body).status_code == 403, path


def test_technician_can_register_withdrawals_only(client, workshop_tenant):
    tenant_id, users = workshop_tenant
    act_as(client, UserRole.TECHNICIAN, tenant_id, users[UserRole.TECHNICIAN])

    for path, body in manage_requests():
        assert client.post(path, json=body).status_code == 403, path

    path, body = withdrawal_request()
    # Permission granted; the random part does not exist in this tenant.
    assert client.post(path, json=body).status_code == 404


def test_customer_admin_can_manage_workshop(client, workshop_tenant):
    tenant_id, users = workshop_tenant
    act_as(
        client,
        UserRole.CUSTOMER_ADMIN,
        tenant_id,
        users[UserRole.CUSTOMER_ADMIN],
    )

    assert client.post(
        "/workshop/work-orders", json={"order_number": "WO-1"},
    ).status_code == 201

    part = client.post(
        "/workshop/parts",
        json={"article_number": "A-1", "name": "Filter", "initial_stock": 4},
    )
    assert part.status_code == 201

    # Counted by the warehouse, approved by the administrator.
    act_as(client, UserRole.WAREHOUSE, tenant_id, users[UserRole.WAREHOUSE])
    reconciliation = client.post(
        "/workshop/reconciliations",
        json={"part_id": part.json()["id"], "actual_quantity": 3},
    )
    assert reconciliation.status_code == 201
    assert reconciliation.json()["status"] == "pending"
    assert reconciliation.json()["created_by"] == str(users[UserRole.WAREHOUSE])

    act_as(client, UserRole.CUSTOMER_ADMIN, tenant_id, users[UserRole.CUSTOMER_ADMIN])
    reviewed = client.post(
        f"/workshop/reconciliations/{reconciliation.json()['id']}/review",
        json={"decision": "approved"},
    )
    assert reviewed.status_code == 200
    assert reviewed.json()["status"] == "approved"
    assert reviewed.json()["reviewed_by"] == str(users[UserRole.CUSTOMER_ADMIN])
    assert reviewed.json()["reviewed_at"] is not None

    parts = client.get("/workshop/parts").json()
    assert parts[0]["stock_quantity"] == 3


def test_api_sets_creator_from_logged_in_user_only(client, workshop_tenant):
    """A created_by in the request body must not override the creator."""
    tenant_id, users = workshop_tenant
    admin_id = users[UserRole.CUSTOMER_ADMIN]
    other_id = users[UserRole.TECHNICIAN]
    act_as(client, UserRole.CUSTOMER_ADMIN, tenant_id, admin_id)

    part = client.post(
        "/workshop/parts",
        json={"article_number": "A-1", "name": "Filter", "initial_stock": 4},
    ).json()

    response = client.post(
        "/workshop/reconciliations",
        json={
            "part_id": part["id"],
            "actual_quantity": 3,
            "created_by": str(other_id),
        },
    )

    assert response.status_code == 201
    assert response.json()["created_by"] == str(admin_id)


def test_api_shows_creator_and_reviewer_of_reconciliation(
    client, workshop_tenant,
):
    tenant_id, users = workshop_tenant
    counter_id = users[UserRole.CUSTOMER_ADMIN]
    with TestingSessionLocal() as db:
        reviewer_id = create_user(db, tenant_id, role="customer_admin").id

    act_as(client, UserRole.CUSTOMER_ADMIN, tenant_id, counter_id)
    part = client.post(
        "/workshop/parts",
        json={"article_number": "A-1", "name": "Filter", "initial_stock": 4},
    ).json()
    created = client.post(
        "/workshop/reconciliations",
        json={"part_id": part["id"], "actual_quantity": 3},
    ).json()

    act_as(client, UserRole.CUSTOMER_ADMIN, tenant_id, reviewer_id)
    reviewed = client.post(
        f"/workshop/reconciliations/{created['id']}/review",
        json={"decision": "rejected"},
    )
    assert reviewed.status_code == 200

    act_as(client, UserRole.VIEWER, tenant_id, users[UserRole.VIEWER])
    [listed] = client.get("/workshop/reconciliations").json()

    assert listed["created_by"] == str(counter_id)
    assert listed["reviewed_by"] == str(reviewer_id)


def test_api_lists_legacy_reconciliation_with_null_creator(
    client, workshop_tenant,
):
    tenant_id, users = workshop_tenant
    with TestingSessionLocal() as db:
        part = create_part(db, tenant_id, stock=5)
        create_legacy_reconciliation(db, tenant_id, part, 5)

    act_as(client, UserRole.VIEWER, tenant_id, users[UserRole.VIEWER])
    [listed] = client.get("/workshop/reconciliations").json()

    assert listed["created_by"] is None
    assert listed["reviewed_by"] is None


def test_duplicate_part_via_api_returns_409(client, workshop_tenant):
    tenant_id, users = workshop_tenant
    act_as(
        client,
        UserRole.CUSTOMER_ADMIN,
        tenant_id,
        users[UserRole.CUSTOMER_ADMIN],
    )
    body = {"article_number": "A-1", "name": "Filter"}

    assert client.post("/workshop/parts", json=body).status_code == 201
    assert client.post("/workshop/parts", json=body).status_code == 409


def test_review_rejects_invalid_decision(client, workshop_tenant):
    tenant_id, users = workshop_tenant
    act_as(
        client,
        UserRole.CUSTOMER_ADMIN,
        tenant_id,
        users[UserRole.CUSTOMER_ADMIN],
    )

    response = client.post(
        f"/workshop/reconciliations/{uuid.uuid4()}/review",
        json={"decision": "maybe"},
    )

    assert response.status_code == 422


def test_platform_admin_is_denied_workshop_access(client):
    act_as(client, UserRole.PLATFORM_ADMIN, None, uuid.uuid4())

    for path in READ_ENDPOINTS:
        assert client.get(path).status_code == 403, path

    for path, body in manage_requests() + [withdrawal_request()]:
        assert client.post(path, json=body).status_code == 403, path


def test_platform_admin_with_tenant_is_still_denied(client, workshop_tenant):
    """Defense in depth: even a misconfigured admin bound to a tenant."""
    tenant_id, _ = workshop_tenant
    act_as(client, UserRole.PLATFORM_ADMIN, tenant_id, uuid.uuid4())

    assert client.get("/workshop/parts").status_code == 403


def test_user_without_tenant_is_denied(client):
    act_as(client, UserRole.TECHNICIAN, None, uuid.uuid4())

    assert client.get("/workshop/parts").status_code == 403


# -------------------------
# User identities (GET /workshop/users)
# -------------------------

def identities(db, tenant_id):
    return {
        row.id: row.email
        for row in registry_service.get_user_identities(db=db, tenant_id=tenant_id)
    }


def test_user_identities_are_empty_without_workshop_records(db_session):
    tenant = create_tenant(db_session)
    create_user(db_session, tenant.id)

    assert identities(db_session, tenant.id) == {}


def test_user_identities_include_only_users_referenced_in_records(db_session):
    tenant = create_tenant(db_session)
    admin = create_user(db_session, tenant.id, role="customer_admin")
    technician = create_user(db_session, tenant.id)
    reviewer = create_user(db_session, tenant.id, role="customer_admin")
    bystander = create_user(db_session, tenant.id, role="viewer")

    # Part number history: created_by on the primary number.
    part = parts_service.create_part(
        db=db_session,
        tenant_id=tenant.id,
        data=schemas.PartCreate(article_number="ID-1", name="Filter", initial_stock=5),
        created_by=admin.id,
    )
    work_order = create_work_order(db_session, tenant.id)
    stock_service.create_withdrawal(
        db=db_session,
        tenant_id=tenant.id,
        user_id=technician.id,
        data=withdrawal_data(part, work_order),
    )
    reconciliation = reconciliation_service.create_reconciliation(
        db=db_session,
        tenant_id=tenant.id,
        user_id=admin.id,
        data=schemas.ReconciliationCreate(part_id=part.id, actual_quantity=4),
    )
    reconciliation_service.review_reconciliation(
        db=db_session,
        tenant_id=tenant.id,
        reconciliation_id=reconciliation.id,
        reviewer_id=reviewer.id,
        decision="approved",
    )

    result = identities(db_session, tenant.id)

    assert result == {
        admin.id: admin.email,
        technician.id: technician.email,
        reviewer.id: reviewer.email,
    }
    assert bystander.id not in result


def test_user_identities_include_retired_by(db_session):
    tenant = create_tenant(db_session)
    creator = create_user(db_session, tenant.id, role="customer_admin")
    retirer = create_user(db_session, tenant.id, role="customer_admin")
    part = parts_service.create_part(
        db=db_session,
        tenant_id=tenant.id,
        data=schemas.PartCreate(article_number="RB-1", name="Filter"),
        created_by=creator.id,
    )
    alias = parts_service.add_alias(
        db=db_session,
        tenant_id=tenant.id,
        part_id=part.id,
        user_id=creator.id,
        data=schemas.PartAliasCreate(number="RB-1-ALIAS"),
    )
    parts_service.retire_alias(
        db=db_session,
        tenant_id=tenant.id,
        part_id=part.id,
        number_id=alias.id,
        user_id=retirer.id,
    )

    assert set(identities(db_session, tenant.id)) == {creator.id, retirer.id}


def test_user_identities_include_reconciliation_creator(db_session):
    """A user who has only registered a count must still get a name."""
    tenant = create_tenant(db_session)
    counter = create_user(db_session, tenant.id, role="customer_admin")
    part = create_part(db_session, tenant.id, stock=10)
    create_pending_reconciliation(
        db_session, tenant.id, part, actual=7, user_id=counter.id,
    )

    assert identities(db_session, tenant.id) == {counter.id: counter.email}


def test_user_identities_skip_legacy_reconciliation_without_creator(db_session):
    tenant = create_tenant(db_session)
    part = create_part(db_session, tenant.id, stock=10)
    create_legacy_reconciliation(db_session, tenant.id, part, 7)

    assert identities(db_session, tenant.id) == {}


def test_reconciliation_creator_is_isolated_per_tenant(client):
    """Each tenant sees only its own reconciliations and their creators."""
    with TestingSessionLocal() as db:
        tenant_a = create_tenant(db, "A")
        tenant_b = create_tenant(db, "B")
        admin_a = create_user(db, tenant_a.id, role="customer_admin")
        admin_b = create_user(db, tenant_b.id, role="customer_admin")
        part_a = create_part(db, tenant_a.id)
        part_b = create_part(db, tenant_b.id)
        ids = {
            tenant.id: (admin.id, part.id)
            for tenant, admin, part in (
                (tenant_a, admin_a, part_a),
                (tenant_b, admin_b, part_b),
            )
        }
        emails = {admin_a.id: admin_a.email, admin_b.id: admin_b.email}

    for tenant_id, (admin_id, part_id) in ids.items():
        act_as(client, UserRole.CUSTOMER_ADMIN, tenant_id, admin_id)
        response = client.post(
            "/workshop/reconciliations",
            json={"part_id": str(part_id), "actual_quantity": 1},
        )
        assert response.status_code == 201

    for tenant_id, (admin_id, _) in ids.items():
        act_as(client, UserRole.CUSTOMER_ADMIN, tenant_id, admin_id)

        listed = client.get("/workshop/reconciliations").json()
        assert [row["created_by"] for row in listed] == [str(admin_id)]

        users = client.get("/workshop/users").json()
        assert users == [{"id": str(admin_id), "email": emails[admin_id]}]


def test_user_identities_are_isolated_per_tenant(db_session):
    tenant_a = create_tenant(db_session, "A")
    tenant_b = create_tenant(db_session, "B")
    user_a = create_user(db_session, tenant_a.id)
    user_b = create_user(db_session, tenant_b.id)

    for tenant, user in ((tenant_a, user_a), (tenant_b, user_b)):
        part = create_part(db_session, tenant.id)
        work_order = create_work_order(db_session, tenant.id)
        stock_service.create_withdrawal(
            db=db_session,
            tenant_id=tenant.id,
            user_id=user.id,
            data=withdrawal_data(part, work_order),
        )

    assert identities(db_session, tenant_a.id) == {user_a.id: user_a.email}
    assert identities(db_session, tenant_b.id) == {user_b.id: user_b.email}


def test_user_identities_skip_referenced_users_outside_the_tenant(db_session):
    """A record that references a user of another tenant, or a user without
    a tenant, must not reveal that user's email (shown as unknown instead)."""
    tenant = create_tenant(db_session, "A")
    other_tenant = create_tenant(db_session, "B")
    outsider = create_user(db_session, other_tenant.id)
    tenantless = create_user(db_session, None)
    part = create_part(db_session, tenant.id, stock=10)
    work_order = create_work_order(db_session, tenant.id)

    for user in (outsider, tenantless):
        db_session.add(PartWithdrawalDB(
            tenant_id=tenant.id,
            part_id=part.id,
            work_order_id=work_order.id,
            user_id=user.id,
            quantity=1,
            location_id=ensure_default_location(db_session, tenant.id).id,
        ))
    db_session.commit()

    assert identities(db_session, tenant.id) == {}


def test_user_identities_endpoint_returns_only_id_and_email(client, workshop_tenant):
    tenant_id, users = workshop_tenant
    technician_id = users[UserRole.TECHNICIAN]
    with TestingSessionLocal() as db:
        part = create_part(db, tenant_id)
        work_order = create_work_order(db, tenant_id)
        stock_service.create_withdrawal(
            db=db,
            tenant_id=tenant_id,
            user_id=technician_id,
            data=withdrawal_data(part, work_order),
        )
        email = db.get(UserDB, technician_id).email

    act_as(client, UserRole.VIEWER, tenant_id, users[UserRole.VIEWER])
    response = client.get("/workshop/users")

    assert response.status_code == 200
    assert response.json() == [{"id": str(technician_id), "email": email}]


# -------------------------
# Stock receipts
# -------------------------

def key_header(key=None):
    return {"Idempotency-Key": str(key or uuid.uuid4())}


def receipt_data(part, quantity=5, reference=None):
    return schemas.StockReceiptCreate(
        part_id=part.id,
        quantity=quantity,
        reference=reference,
    )


def test_receipt_increases_stock_and_records_who_and_when(db_session):
    tenant = create_tenant(db_session)
    admin = create_user(db_session, tenant.id, role="customer_admin")
    part = create_part(db_session, tenant.id, stock=3)

    receipt, created = stock_service.create_receipt(
        db=db_session,
        tenant_id=tenant.id,
        user_id=admin.id,
        idempotency_key=uuid.uuid4(),
        data=receipt_data(part, quantity=5, reference="FS-1001"),
    )

    assert receipt.part_id == part.id
    assert receipt.user_id == admin.id
    assert receipt.quantity == 5
    assert receipt.reference == "FS-1001"
    assert receipt.created_at is not None
    assert created is True
    assert stock_of(part.id) == 8


def test_receipt_reference_is_trimmed_and_blank_is_none():
    part_id = uuid.uuid4()

    trimmed = schemas.StockReceiptCreate(
        part_id=part_id, quantity=1, reference="  PO-77  ",
    )
    blank = schemas.StockReceiptCreate(
        part_id=part_id, quantity=1, reference="   ",
    )

    assert trimmed.reference == "PO-77"
    assert blank.reference is None


@pytest.mark.parametrize(
    "body",
    [
        {"quantity": 0},
        {"quantity": -1},
        {"quantity": 2**31},
        {"quantity": 1, "reference": "x" * 101},
    ],
)
def test_invalid_receipt_is_rejected_by_schema(body):
    with pytest.raises(ValueError):
        schemas.StockReceiptCreate(part_id=uuid.uuid4(), **body)


def test_receipt_for_other_tenants_part_is_rejected(db_session):
    tenant_a = create_tenant(db_session, "A")
    tenant_b = create_tenant(db_session, "B")
    admin_b = create_user(db_session, tenant_b.id, role="customer_admin")
    part_a = create_part(db_session, tenant_a.id, stock=3)

    with pytest.raises(HTTPException) as error:
        stock_service.create_receipt(
            db=db_session,
            tenant_id=tenant_b.id,
            user_id=admin_b.id,
            idempotency_key=uuid.uuid4(),
            data=receipt_data(part_a),
        )

    assert error.value.status_code == 404
    assert stock_of(part_a.id) == 3


def test_receipt_list_is_scoped_to_tenant(db_session):
    tenant_a = create_tenant(db_session, "A")
    tenant_b = create_tenant(db_session, "B")
    admin_a = create_user(db_session, tenant_a.id, role="customer_admin")
    part_a = create_part(db_session, tenant_a.id)
    stock_service.create_receipt(
        db=db_session,
        tenant_id=tenant_a.id,
        user_id=admin_a.id,
        idempotency_key=uuid.uuid4(),
        data=receipt_data(part_a),
    )

    assert len(stock_service.get_receipts(db_session, tenant_a.id)) == 1
    assert stock_service.get_receipts(db_session, tenant_b.id) == []


def test_receipt_that_would_overflow_stock_is_rejected(db_session):
    tenant = create_tenant(db_session)
    admin = create_user(db_session, tenant.id, role="customer_admin")
    part = create_part(db_session, tenant.id, stock=schemas.MAX_QUANTITY - 1)

    with pytest.raises(HTTPException) as error:
        stock_service.create_receipt(
            db=db_session,
            tenant_id=tenant.id,
            user_id=admin.id,
            idempotency_key=uuid.uuid4(),
            data=receipt_data(part, quantity=2),
        )

    assert error.value.status_code == 409
    assert stock_of(part.id) == schemas.MAX_QUANTITY - 1
    assert stock_service.get_receipts(db_session, tenant.id) == []


def test_database_rejects_invalid_receipt_rows(db_session):
    tenant = create_tenant(db_session)
    user = create_user(db_session, tenant.id)
    part = create_part(db_session, tenant.id)

    cases = (
        ({"quantity": 0}, "ck_stock_receipts_quantity_positive"),
        ({"quantity": 1, "reference": " x "}, "ck_stock_receipts_reference_trimmed"),
    )
    for values, constraint in cases:
        db_session.add(StockReceiptDB(
            tenant_id=tenant.id,
            part_id=part.id,
            user_id=user.id,
            idempotency_key=uuid.uuid4(),
            location_id=ensure_default_location(db_session, tenant.id).id,
            **values,
        ))
        with pytest.raises(IntegrityError) as error:
            db_session.commit()
        # The intended constraint, not e.g. a missing NOT NULL value.
        assert error.value.orig.diag.constraint_name == constraint
        db_session.rollback()


def test_database_rejects_cross_tenant_receipt(db_session):
    tenant_a = create_tenant(db_session, "A")
    tenant_b = create_tenant(db_session, "B")
    user_b = create_user(db_session, tenant_b.id)
    part_a = create_part(db_session, tenant_a.id)

    db_session.add(StockReceiptDB(
        tenant_id=tenant_b.id,
        part_id=part_a.id,
        user_id=user_b.id,
        quantity=1,
        idempotency_key=uuid.uuid4(),
        location_id=ensure_default_location(db_session, tenant_b.id).id,
    ))

    with pytest.raises(IntegrityError) as error:
        db_session.commit()
    assert error.value.orig.diag.constraint_name == (
        "fk_stock_receipts_part_same_tenant"
    )


def test_receipt_makes_pending_reconciliation_stale(db_session):
    """A count registered before a receipt no longer matches the stock."""
    tenant = create_tenant(db_session)
    admin = create_user(db_session, tenant.id, role="customer_admin")
    part = create_part(db_session, tenant.id, stock=10)
    reconciliation = create_pending_reconciliation(
        db_session, tenant.id, part, actual=9, user_id=admin.id,
    )
    stock_service.create_receipt(
        db=db_session,
        tenant_id=tenant.id,
        user_id=admin.id,
        idempotency_key=uuid.uuid4(),
        data=receipt_data(part, quantity=5),
    )

    with pytest.raises(HTTPException) as error:
        reconciliation_service.review_reconciliation(
            db=db_session,
            tenant_id=tenant.id,
            reconciliation_id=reconciliation.id,
            reviewer_id=admin.id,
            decision="approved",
        )

    assert error.value.status_code == 409
    assert stock_of(part.id) == 15


def test_receipt_waits_for_inflight_withdrawal(db_session):
    """A receipt must not overwrite a concurrent stock change."""
    tenant = create_tenant(db_session)
    admin = create_user(db_session, tenant.id, role="customer_admin")
    part = create_part(db_session, tenant.id, stock=10)
    tenant_id, part_id, admin_id = tenant.id, part.id, admin.id

    # An in-flight withdrawal: row locked, stock decremented, not committed.
    withdrawer = TestingSessionLocal()
    locked_part = withdrawer.scalar(
        select(PartDB).where(PartDB.id == part_id).with_for_update()
    )
    post_movement(withdrawer, locked_part, -3)
    withdrawer.flush()

    def receive():
        with TestingSessionLocal() as db:
            stock_service.create_receipt(
                db=db,
                tenant_id=tenant_id,
                user_id=admin_id,
                idempotency_key=uuid.uuid4(),
                data=schemas.StockReceiptCreate(part_id=part_id, quantity=5),
            )

    worker = threading.Thread(target=receive)
    worker.start()
    worker.join(timeout=1.0)

    assert worker.is_alive(), "Receipt should block on the row lock"

    withdrawer.commit()
    withdrawer.close()
    worker.join(timeout=10)

    assert not worker.is_alive()
    assert stock_of(part_id) == 12


def test_user_identities_include_receipt_user(db_session):
    tenant = create_tenant(db_session)
    receiver = create_user(db_session, tenant.id, role="customer_admin")
    part = create_part(db_session, tenant.id)
    stock_service.create_receipt(
        db=db_session,
        tenant_id=tenant.id,
        user_id=receiver.id,
        idempotency_key=uuid.uuid4(),
        data=receipt_data(part),
    )

    assert identities(db_session, tenant.id) == {receiver.id: receiver.email}


def test_customer_admin_can_register_receipt_via_api(client, workshop_tenant):
    tenant_id, users = workshop_tenant
    admin_id = users[UserRole.CUSTOMER_ADMIN]
    act_as(client, UserRole.CUSTOMER_ADMIN, tenant_id, admin_id)
    part = client.post(
        "/workshop/parts",
        json={"article_number": "A-1", "name": "Filter", "initial_stock": 2},
    ).json()

    response = client.post(
        "/workshop/receipts",
        headers=key_header(),
        json={"part_id": part["id"], "quantity": 4, "reference": " FS-9 "},
    )

    assert response.status_code == 201
    body = response.json()
    assert body["user_id"] == str(admin_id)
    assert body["quantity"] == 4
    assert body["reference"] == "FS-9"
    assert set(body) == {
        "id", "part_id", "user_id", "quantity", "reference", "work_order_id",
        "location_id", "lots", "created_at", "purchase_order_line_id",
    }
    assert body["lots"] == []
    assert client.get("/workshop/parts").json()[0]["stock_quantity"] == 6

    act_as(client, UserRole.VIEWER, tenant_id, users[UserRole.VIEWER])
    [listed] = client.get("/workshop/receipts").json()
    assert listed["id"] == body["id"]


def test_api_sets_receipt_user_from_logged_in_user_only(client, workshop_tenant):
    """A user_id in the request body must not override the receiver."""
    tenant_id, users = workshop_tenant
    admin_id = users[UserRole.CUSTOMER_ADMIN]
    act_as(client, UserRole.CUSTOMER_ADMIN, tenant_id, admin_id)
    part = client.post(
        "/workshop/parts", json={"article_number": "A-1", "name": "Filter"},
    ).json()

    response = client.post(
        "/workshop/receipts",
        headers=key_header(),
        json={
            "part_id": part["id"],
            "quantity": 1,
            "user_id": str(users[UserRole.TECHNICIAN]),
        },
    )

    assert response.status_code == 201
    assert response.json()["user_id"] == str(admin_id)


@pytest.mark.parametrize(
    "body",
    [
        {"quantity": 0},
        {"quantity": -5},
        {"quantity": 2**31},
        {"quantity": 1, "reference": "x" * 101},
    ],
)
def test_invalid_receipt_via_api_returns_422(client, workshop_tenant, body):
    tenant_id, users = workshop_tenant
    act_as(
        client,
        UserRole.CUSTOMER_ADMIN,
        tenant_id,
        users[UserRole.CUSTOMER_ADMIN],
    )
    part = client.post(
        "/workshop/parts",
        json={"article_number": "A-1", "name": "Filter", "initial_stock": 3},
    ).json()

    response = client.post(
        "/workshop/receipts",
        headers=key_header(),
        json={"part_id": part["id"], **body},
    )

    assert response.status_code == 422
    assert client.get("/workshop/parts").json()[0]["stock_quantity"] == 3
    assert client.get("/workshop/receipts").json() == []


# -------------------------
# Stock receipts: idempotency (no double registration)
# -------------------------

def receipt_count(tenant_id):
    with TestingSessionLocal() as db:
        return len(stock_service.get_receipts(db, tenant_id))


def admin_with_part(client, workshop_tenant, stock=2):
    tenant_id, users = workshop_tenant
    act_as(
        client, UserRole.CUSTOMER_ADMIN, tenant_id, users[UserRole.CUSTOMER_ADMIN],
    )
    part = client.post(
        "/workshop/parts",
        json={"article_number": "A-1", "name": "Filter", "initial_stock": stock},
    ).json()
    return tenant_id, users, part


def test_same_receipt_request_twice_registers_once(client, workshop_tenant):
    """A retry with the same key (e.g. after a lost response) is a replay."""
    tenant_id, _, part = admin_with_part(client, workshop_tenant, stock=2)
    headers = key_header()
    body = {"part_id": part["id"], "quantity": 5, "reference": "FS-1"}

    first = client.post("/workshop/receipts", headers=headers, json=body)
    second = client.post("/workshop/receipts", headers=headers, json=body)

    assert first.status_code == 201
    assert "Idempotent-Replayed" not in first.headers
    assert second.status_code == 200
    assert second.headers["Idempotent-Replayed"] == "true"
    assert second.json() == first.json()
    assert receipt_count(tenant_id) == 1
    assert client.get("/workshop/parts").json()[0]["stock_quantity"] == 7


def test_concurrent_identical_receipts_register_once(db_session):
    """Two identical requests at the same time: one receipt, stock once."""
    tenant = create_tenant(db_session)
    admin = create_user(db_session, tenant.id, role="customer_admin")
    part = create_part(db_session, tenant.id, stock=10)
    tenant_id, part_id, admin_id = tenant.id, part.id, admin.id
    key = uuid.uuid4()
    barrier = threading.Barrier(2)
    results = []

    def receive():
        with TestingSessionLocal() as db:
            barrier.wait()
            receipt, created = stock_service.create_receipt(
                db=db,
                tenant_id=tenant_id,
                user_id=admin_id,
                idempotency_key=key,
                data=schemas.StockReceiptCreate(part_id=part_id, quantity=5),
            )
            results.append((receipt.id, created))

    workers = [threading.Thread(target=receive) for _ in range(2)]
    for worker in workers:
        worker.start()
    for worker in workers:
        worker.join(timeout=10)

    assert len(results) == 2
    assert results[0][0] == results[1][0]
    assert sorted(created for _, created in results) == [False, True]
    assert receipt_count(tenant_id) == 1
    assert stock_of(part_id) == 15


def test_concurrent_key_reuse_for_other_parts_is_caught_by_constraint(
    db_session,
):
    """Requests for different parts are not serialized by the part lock;
    the unique constraint must still allow only one receipt per key."""
    tenant = create_tenant(db_session)
    admin = create_user(db_session, tenant.id, role="customer_admin")
    part_a = create_part(db_session, tenant.id, stock=10)
    part_b = create_part(db_session, tenant.id, stock=10)
    tenant_id, admin_id = tenant.id, admin.id
    part_ids = (part_a.id, part_b.id)
    key = uuid.uuid4()
    barrier = threading.Barrier(2)
    outcomes = []

    def receive(part_id):
        with TestingSessionLocal() as db:
            barrier.wait()
            try:
                stock_service.create_receipt(
                    db=db,
                    tenant_id=tenant_id,
                    user_id=admin_id,
                    idempotency_key=key,
                    data=schemas.StockReceiptCreate(part_id=part_id, quantity=5),
                )
                outcomes.append("created")
            except HTTPException as error:
                outcomes.append(error.status_code)

    workers = [threading.Thread(target=receive, args=(pid,)) for pid in part_ids]
    for worker in workers:
        worker.start()
    for worker in workers:
        worker.join(timeout=10)

    assert sorted(outcomes, key=str) == [409, "created"]
    assert receipt_count(tenant_id) == 1
    assert sorted(stock_of(pid) for pid in part_ids) == [10, 15]


def test_separate_receipts_with_same_content_are_both_registered(
    client, workshop_tenant,
):
    """Same part, quantity and reference, but two real deliveries."""
    tenant_id, _, part = admin_with_part(client, workshop_tenant, stock=0)
    body = {"part_id": part["id"], "quantity": 4, "reference": "FS-7"}

    first = client.post("/workshop/receipts", headers=key_header(), json=body)
    second = client.post("/workshop/receipts", headers=key_header(), json=body)

    assert (first.status_code, second.status_code) == (201, 201)
    assert first.json()["id"] != second.json()["id"]
    assert receipt_count(tenant_id) == 2
    assert client.get("/workshop/parts").json()[0]["stock_quantity"] == 8


@pytest.mark.parametrize(
    "change",
    [
        {"quantity": 6},
        {"reference": "FS-OTHER"},
        {"reference": None},
    ],
)
def test_key_reused_for_different_receipt_returns_409(
    client, workshop_tenant, change,
):
    tenant_id, _, part = admin_with_part(client, workshop_tenant, stock=2)
    headers = key_header()
    body = {"part_id": part["id"], "quantity": 5, "reference": "FS-1"}
    assert client.post("/workshop/receipts", headers=headers, json=body).status_code == 201

    response = client.post(
        "/workshop/receipts", headers=headers, json={**body, **change},
    )

    assert response.status_code == 409
    assert response.json()["detail"] == (
        "Idempotency-Key has already been used for a different receipt"
    )
    assert receipt_count(tenant_id) == 1
    assert client.get("/workshop/parts").json()[0]["stock_quantity"] == 7


def test_key_reused_for_another_part_returns_409(client, workshop_tenant):
    tenant_id, _, part = admin_with_part(client, workshop_tenant, stock=2)
    other = client.post(
        "/workshop/parts", json={"article_number": "B-1", "name": "Other"},
    ).json()
    headers = key_header()
    client.post(
        "/workshop/receipts", headers=headers,
        json={"part_id": part["id"], "quantity": 1},
    )

    response = client.post(
        "/workshop/receipts", headers=headers,
        json={"part_id": other["id"], "quantity": 1},
    )

    assert response.status_code == 409
    assert receipt_count(tenant_id) == 1


def test_key_reused_by_another_user_returns_409(client, workshop_tenant):
    """A replay must not report another user's receipt as one's own."""
    tenant_id, users, part = admin_with_part(client, workshop_tenant, stock=2)
    with TestingSessionLocal() as db:
        other_admin = create_user(db, tenant_id, role="customer_admin").id
    headers = key_header()
    body = {"part_id": part["id"], "quantity": 1}
    client.post("/workshop/receipts", headers=headers, json=body)

    act_as(client, UserRole.CUSTOMER_ADMIN, tenant_id, other_admin)
    response = client.post("/workshop/receipts", headers=headers, json=body)

    assert response.status_code == 409
    assert receipt_count(tenant_id) == 1


@pytest.mark.parametrize(
    "headers",
    [
        {},
        {"Idempotency-Key": ""},
        {"Idempotency-Key": "not-a-uuid"},
        {"Idempotency-Key": "12345"},
    ],
)
def test_missing_or_invalid_idempotency_key_returns_422(
    client, workshop_tenant, headers,
):
    tenant_id, _, part = admin_with_part(client, workshop_tenant, stock=2)

    response = client.post(
        "/workshop/receipts",
        headers=headers,
        json={"part_id": part["id"], "quantity": 1},
    )

    assert response.status_code == 422
    assert receipt_count(tenant_id) == 0
    assert client.get("/workshop/parts").json()[0]["stock_quantity"] == 2


def test_same_key_in_another_tenant_is_an_independent_receipt(client):
    """Keys are scoped per tenant: reuse elsewhere neither replays nor leaks
    the other tenant's receipt."""
    key = key_header()
    created = {}
    with TestingSessionLocal() as db:
        setup = []
        for name in ("A", "B"):
            tenant = create_tenant(db, name)
            admin = create_user(db, tenant.id, role="customer_admin")
            part = create_part(db, tenant.id, stock=1)
            setup.append((tenant.id, admin.id, part.id))

    for tenant_id, admin_id, part_id in setup:
        act_as(client, UserRole.CUSTOMER_ADMIN, tenant_id, admin_id)
        response = client.post(
            "/workshop/receipts", headers=key,
            json={"part_id": str(part_id), "quantity": 3},
        )
        assert response.status_code == 201
        created[tenant_id] = response.json()

    (tenant_a, _, part_a), (tenant_b, _, part_b) = setup
    assert created[tenant_a]["id"] != created[tenant_b]["id"]
    assert created[tenant_b]["part_id"] == str(part_b)
    assert receipt_count(tenant_a) == 1
    assert receipt_count(tenant_b) == 1
    assert stock_of(part_a) == 4
    assert stock_of(part_b) == 4


def test_key_for_other_tenants_part_returns_404_without_side_effects(
    client, workshop_tenant,
):
    tenant_id, users = workshop_tenant
    with TestingSessionLocal() as db:
        other_tenant_id = create_tenant(db, "Other").id
        foreign_part = create_part(db, other_tenant_id, stock=1).id
    act_as(
        client, UserRole.CUSTOMER_ADMIN, tenant_id, users[UserRole.CUSTOMER_ADMIN],
    )

    response = client.post(
        "/workshop/receipts", headers=key_header(),
        json={"part_id": str(foreign_part), "quantity": 1},
    )

    assert response.status_code == 404
    assert receipt_count(tenant_id) == 0
    assert receipt_count(other_tenant_id) == 0
    assert stock_of(foreign_part) == 1


@pytest.mark.parametrize("role", [UserRole.TECHNICIAN, UserRole.VIEWER])
def test_roles_without_manage_cannot_register_receipts_even_with_key(
    client, workshop_tenant, role,
):
    tenant_id, users = workshop_tenant
    act_as(client, role, tenant_id, users[role])

    response = client.post(
        "/workshop/receipts", headers=key_header(),
        json={"part_id": str(uuid.uuid4()), "quantity": 1},
    )

    assert response.status_code == 403


def test_database_rejects_duplicate_idempotency_key_in_tenant(db_session):
    tenant = create_tenant(db_session)
    user = create_user(db_session, tenant.id)
    part = create_part(db_session, tenant.id)
    key = uuid.uuid4()

    db_session.add(StockReceiptDB(
        tenant_id=tenant.id, part_id=part.id, user_id=user.id,
        quantity=1, idempotency_key=key,
        location_id=ensure_default_location(db_session, tenant.id).id,
    ))
    db_session.commit()

    db_session.add(StockReceiptDB(
        tenant_id=tenant.id, part_id=part.id, user_id=user.id,
        quantity=1, idempotency_key=key,
        location_id=ensure_default_location(db_session, tenant.id).id,
    ))
    with pytest.raises(IntegrityError) as error:
        db_session.commit()
    assert error.value.orig.diag.constraint_name == (
        "uq_stock_receipts_tenant_idempotency_key"
    )


@pytest.mark.parametrize("same_content", [True, False])
def test_key_race_resolved_by_unique_constraint(
    db_session, monkeypatch, same_content,
):
    """Deterministically take the path where the pre-check misses a receipt
    committed concurrently and the insert hits the unique constraint."""
    import app.workshop.stock_service as service_module

    tenant = create_tenant(db_session)
    admin = create_user(db_session, tenant.id, role="customer_admin")
    part = create_part(db_session, tenant.id, stock=10)
    key = uuid.uuid4()
    original, _ = stock_service.create_receipt(
        db=db_session,
        tenant_id=tenant.id,
        user_id=admin.id,
        idempotency_key=key,
        data=receipt_data(part, quantity=5),
    )

    real_lookup = service_module._receipt_by_key
    calls = []

    def lookup_missing_first(*args, **kwargs):
        calls.append(1)
        return None if len(calls) == 1 else real_lookup(*args, **kwargs)

    monkeypatch.setattr(service_module, "_receipt_by_key", lookup_missing_first)
    request = receipt_data(part, quantity=5 if same_content else 6)

    if same_content:
        receipt, created = stock_service.create_receipt(
            db=db_session,
            tenant_id=tenant.id,
            user_id=admin.id,
            idempotency_key=key,
            data=request,
        )
        assert created is False
        assert receipt.id == original.id
    else:
        with pytest.raises(HTTPException) as error:
            stock_service.create_receipt(
                db=db_session,
                tenant_id=tenant.id,
                user_id=admin.id,
                idempotency_key=key,
                data=request,
            )
        assert error.value.status_code == 409

    assert len(calls) == 2  # pre-check, then re-read after the violation
    assert receipt_count(tenant.id) == 1
    assert stock_of(part.id) == 15
