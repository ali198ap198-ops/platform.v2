import importlib.util
import pathlib
import threading
import uuid

import psycopg
import pytest
from datetime import datetime, timezone
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import literal as sa_literal, select
from sqlalchemy.exc import IntegrityError, OperationalError

from conftest import TestingSessionLocal
from test_workshop import (  # noqa: F401  (workshop_tenant is a fixture)
    act_as,
    create_tenant,
    create_user,
    create_work_order,
    stock_of,
    withdrawal_data,
    workshop_tenant,
)

from app.security.permissions import UserRole
from app.workshop import schemas
from app.workshop.models import PartDB, PartNumberDB, PartWithdrawalDB
from app.workshop import part_number_rules as rules
from app.workshop import parts_service as service_module
from app.workshop.common import CONCURRENT_CHANGE
from app.workshop.parts_service import parts_service
from app.workshop.stock_service import stock_service


# -------------------------
# Helpers
# -------------------------

def new_part(db, tenant_id, number, user_id=None, stock=10):
    return parts_service.create_part(
        db=db,
        tenant_id=tenant_id,
        data=schemas.PartCreate(
            article_number=number, name="Filter", initial_stock=stock,
        ),
        created_by=user_id,
    )


def add_alias(db, tenant_id, part_id, user_id, number):
    return parts_service.add_alias(
        db=db,
        tenant_id=tenant_id,
        part_id=part_id,
        user_id=user_id,
        data=schemas.PartAliasCreate(number=number),
    )


def change_primary(db, tenant_id, part_id, user_id, number, keep=True):
    return parts_service.change_primary_number(
        db=db,
        tenant_id=tenant_id,
        part_id=part_id,
        user_id=user_id,
        data=schemas.PrimaryNumberChange(number=number, keep_old_as_alias=keep),
    )


def history(part_id):
    with TestingSessionLocal() as db:
        rows = db.scalars(
            select(PartNumberDB)
            .where(PartNumberDB.part_id == part_id)
            .order_by(PartNumberDB.sequence)
        ).all()
        return [(r.number, r.kind, r.retired_at is None) for r in rows]


def active(part_id):
    return [(n, k) for n, k, is_active in history(part_id) if is_active]


def article_number_of(part_id):
    with TestingSessionLocal() as db:
        return db.get(PartDB, part_id).article_number


@pytest.fixture
def setup(db_session):
    tenant = create_tenant(db_session)
    admin = create_user(db_session, tenant.id, role="customer_admin")
    return db_session, tenant.id, admin.id


def expect_409(fn, *args, **kwargs):
    with pytest.raises(HTTPException) as error:
        fn(*args, **kwargs)
    assert error.value.status_code == 409
    return error.value.detail


# -------------------------
# Creation and normalization
# -------------------------

def test_create_part_creates_single_primary_row(setup):
    db, tenant_id, admin_id = setup

    part = new_part(db, tenant_id, "A-1", user_id=admin_id)

    assert history(part.id) == [("A-1", "primary", True)]
    with TestingSessionLocal() as other:
        row = other.scalar(
            select(PartNumberDB).where(PartNumberDB.part_id == part.id)
        )
        assert row.created_by == admin_id
        assert row.normalized_number == "A-1"
        assert row.tenant_id == tenant_id


def test_article_number_is_trimmed_but_case_and_inner_spaces_kept(setup):
    db, tenant_id, _ = setup

    part = new_part(db, tenant_id, "  ab 1-c  ")

    assert part.article_number == "ab 1-c"
    with TestingSessionLocal() as other:
        row = other.scalar(
            select(PartNumberDB).where(PartNumberDB.part_id == part.id)
        )
        assert row.normalized_number == "AB 1-C"


def test_blank_number_is_rejected_by_validation():
    with pytest.raises(ValidationError):
        schemas.PartCreate(article_number="   ", name="Filter")
    with pytest.raises(ValidationError):
        schemas.PartAliasCreate(number="  ")


@pytest.mark.parametrize("number", ["A\t1", "A\n1", "A\r\n1", "A\x001"])
def test_internal_tabs_line_breaks_and_control_chars_are_rejected(number):
    for build in (
        lambda: schemas.PartCreate(article_number=number, name="Filter"),
        lambda: schemas.PartAliasCreate(number=number),
        lambda: schemas.PrimaryNumberChange(number=number),
    ):
        with pytest.raises(ValidationError):
            build()


def test_leading_and_trailing_tabs_and_line_breaks_are_trimmed():
    assert schemas.PartCreate(
        article_number="\tA-1 \n", name="Filter",
    ).article_number == "A-1"


def test_numbers_differing_only_in_case_or_edge_spaces_collide(setup):
    db, tenant_id, _ = setup
    new_part(db, tenant_id, "abc-1")

    detail = expect_409(new_part, db, tenant_id, " ABC-1 ")

    assert detail == "Article number already exists"


def test_inner_spaces_and_hyphens_are_significant(setup):
    db, tenant_id, _ = setup
    new_part(db, tenant_id, "A-1")

    new_part(db, tenant_id, "A1")
    new_part(db, tenant_id, "A 1")


def test_new_part_cannot_use_another_parts_active_alias(setup):
    db, tenant_id, admin_id = setup
    part = new_part(db, tenant_id, "A-1")
    add_alias(db, tenant_id, part.id, admin_id, "OLD-1")

    expect_409(new_part, db, tenant_id, "old-1")


# -------------------------
# Aliases
# -------------------------

def test_alias_is_listed_with_part(setup):
    db, tenant_id, admin_id = setup
    part = new_part(db, tenant_id, "A-1")

    alias = add_alias(db, tenant_id, part.id, admin_id, "SUP-99")

    assert alias.kind == "alias"
    assert alias.created_by == admin_id
    parts = parts_service.get_parts(db=db, tenant_id=tenant_id)
    response = schemas.PartResponse.model_validate(parts[0])
    assert response.article_number == "A-1"
    assert response.aliases == ["SUP-99"]
    assert response.retired_numbers == []


@pytest.mark.parametrize("number", ["a-1", "B-1", "b-alias"])
def test_alias_must_not_match_any_active_number(setup, number):
    db, tenant_id, admin_id = setup
    part_a = new_part(db, tenant_id, "A-1")
    part_b = new_part(db, tenant_id, "B-1")
    add_alias(db, tenant_id, part_b.id, admin_id, "B-ALIAS")

    # Own primary, other part's primary, other part's alias.
    expect_409(add_alias, db, tenant_id, part_a.id, admin_id, number)

    assert active(part_a.id) == [("A-1", "primary")]


def test_active_alias_is_not_moved_until_retired(setup):
    db, tenant_id, admin_id = setup
    part_a = new_part(db, tenant_id, "A-1")
    part_b = new_part(db, tenant_id, "B-1")
    alias = add_alias(db, tenant_id, part_a.id, admin_id, "SHARED")

    expect_409(add_alias, db, tenant_id, part_b.id, admin_id, "SHARED")
    expect_409(change_primary, db, tenant_id, part_b.id, admin_id, "SHARED")

    parts_service.retire_alias(
        db=db, tenant_id=tenant_id, part_id=part_a.id,
        number_id=alias.id, user_id=admin_id,
    )
    add_alias(db, tenant_id, part_b.id, admin_id, "shared")

    assert history(part_a.id) == [
        ("A-1", "primary", True),
        ("SHARED", "alias", False),
    ]
    assert ("shared", "alias") in active(part_b.id)


def test_retire_alias_records_who_and_when(setup):
    db, tenant_id, admin_id = setup
    part = new_part(db, tenant_id, "A-1")
    alias = add_alias(db, tenant_id, part.id, admin_id, "X")

    retired = parts_service.retire_alias(
        db=db, tenant_id=tenant_id, part_id=part.id,
        number_id=alias.id, user_id=admin_id,
    )

    assert retired.retired_at is not None
    assert retired.retired_by == admin_id
    assert retired.number == "X"

    response = schemas.PartResponse.model_validate(
        parts_service.get_parts(db=db, tenant_id=tenant_id)[0]
    )
    assert response.aliases == []
    assert [(r.number, r.retired_at) for r in response.retired_numbers] == [
        ("X", retired.retired_at),
    ]


def test_primary_number_cannot_be_retired(setup):
    db, tenant_id, admin_id = setup
    part = new_part(db, tenant_id, "A-1")
    primary_id = db.scalar(
        select(PartNumberDB.id).where(PartNumberDB.part_id == part.id)
    )

    expect_409(
        parts_service.retire_alias,
        db=db, tenant_id=tenant_id, part_id=part.id,
        number_id=primary_id, user_id=admin_id,
    )
    assert active(part.id) == [("A-1", "primary")]


def test_alias_cannot_be_retired_twice(setup):
    db, tenant_id, admin_id = setup
    part = new_part(db, tenant_id, "A-1")
    alias = add_alias(db, tenant_id, part.id, admin_id, "X")
    kwargs = dict(
        db=db, tenant_id=tenant_id, part_id=part.id,
        number_id=alias.id, user_id=admin_id,
    )
    first = parts_service.retire_alias(**kwargs)
    retired_at = first.retired_at

    expect_409(parts_service.retire_alias, **kwargs)

    with TestingSessionLocal() as other:
        assert other.get(PartNumberDB, alias.id).retired_at == retired_at


def test_retire_requires_number_to_belong_to_the_part(setup):
    db, tenant_id, admin_id = setup
    part_a = new_part(db, tenant_id, "A-1")
    part_b = new_part(db, tenant_id, "B-1")
    alias = add_alias(db, tenant_id, part_a.id, admin_id, "X")

    with pytest.raises(HTTPException) as error:
        parts_service.retire_alias(
            db=db, tenant_id=tenant_id, part_id=part_b.id,
            number_id=alias.id, user_id=admin_id,
        )

    assert error.value.status_code == 404
    assert ("X", "alias") in active(part_a.id)


# -------------------------
# Primary number changes
# -------------------------

def test_change_primary_keeps_old_number_as_alias_by_default(setup):
    db, tenant_id, admin_id = setup
    part = new_part(db, tenant_id, "OLD-1")

    updated = parts_service.change_primary_number(
        db=db, tenant_id=tenant_id, part_id=part.id, user_id=admin_id,
        data=schemas.PrimaryNumberChange(number="NEW-1"),
    )

    assert updated.article_number == "NEW-1"
    assert article_number_of(part.id) == "NEW-1"
    assert history(part.id) == [
        ("OLD-1", "primary", False),
        ("OLD-1", "alias", True),
        ("NEW-1", "primary", True),
    ]
    response = schemas.PartResponse.model_validate(updated)
    assert response.aliases == ["OLD-1"]


def test_change_primary_without_alias_retires_old_number(setup):
    db, tenant_id, admin_id = setup
    part = new_part(db, tenant_id, "OLD-1")

    change_primary(db, tenant_id, part.id, admin_id, "NEW-1", keep=False)

    assert history(part.id) == [
        ("OLD-1", "primary", False),
        ("NEW-1", "primary", True),
    ]


def test_retired_number_can_be_reused_by_another_part(setup):
    db, tenant_id, admin_id = setup
    part_a = new_part(db, tenant_id, "OLD-1")
    change_primary(db, tenant_id, part_a.id, admin_id, "NEW-1", keep=False)

    part_b = new_part(db, tenant_id, "old-1")
    part_c = new_part(db, tenant_id, "C-1")
    expect_409(add_alias, db, tenant_id, part_c.id, admin_id, "OLD-1")

    # Part A's history is untouched by the reuse.
    assert history(part_a.id) == [
        ("OLD-1", "primary", False),
        ("NEW-1", "primary", True),
    ]
    assert active(part_b.id) == [("old-1", "primary")]


def test_case_only_change_creates_no_alias(setup):
    db, tenant_id, admin_id = setup
    part = new_part(db, tenant_id, "abc-1")

    change_primary(db, tenant_id, part.id, admin_id, "ABC-1", keep=True)

    assert article_number_of(part.id) == "ABC-1"
    assert history(part.id) == [
        ("abc-1", "primary", False),
        ("ABC-1", "primary", True),
    ]


def test_unchanged_primary_number_is_rejected(setup):
    db, tenant_id, admin_id = setup
    part = new_part(db, tenant_id, "A-1")

    expect_409(change_primary, db, tenant_id, part.id, admin_id, " A-1 ")

    assert history(part.id) == [("A-1", "primary", True)]


def test_own_alias_can_be_promoted_to_primary(setup):
    db, tenant_id, admin_id = setup
    part = new_part(db, tenant_id, "A-1")
    add_alias(db, tenant_id, part.id, admin_id, "SUP-2")

    change_primary(db, tenant_id, part.id, admin_id, "SUP-2")

    assert article_number_of(part.id) == "SUP-2"
    assert history(part.id) == [
        ("A-1", "primary", False),
        ("SUP-2", "alias", False),
        ("A-1", "alias", True),
        ("SUP-2", "primary", True),
    ]


def test_change_to_another_parts_number_changes_nothing(setup):
    db, tenant_id, admin_id = setup
    part_a = new_part(db, tenant_id, "A-1")
    new_part(db, tenant_id, "B-1")
    before = history(part_a.id)

    detail = expect_409(change_primary, db, tenant_id, part_a.id, admin_id, "b-1")

    assert detail == "Article number already exists"
    assert history(part_a.id) == before
    assert article_number_of(part_a.id) == "A-1"


def test_history_rows_are_never_deleted_or_rewritten(setup):
    db, tenant_id, admin_id = setup
    part = new_part(db, tenant_id, "N-1")
    add_alias(db, tenant_id, part.id, admin_id, "ALIAS-1")
    change_primary(db, tenant_id, part.id, admin_id, "N-2")
    change_primary(db, tenant_id, part.id, admin_id, "n-2")
    change_primary(db, tenant_id, part.id, admin_id, "ALIAS-1", keep=False)

    rows = parts_service.get_part_numbers(
        db=db, tenant_id=tenant_id, part_id=part.id,
    )

    # Every number ever used is still present with its original spelling;
    # only retired_at changed on the old rows.
    assert [(r.number, r.kind, r.retired_at is None) for r in rows] == [
        ("N-1", "primary", False),
        ("ALIAS-1", "alias", False),
        ("N-1", "alias", True),
        ("N-2", "primary", False),
        ("n-2", "primary", False),
        ("ALIAS-1", "primary", True),
    ]
    assert article_number_of(part.id) == "ALIAS-1"


def test_withdrawals_keep_their_part_after_number_change(setup):
    db, tenant_id, admin_id = setup
    part = new_part(db, tenant_id, "OLD-1", stock=10)
    work_order = create_work_order(db, tenant_id)
    withdrawal = stock_service.create_withdrawal(
        db=db, tenant_id=tenant_id, user_id=admin_id,
        data=withdrawal_data(part, work_order, quantity=3),
    )

    change_primary(db, tenant_id, part.id, admin_id, "NEW-1", keep=False)

    with TestingSessionLocal() as other:
        stored = other.get(PartWithdrawalDB, withdrawal.id)
        assert stored.part_id == part.id
        assert stored.quantity == 3
    assert stock_of(part.id) == 7


# -------------------------
# Tenant isolation
# -------------------------

def test_same_numbers_allowed_in_other_tenant(setup):
    db, tenant_a, admin_a = setup
    tenant_b = create_tenant(db, "Other").id
    admin_b = create_user(db, tenant_b, role="customer_admin").id
    part_a = new_part(db, tenant_a, "A-1")
    add_alias(db, tenant_a, part_a.id, admin_a, "SUP-1")

    part_b = new_part(db, tenant_b, "SUP-1")
    add_alias(db, tenant_b, part_b.id, admin_b, "a-1")
    change_primary(db, tenant_b, part_b.id, admin_b, "A-1")

    assert active(part_a.id) == [("A-1", "primary"), ("SUP-1", "alias")]


def test_other_tenants_part_numbers_are_not_reachable(setup):
    db, tenant_a, admin_a = setup
    tenant_b = create_tenant(db, "Other").id
    admin_b = create_user(db, tenant_b, role="customer_admin").id
    part_a = new_part(db, tenant_a, "A-1")
    alias = add_alias(db, tenant_a, part_a.id, admin_a, "X")

    calls = [
        lambda: parts_service.get_part_numbers(
            db=db, tenant_id=tenant_b, part_id=part_a.id,
        ),
        lambda: add_alias(db, tenant_b, part_a.id, admin_b, "Y"),
        lambda: change_primary(db, tenant_b, part_a.id, admin_b, "Y"),
        lambda: parts_service.retire_alias(
            db=db, tenant_id=tenant_b, part_id=part_a.id,
            number_id=alias.id, user_id=admin_b,
        ),
    ]

    for call in calls:
        with pytest.raises(HTTPException) as error:
            call()
        assert error.value.status_code == 404

    assert active(part_a.id) == [("A-1", "primary"), ("X", "alias")]


# -------------------------
# Database constraints
# -------------------------

def insert_raw(db, **values):
    db.add(PartNumberDB(**values))
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise


def test_database_rejects_cross_tenant_number_row(setup):
    db, tenant_a, _ = setup
    tenant_b = create_tenant(db, "Other").id
    part_a = new_part(db, tenant_a, "A-1")

    with pytest.raises(IntegrityError):
        insert_raw(
            db, tenant_id=tenant_b, part_id=part_a.id,
            number="X", kind="alias",
        )


def test_database_rejects_second_active_primary(setup):
    db, tenant_id, _ = setup
    part = new_part(db, tenant_id, "A-1")

    with pytest.raises(IntegrityError) as error:
        insert_raw(
            db, tenant_id=tenant_id, part_id=part.id,
            number="A-2", kind="primary",
        )
    assert "uq_part_numbers_active_primary" in str(error.value)


def test_database_rejects_duplicate_active_normalized_number(setup):
    db, tenant_id, _ = setup
    new_part(db, tenant_id, "A-1")
    part_b = new_part(db, tenant_id, "B-1")

    with pytest.raises(IntegrityError) as error:
        insert_raw(
            db, tenant_id=tenant_id, part_id=part_b.id,
            number="a-1", kind="alias",
        )
    assert "uq_part_numbers_active_number" in str(error.value)


@pytest.mark.parametrize(
    "values",
    [
        {"number": "   ", "kind": "alias"},
        {"number": "X", "kind": "secondary"},
        {"number": "A\t1", "kind": "alias"},
        {"number": "A\n1", "kind": "alias"},
        {"number": "X", "kind": "alias", "retired_by": "admin"},
    ],
)
def test_database_check_constraints(setup, values):
    db, tenant_id, admin_id = setup
    part = new_part(db, tenant_id, "A-1")
    if values.get("retired_by") == "admin":
        values = {**values, "retired_by": admin_id}

    with pytest.raises(IntegrityError):
        insert_raw(db, tenant_id=tenant_id, part_id=part.id, **values)


# -------------------------
# Concurrency
# -------------------------

def run_in_thread(target):
    outcome = {}

    def runner():
        with TestingSessionLocal() as session:
            try:
                outcome["result"] = target(session)
            except HTTPException as error:
                outcome["status"] = error.status_code
                outcome["detail"] = error.detail

    thread = threading.Thread(target=runner)
    thread.start()
    return thread, outcome


def hold_then_release(holder, target, release):
    """Start `target` in a thread while `holder` keeps its transaction open.

    Returns whether the thread was still waiting after one second. The
    holder is always released (committed or rolled back) and closed, so a
    failing assertion never leaves a lock behind that would hang teardown.
    """
    thread, outcome = run_in_thread(target)
    try:
        thread.join(timeout=1.0)
        waited = thread.is_alive()
        release(holder)
    finally:
        holder.close()
        thread.join(timeout=10)

    assert not thread.is_alive(), "Thread did not finish after release"
    return waited, outcome


def test_concurrent_same_alias_on_two_parts_only_one_wins(setup):
    db, tenant_id, admin_id = setup
    part_a = new_part(db, tenant_id, "A-1")
    part_b = new_part(db, tenant_id, "B-1")

    # Transaction 1 inserts the alias but has not committed yet, so the
    # second transaction's pre-check cannot see it.
    holder = TestingSessionLocal()
    holder.add(PartNumberDB(
        tenant_id=tenant_id, part_id=part_a.id, number="RACE", kind="alias",
    ))
    holder.flush()

    waited, outcome = hold_then_release(
        holder,
        lambda s: add_alias(s, tenant_id, part_b.id, admin_id, "race"),
        lambda h: h.commit(),
    )

    assert waited, "Second insert should wait on the unique index"
    assert outcome["status"] == 409
    assert outcome["detail"] == "Article number already exists"
    assert ("RACE", "alias") in active(part_a.id)
    assert active(part_b.id) == [("B-1", "primary")]


def test_number_being_retired_can_be_taken_after_commit(setup):
    db, tenant_id, admin_id = setup
    part_a = new_part(db, tenant_id, "A-1")
    part_b = new_part(db, tenant_id, "B-1")
    alias = add_alias(db, tenant_id, part_a.id, admin_id, "FREE")

    # Transaction 1 retires the alias and holds its row lock.
    holder = TestingSessionLocal()
    row = holder.scalar(
        select(PartNumberDB)
        .where(PartNumberDB.id == alias.id)
        .with_for_update()
    )
    row.retired_at = row.created_at
    row.retired_by = admin_id
    holder.flush()

    waited, outcome = hold_then_release(
        holder,
        lambda s: add_alias(s, tenant_id, part_b.id, admin_id, "FREE"),
        lambda h: h.commit(),
    )

    assert waited, "Pre-check should wait for the retirement"
    assert "status" not in outcome
    assert ("FREE", "alias") in active(part_b.id)


def test_concurrent_primary_changes_on_same_part_are_serialized(setup):
    db, tenant_id, admin_id = setup
    part = new_part(db, tenant_id, "A-1")

    # Transaction 1 changes A-1 -> A-2 (keeping A-1 as alias) and holds
    # the part lock without committing.
    holder = TestingSessionLocal()
    locked = holder.scalar(
        select(PartDB).where(PartDB.id == part.id).with_for_update()
    )
    primary = holder.scalar(
        select(PartNumberDB).where(
            PartNumberDB.part_id == part.id,
            PartNumberDB.kind == "primary",
            PartNumberDB.retired_at.is_(None),
        )
    )
    primary.retired_at = primary.created_at
    holder.flush()
    holder.add_all([
        PartNumberDB(tenant_id=tenant_id, part_id=part.id,
                     number="A-1", kind="alias"),
        PartNumberDB(tenant_id=tenant_id, part_id=part.id,
                     number="A-2", kind="primary"),
    ])
    locked.article_number = "A-2"
    holder.flush()

    # Transaction 2 must wait, then build on A-2 rather than the stale A-1.
    waited, outcome = hold_then_release(
        holder,
        lambda s: change_primary(s, tenant_id, part.id, admin_id, "A-3"),
        lambda h: h.commit(),
    )

    assert waited, "Change should wait for the part row lock"
    assert "status" not in outcome, outcome
    assert article_number_of(part.id) == "A-3"
    assert sorted(active(part.id)) == [
        ("A-1", "alias"), ("A-2", "alias"), ("A-3", "primary"),
    ]


# -------------------------
# Normalization rule (app/workshop/part_number_rules.py)
# -------------------------

MIGRATION_PATH = (
    pathlib.Path(__file__).resolve().parents[1]
    / "migrations" / "versions" / "a7c3e5f1b2d4_add_part_numbers.py"
)


def load_migration():
    spec = importlib.util.spec_from_file_location("migration_a7c3", MIGRATION_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.mark.parametrize(
    "number",
    [
        "A\u00a01",   # no-break space
        "A\u20091",   # thin space
        "A\u202f1",   # narrow no-break space
        "A\u30001",   # ideographic space
        "A\u200b1",   # zero-width space
        "A\u00ad1",   # soft hyphen
        "A\ufeff1",   # byte order mark
        "A\u20281",   # line separator
        "A\u00851",   # next line (C1 control)
    ],
)
def test_special_spaces_and_invisible_characters_are_rejected(number):
    with pytest.raises(ValidationError) as error:
        schemas.PartCreate(article_number=number, name="Filter")
    assert "only ordinary spaces are allowed" in str(error.value)


@pytest.mark.parametrize(
    ("raw", "stored"),
    [
        ("\u00a0A-1\u00a0", "A-1"),
        ("\u3000A-1\t\n", "A-1"),
        ("  Å-1 ø-2  ", "Å-1 ø-2"),
        ("x-1/2 (3)", "x-1/2 (3)"),
    ],
)
def test_unicode_whitespace_is_trimmed_and_ordinary_characters_kept(raw, stored):
    assert schemas.PartCreate(article_number=raw, name="F").article_number == stored


def test_every_python_whitespace_except_space_is_forbidden():
    # Guarantees that Python's strip() and PostgreSQL's btrim() agree on
    # every number that passes the rule.
    whitespace = [chr(cp) for cp in range(0x110000) if chr(cp).isspace()]
    assert whitespace, "sanity"
    for char in whitespace:
        if char != " ":
            assert rules.find_forbidden_character(f"A{char}1") == char, hex(ord(char))


def test_migration_uses_the_same_forbidden_characters():
    assert load_migration().FORBIDDEN_POSTGRES_CLASS == rules.FORBIDDEN_POSTGRES_CLASS


def test_python_and_postgres_agree_on_forbidden_characters(db_session):
    samples = {" ", "-", "A", "Å", "ß", "~", "\u00ff", "\u2010", "\U0001F600"}
    for first, last in rules.FORBIDDEN_RANGES:
        for cp in {first, last, first - 1, last + 1}:
            if 0 < cp < 0x110000 and not 0xD800 <= cp <= 0xDFFF:
                samples.add(chr(cp))

    for char in sorted(samples):
        in_postgres = db_session.scalar(
            select(sa_literal(char).op("~")(rules.FORBIDDEN_POSTGRES_CLASS))
        )
        in_python = rules.find_forbidden_character(char) is not None
        assert in_postgres == in_python, f"U+{ord(char):04X}"


def test_upper_casing_is_done_only_by_postgres(setup):
    db, tenant_id, _ = setup
    part = new_part(db, tenant_id, "straße-1")

    with TestingSessionLocal() as other:
        stored = other.scalar(
            select(PartNumberDB.normalized_number)
            .where(PartNumberDB.part_id == part.id)
        )
    # PostgreSQL keeps ß (Python's upper() would give "SS"); the service's
    # pre-check uses the same database expression as the column.
    assert stored == service_module._normalize(db, "straße-1") == "STRAßE-1"
    expect_409(new_part, db, tenant_id, "STRAßE-1")
    new_part(db, tenant_id, "STRASSE-1")


@pytest.mark.parametrize("number", ["A\u00a01", " A-1", "A-1 ", "A\u200b1"])
def test_database_rejects_numbers_breaking_the_rule(setup, number):
    db, tenant_id, _ = setup
    part = new_part(db, tenant_id, "OK-1")

    with pytest.raises(IntegrityError):
        insert_raw(db, tenant_id=tenant_id, part_id=part.id,
                   number=number, kind="alias")


def add_legacy_part(db, tenant_id, number):
    # Simulates data that exists before the migration (no API validation).
    part = PartDB(
        tenant_id=tenant_id, article_number=number, name="Legacy",
        stock_quantity=0,
    )
    db.add(part)
    db.commit()
    return part.id


def test_migration_preflight_accepts_clean_data(db_session):
    tenant = create_tenant(db_session)
    for number in ("A-1", "a 2", "Å-3"):
        add_legacy_part(db_session, tenant.id, number)

    load_migration()._preflight(db_session.connection())


def test_migration_preflight_lists_every_problem_with_part_ids(db_session):
    tenant = create_tenant(db_session)
    clean = add_legacy_part(db_session, tenant.id, "OK-1")
    bad = {
        "blank": add_legacy_part(db_session, tenant.id, "   "),
        "trailing": add_legacy_part(db_session, tenant.id, "B-1 "),
        "nbsp": add_legacy_part(db_session, tenant.id, "C\u00a01"),
        "tab": add_legacy_part(db_session, tenant.id, "D\t1"),
        "leading_nbsp": add_legacy_part(db_session, tenant.id, "\u00a0E-1"),
    }
    collision = [
        add_legacy_part(db_session, tenant.id, "dup-1"),
        add_legacy_part(db_session, tenant.id, "DUP-1"),
    ]

    with pytest.raises(RuntimeError) as error:
        load_migration()._preflight(db_session.connection())

    message = str(error.value)
    assert "blank article number" in message
    assert "leading or trailing spaces" in message
    assert "special spaces" in message
    assert "equal after trimming and upper-casing" in message
    assert "Nothing was changed" in message
    for part_id in list(bad.values()) + collision:
        assert str(part_id) in message
    assert str(clean) not in message


# -------------------------
# Risk 1: deadlock avoidance and controlled handling
# -------------------------

def test_primary_change_does_not_wait_for_other_parts_number_lock(setup):
    """A: X -> Y and B: Y -> X at the same time used to deadlock."""
    db, tenant_id, admin_id = setup
    part_a = new_part(db, tenant_id, "X")
    part_b = new_part(db, tenant_id, "Y")

    # Transaction 1 is A's change in progress: it holds A's part lock and
    # A's primary row (X), exactly as change_primary_number does.
    holder = TestingSessionLocal()
    holder.scalar(
        select(PartDB).where(PartDB.id == part_a.id).with_for_update()
    )
    holder.scalar(
        select(PartNumberDB)
        .where(PartNumberDB.part_id == part_a.id)
        .with_for_update()
    )

    waited, outcome = hold_then_release(
        holder,
        lambda s: change_primary(s, tenant_id, part_b.id, admin_id, "X"),
        lambda h: h.rollback(),
    )

    assert not waited, "B must not wait for A's number-row lock"
    assert outcome["status"] == 409
    assert outcome["detail"] == "Article number already exists"
    assert active(part_a.id) == [("X", "primary")]
    assert active(part_b.id) == [("Y", "primary")]


def test_primary_change_and_create_part_racing_for_same_number_cannot_deadlock(
    setup,
):
    """Both write parts.article_number (uq_parts_tenant_article_number)
    and a part_numbers row (uq_part_numbers_active_number) for the same
    number. They must take those two unique keys in the same order, or
    each can end up waiting for the other's uncommitted key.
    """
    db, tenant_id, admin_id = setup
    part_a = new_part(db, tenant_id, "A-1")

    # Transaction 1 is create_part("Z") after its parts insert: it holds
    # the uncommitted parts.article_number key "Z".
    holder = TestingSessionLocal()
    new_part_id = uuid.uuid4()
    holder.add(PartDB(
        id=new_part_id, tenant_id=tenant_id, article_number="Z",
        name="Filter", stock_quantity=0,
    ))
    holder.flush()

    def finish_create_part(session):
        # create_part's second step: the part_numbers row for "Z".
        session.add(PartNumberDB(
            tenant_id=tenant_id, part_id=new_part_id, number="Z",
            kind="primary",
        ))
        session.commit()

    waited, outcome = hold_then_release(
        holder,
        lambda s: change_primary(s, tenant_id, part_a.id, admin_id, "Z"),
        finish_create_part,
    )

    assert waited, "The change should wait for the uncommitted key"
    # No deadlock: create_part committed, the change lost with a plain 409.
    assert outcome.get("detail") == "Article number already exists", outcome
    assert active(new_part_id) == [("Z", "primary")]
    assert active(part_a.id) == [("A-1", "primary")]
    assert article_number_of(part_a.id) == "A-1"


def test_alias_waiting_for_a_primary_change_is_stopped_by_unique_index(setup):
    """add_alias waits on the old primary row's lock. After the change
    commits, PostgreSQL re-checks only that row (now retired), so the
    pre-check passes; the kept alias row is caught by the unique index.
    """
    db, tenant_id, admin_id = setup
    part_a = new_part(db, tenant_id, "X")
    part_b = new_part(db, tenant_id, "B-1")

    # Transaction 1: A changes X -> Y, keeping X as alias, not committed.
    holder = TestingSessionLocal()
    locked = holder.scalar(
        select(PartDB).where(PartDB.id == part_a.id).with_for_update()
    )
    primary = holder.scalar(
        select(PartNumberDB)
        .where(PartNumberDB.part_id == part_a.id)
        .with_for_update()
    )
    primary.retired_at = primary.created_at
    holder.flush()
    locked.article_number = "Y"
    holder.flush()
    holder.add_all([
        PartNumberDB(tenant_id=tenant_id, part_id=part_a.id,
                     number="X", kind="alias"),
        PartNumberDB(tenant_id=tenant_id, part_id=part_a.id,
                     number="Y", kind="primary"),
    ])
    holder.flush()

    waited, outcome = hold_then_release(
        holder,
        lambda s: add_alias(s, tenant_id, part_b.id, admin_id, "x"),
        lambda h: h.commit(),
    )

    assert waited, "add_alias should wait for the old primary row"
    assert outcome.get("detail") == "Article number already exists", outcome
    assert active(part_a.id) == [("X", "alias"), ("Y", "primary")]
    assert active(part_b.id) == [("B-1", "primary")]


def concurrency_error(error_class):
    return OperationalError(
        "SELECT ...", {}, error_class("simulated by test"),
    )


@pytest.mark.parametrize(
    "error_class",
    [
        psycopg.errors.DeadlockDetected,
        psycopg.errors.LockNotAvailable,
        psycopg.errors.SerializationFailure,
    ],
)
def test_concurrency_abort_becomes_409_and_rolls_back(
    setup, monkeypatch, error_class,
):
    db, tenant_id, admin_id = setup
    part = new_part(db, tenant_id, "A-1")
    original_flush = db.flush

    def failing_flush(*args, **kwargs):
        # Fail after the retirement is pending, mid-transaction.
        raise concurrency_error(error_class)

    monkeypatch.setattr(db, "flush", failing_flush)

    detail = expect_409(change_primary, db, tenant_id, part.id, admin_id, "A-2")

    monkeypatch.setattr(db, "flush", original_flush)
    assert detail == CONCURRENT_CHANGE
    assert history(part.id) == [("A-1", "primary", True)]

    # The part lock was released by the rollback.
    with TestingSessionLocal() as other:
        assert other.scalar(
            select(PartDB.id)
            .where(PartDB.id == part.id)
            .with_for_update(nowait=True)
        ) == part.id

    # The session is usable again.
    change_primary(db, tenant_id, part.id, admin_id, "A-2")
    assert active(part.id) == [("A-1", "alias"), ("A-2", "primary")]


def test_other_operational_errors_are_not_masked(setup, monkeypatch):
    db, tenant_id, admin_id = setup
    part = new_part(db, tenant_id, "A-1")

    def failing_flush(*args, **kwargs):
        raise concurrency_error(psycopg.errors.QueryCanceled)

    monkeypatch.setattr(db, "flush", failing_flush)

    with pytest.raises(OperationalError):
        change_primary(db, tenant_id, part.id, admin_id, "A-2")


# -------------------------
# Risk 2: stable history order
# -------------------------

def test_history_order_is_stable_when_timestamps_are_equal(setup, monkeypatch):
    db, tenant_id, admin_id = setup
    frozen = datetime(2026, 1, 1, tzinfo=timezone.utc)
    monkeypatch.setattr(service_module, "now", lambda: frozen)

    part = new_part(db, tenant_id, "P-0")
    aliases = [f"AL-{i:02d}" for i in range(20)]
    for number in aliases:
        add_alias(db, tenant_id, part.id, admin_id, number)
    change_primary(db, tenant_id, part.id, admin_id, "P-1")
    change_primary(db, tenant_id, part.id, admin_id, "AL-05")

    rows = parts_service.get_part_numbers(
        db=db, tenant_id=tenant_id, part_id=part.id,
    )

    assert len({r.created_at for r in rows[1:]}) == 1, "timestamps tie"
    assert [r.sequence for r in rows] == sorted(r.sequence for r in rows)
    assert len({r.sequence for r in rows}) == len(rows)
    assert [(r.number, r.kind) for r in rows] == (
        [("P-0", "primary")]
        + [(n, "alias") for n in aliases]
        + [("P-0", "alias"), ("P-1", "primary")]
        + [("P-1", "alias"), ("AL-05", "primary")]
    )

    # The part's relationship uses the same order.
    listed = parts_service.get_parts(db=db, tenant_id=tenant_id)[0]
    assert [n.id for n in listed.numbers] == [r.id for r in rows]


def test_history_endpoint_is_ordered_without_exposing_sequence(
    client, workshop_tenant,
):
    as_admin(client, workshop_tenant)
    part = client.post(
        "/workshop/parts", json={"article_number": "A-1", "name": "Filter"},
    ).json()
    client.post(
        f"/workshop/parts/{part['id']}/primary-number", json={"number": "A-2"},
    )

    numbers = client.get(f"/workshop/parts/{part['id']}/numbers").json()

    assert [(n["number"], n["kind"]) for n in numbers] == [
        ("A-1", "primary"), ("A-1", "alias"), ("A-2", "primary"),
    ]
    for response in (numbers, client.get("/workshop/parts").json()):
        assert "sequence" not in str(response)
    assert "sequence" not in schemas.PartNumberResponse.model_fields


# -------------------------
# Risk 3: retired number summary
# -------------------------

def summary(db, tenant_id, part_id):
    parts = parts_service.get_parts(db=db, tenant_id=tenant_id)
    part = next(p for p in parts if p.id == part_id)
    return schemas.PartResponse.model_validate(part).retired_numbers


def test_retired_summary_is_deduplicated_by_normalized_number(setup):
    db, tenant_id, admin_id = setup
    part = new_part(db, tenant_id, "A-1")

    retirements = []
    for spelling in ("old-x", "OLD-X"):
        alias = add_alias(db, tenant_id, part.id, admin_id, spelling)
        retirements.append(parts_service.retire_alias(
            db=db, tenant_id=tenant_id, part_id=part.id,
            number_id=alias.id, user_id=admin_id,
        ))

    result = summary(db, tenant_id, part.id)

    # One entry, from the most recent retirement.
    assert [(r.number, r.retired_at) for r in result] == [
        ("OLD-X", retirements[-1].retired_at),
    ]
    # The full history keeps both rows.
    assert history(part.id) == [
        ("A-1", "primary", True),
        ("old-x", "alias", False),
        ("OLD-X", "alias", False),
    ]


def test_retired_summary_excludes_numbers_active_on_same_part(setup):
    db, tenant_id, admin_id = setup
    part = new_part(db, tenant_id, "abc-1")

    # Case-only correction: abc-1 is retired, ABC-1 is active.
    change_primary(db, tenant_id, part.id, admin_id, "ABC-1")
    # Retired alias added again.
    alias = add_alias(db, tenant_id, part.id, admin_id, "SUP-1")
    parts_service.retire_alias(
        db=db, tenant_id=tenant_id, part_id=part.id,
        number_id=alias.id, user_id=admin_id,
    )
    add_alias(db, tenant_id, part.id, admin_id, "sup-1")

    assert summary(db, tenant_id, part.id) == []
    assert history(part.id) == [
        ("abc-1", "primary", False),
        ("ABC-1", "primary", True),
        ("SUP-1", "alias", False),
        ("sup-1", "alias", True),
    ]


def test_retired_number_reused_elsewhere_stays_a_historical_match(setup):
    db, tenant_id, admin_id = setup
    part_a = new_part(db, tenant_id, "OLD-1")
    change_primary(db, tenant_id, part_a.id, admin_id, "NEW-1", keep=False)
    part_b = new_part(db, tenant_id, "OLD-1")

    assert [r.number for r in summary(db, tenant_id, part_a.id)] == ["OLD-1"]
    assert summary(db, tenant_id, part_b.id) == []


# -------------------------
# API and permissions
# -------------------------

def as_admin(client, workshop_tenant):
    tenant_id, users = workshop_tenant
    act_as(
        client, UserRole.CUSTOMER_ADMIN, tenant_id,
        users[UserRole.CUSTOMER_ADMIN],
    )
    return users[UserRole.CUSTOMER_ADMIN]


def test_admin_api_flow(client, workshop_tenant):
    admin_id = as_admin(client, workshop_tenant)

    part = client.post(
        "/workshop/parts", json={"article_number": " old-1 ", "name": "Filter"},
    ).json()
    assert part["article_number"] == "old-1"
    assert part["aliases"] == []

    alias = client.post(
        f"/workshop/parts/{part['id']}/aliases", json={"number": "SUP-1"},
    )
    assert alias.status_code == 201
    assert alias.json()["kind"] == "alias"
    assert alias.json()["created_by"] == str(admin_id)

    changed = client.post(
        f"/workshop/parts/{part['id']}/primary-number",
        json={"number": "NEW-1"},
    )
    assert changed.status_code == 200
    assert changed.json()["article_number"] == "NEW-1"
    assert sorted(changed.json()["aliases"]) == ["SUP-1", "old-1"]

    retired = client.post(
        f"/workshop/parts/{part['id']}/numbers/{alias.json()['id']}/retire",
    )
    assert retired.status_code == 200
    assert retired.json()["retired_by"] == str(admin_id)

    numbers = client.get(f"/workshop/parts/{part['id']}/numbers").json()
    assert [(n["number"], n["kind"], n["retired_at"] is None) for n in numbers] == [
        ("old-1", "primary", False),
        ("SUP-1", "alias", False),
        ("old-1", "alias", True),
        ("NEW-1", "primary", True),
    ]

    listed = client.get("/workshop/parts").json()[0]
    assert listed["aliases"] == ["old-1"]
    # old-1 is retired as primary but active again as alias, so it is not
    # a historical match; the full history above still contains it.
    assert [r["number"] for r in listed["retired_numbers"]] == ["SUP-1"]
    assert listed["retired_numbers"][0]["retired_at"] == retired.json()["retired_at"]

    assert client.post(
        f"/workshop/parts/{part['id']}/aliases", json={"number": "NEW-1 "},
    ).status_code == 409
    assert client.post(
        f"/workshop/parts/{part['id']}/aliases", json={"number": "   "},
    ).status_code == 422
    assert client.post(
        f"/workshop/parts/{part['id']}/aliases", json={"number": "A\t1"},
    ).status_code == 422


def test_keep_old_as_alias_can_be_disabled_via_api(client, workshop_tenant):
    as_admin(client, workshop_tenant)
    part = client.post(
        "/workshop/parts", json={"article_number": "A-1", "name": "Filter"},
    ).json()

    changed = client.post(
        f"/workshop/parts/{part['id']}/primary-number",
        json={"number": "A-2", "keep_old_as_alias": False},
    )

    assert changed.json()["aliases"] == []
    retired = changed.json()["retired_numbers"]
    assert [r["number"] for r in retired] == ["A-1"]
    assert retired[0]["retired_at"] is not None


def number_requests(part_id, number_id):
    return [
        (f"/workshop/parts/{part_id}/aliases", {"number": "X"}),
        (f"/workshop/parts/{part_id}/numbers/{number_id}/retire", None),
        (f"/workshop/parts/{part_id}/primary-number", {"number": "X"}),
    ]


@pytest.mark.parametrize("role", [UserRole.TECHNICIAN, UserRole.VIEWER])
def test_technician_and_viewer_can_read_but_not_change_numbers(
    client, workshop_tenant, role,
):
    tenant_id, users = workshop_tenant
    as_admin(client, workshop_tenant)
    part = client.post(
        "/workshop/parts", json={"article_number": "A-1", "name": "Filter"},
    ).json()
    alias = client.post(
        f"/workshop/parts/{part['id']}/aliases", json={"number": "AL"},
    ).json()

    act_as(client, role, tenant_id, users[role])

    assert client.get(f"/workshop/parts/{part['id']}/numbers").status_code == 200
    for path, body in number_requests(part["id"], alias["id"]):
        assert client.post(path, json=body).status_code == 403, path

    act_as(
        client, UserRole.CUSTOMER_ADMIN, tenant_id,
        users[UserRole.CUSTOMER_ADMIN],
    )
    numbers = client.get(f"/workshop/parts/{part['id']}/numbers").json()
    assert [n["retired_at"] for n in numbers] == [None, None]


def test_platform_admin_is_denied_number_endpoints(client):
    act_as(client, UserRole.PLATFORM_ADMIN, None, uuid.uuid4())
    part_id, number_id = uuid.uuid4(), uuid.uuid4()

    assert client.get(f"/workshop/parts/{part_id}/numbers").status_code == 403
    for path, body in number_requests(part_id, number_id):
        assert client.post(path, json=body).status_code == 403, path


def test_number_endpoints_return_404_for_other_tenants_part(
    client, workshop_tenant,
):
    as_admin(client, workshop_tenant)
    with TestingSessionLocal() as db:
        other_tenant = create_tenant(db, "Other").id
        other_part = new_part(db, other_tenant, "A-1")
        other_number = db.scalar(
            select(PartNumberDB.id).where(PartNumberDB.part_id == other_part.id)
        )

    assert client.get(
        f"/workshop/parts/{other_part.id}/numbers"
    ).status_code == 404
    for path, body in number_requests(other_part.id, other_number):
        assert client.post(path, json=body).status_code == 404, path
