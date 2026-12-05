"""The audit log: what is recorded, who may read it, and that it cannot be
changed."""

import uuid

from datetime import datetime, timedelta, timezone

import pytest

from alembic import command
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError, ProgrammingError

from conftest import TestingSessionLocal, alembic_config, test_engine

from app.audit.models import AuditLogDB
from app.security.auth_router import REFRESH_COOKIE
from app.security.dependencies import get_current_user
from app.security.models import UserDB
from app.security.permissions import UserRole
from app.security.session_service import REFRESH_REUSE_GRACE
from app.security.user_service import user_service
from app.tenants.db_models import TenantDB

from test_workshop import act_as


PASSWORD = "Gammalt-Lösen-2026"


def entries(action=None):
    with TestingSessionLocal() as db:
        query = select(AuditLogDB).order_by(AuditLogDB.created_at)
        if action:
            query = query.where(AuditLogDB.action == action)
        return db.scalars(query).all()


@pytest.fixture
def company(client):
    """A tenant with an administrator, an office user and a technician,
    all created through the API by a platform administrator."""
    with TestingSessionLocal() as db:
        tenant = TenantDB(name="Verkstaden", slug=f"v-{uuid.uuid4().hex[:6]}")
        db.add(tenant)
        db.commit()
        tenant_id = tenant.id
        platform_id = user_service.create_user(
            db=db, email="platform@example.com", password=PASSWORD,
            role=UserRole.PLATFORM_ADMIN,
        ).id

    act_as(client, UserRole.PLATFORM_ADMIN, None, platform_id)
    admin = client.post("/users", json={
        "email": "chef@verkstaden.se", "password": PASSWORD, "role": "customer_admin",
        "tenant_id": str(tenant_id),
    }).json()

    act_as(client, UserRole.CUSTOMER_ADMIN, tenant_id, admin["id"])
    office = client.post("/users", json={
        "email": "kontor@verkstaden.se", "password": PASSWORD, "role": "office",
    }).json()
    tech = client.post("/users", json={
        "email": "tekniker@verkstaden.se", "password": PASSWORD, "role": "technician",
    }).json()

    return {
        "tenant_id": tenant_id, "platform_id": platform_id,
        "admin": admin, "office": office, "tech": tech,
    }


def as_(client, company, who):
    if who == "platform":
        act_as(client, UserRole.PLATFORM_ADMIN, None, company["platform_id"])
    else:
        user = company[who]
        act_as(client, UserRole(user["role"]), company["tenant_id"], user["id"])
    return client


# -------------------------
# Users, roles and passwords
# -------------------------

def test_creating_users_is_recorded_with_who_did_it(company):
    created = {entry.details["email"]: entry for entry in entries("user.created")}

    tech = created["tekniker@verkstaden.se"]
    assert tech.actor_id == uuid.UUID(company["admin"]["id"])
    assert tech.tenant_id == company["tenant_id"]
    assert tech.entity_type == "user"
    assert str(tech.entity_id) == company["tech"]["id"]
    assert tech.details == {"email": "tekniker@verkstaden.se", "role": "technician"}
    assert tech.request_id  # the API call's X-Request-ID

    assert created["chef@verkstaden.se"].actor_id == company["platform_id"]


def test_a_role_change_is_recorded_from_and_to(client, company):
    response = as_(client, company, "admin").patch(
        f"/users/{company['tech']['id']}/role", json={"role": "warehouse"},
    )
    assert response.status_code == 200

    [entry] = entries("user.role_changed")
    assert entry.details == {"email": "tekniker@verkstaden.se", "from": "technician", "to": "warehouse"}
    assert entry.actor_id == uuid.UUID(company["admin"]["id"])
    assert entry.request_id == response.headers["x-request-id"]


def test_setting_the_same_role_records_nothing(client, company):
    as_(client, company, "admin").patch(
        f"/users/{company['tech']['id']}/role", json={"role": "technician"},
    )
    assert entries("user.role_changed") == []


def test_deactivating_and_activating_are_recorded(client, company):
    path = f"/users/{company['tech']['id']}/status"
    as_(client, company, "admin").patch(path, json={"is_active": False})
    as_(client, company, "admin").patch(path, json={"is_active": False})
    as_(client, company, "admin").patch(path, json={"is_active": True})

    assert [e.action for e in entries() if e.action.startswith("user.") and "activ" in e.action] == [
        "user.deactivated", "user.activated",
    ]


def test_password_reset_by_an_administrator_is_recorded(client, company):
    as_(client, company, "admin").post(
        f"/users/{company['tech']['id']}/password", json={"new_password": "Nytt-Lösen-2026!"},
    )

    [entry] = entries("user.password_reset")
    assert entry.actor_id == uuid.UUID(company["admin"]["id"])
    assert str(entry.entity_id) == company["tech"]["id"]
    assert "Nytt-Lösen-2026!" not in str(entry.details)


def test_changing_your_own_password_is_recorded(client, company):
    client.app.dependency_overrides.pop(get_current_user)
    token = client.post("/auth/login", json={
        "email": "tekniker@verkstaden.se", "password": PASSWORD,
    }).json()["access_token"]

    changed = client.post(
        "/auth/password",
        json={"current_password": PASSWORD, "new_password": "Eget-Nytt-Lösen-2026"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert changed.status_code == 200

    [entry] = entries("user.password_changed")
    assert str(entry.actor_id) == company["tech"]["id"]


def test_a_stolen_refresh_token_is_recorded(client, company):
    client.app.dependency_overrides.pop(get_current_user)
    client.post("/auth/login", json={"email": "tekniker@verkstaden.se", "password": PASSWORD})
    stolen = client.cookies.get(REFRESH_COOKIE)
    assert client.post("/auth/refresh").status_code == 200
    with TestingSessionLocal() as db:
        db.execute(text("UPDATE refresh_tokens SET revoked_at = :t WHERE revoked_at IS NOT NULL"),
                   {"t": datetime.now(timezone.utc) - REFRESH_REUSE_GRACE - timedelta(seconds=1)})
        db.commit()

    client.cookies.clear()
    client.cookies.set(REFRESH_COOKIE, stolen, path="/auth")
    assert client.post("/auth/refresh").status_code == 401

    [entry] = entries("session.reuse_detected")
    assert entry.actor_id is None
    assert str(entry.entity_id) == company["tech"]["id"]
    assert entry.tenant_id == company["tenant_id"]


def test_a_refused_change_records_nothing(client, company):
    response = as_(client, company, "office").patch(
        f"/users/{company['tech']['id']}/role", json={"role": "viewer"},
    )
    assert response.status_code == 403
    assert entries("user.role_changed") == []


# -------------------------
# Prices, hours, invoicing and approvals
# -------------------------

@pytest.fixture
def workshop(client, company):
    admin = as_(client, company, "admin")
    customer = admin.post("/workshop/customers", json={"name": "Kund AB"}).json()
    machine = admin.post("/workshop/machines", json={
        "machine_number": "MK-1", "model": "Volvo", "customer_id": customer["id"],
    }).json()
    part = admin.post("/workshop/parts", json={
        "article_number": "P-1", "name": "Filter", "initial_stock": 10, "unit_price": "100",
    }).json()
    order = admin.post("/workshop/work-orders", json={
        "description": "Service", "machine_id": machine["id"], "assigned_to": company["tech"]["id"],
    }).json()
    return {"part": part, "order": order}


def test_a_price_change_is_recorded_but_not_an_unchanged_price(client, company, workshop):
    path = f"/workshop/parts/{workshop['part']['id']}"
    as_(client, company, "admin").patch(path, json={"unit_price": "100.00"})
    as_(client, company, "admin").patch(path, json={"unit_price": "125.50"})

    [entry] = entries("part.price_changed")
    assert entry.details == {
        "article_number": "P-1", "price": "sales", "from": "100.00", "to": "125.50",
    }
    assert entry.entity_type == "part"
    assert entry.actor_id == uuid.UUID(company["admin"]["id"])


def test_a_purchase_price_change_is_recorded_also_when_it_is_cleared(client, company, workshop):
    path = f"/workshop/parts/{workshop['part']['id']}"
    admin = as_(client, company, "admin")
    assert admin.patch(path, json={"purchase_price": "61.5"}).status_code == 200
    assert admin.patch(path, json={"purchase_price": "61.50"}).status_code == 200
    assert admin.patch(path, json={"purchase_price": None}).status_code == 200

    changes = [e.details for e in entries("part.price_changed")]
    assert changes == [
        {"article_number": "P-1", "price": "purchase", "from": None, "to": "61.50"},
        {"article_number": "P-1", "price": "purchase", "from": "61.50", "to": None},
    ]


def test_hours_reopening_and_invoicing_are_recorded(client, company, workshop):
    order_path = f"/workshop/work-orders/{workshop['order']['id']}"
    tech = as_(client, company, "tech")
    assert tech.post(f"{order_path}/start").status_code == 200
    assert tech.post(f"{order_path}/complete", json={"work_text": "Bytt filter"}).status_code == 200

    office = as_(client, company, "office")
    assert office.patch(order_path, json={"billed_hours": "1.25"}).status_code == 200
    assert office.post(f"{order_path}/reopen").status_code == 200
    assert as_(client, company, "tech").post(f"{order_path}/complete", json={}).status_code == 200
    assert as_(client, company, "office").post(f"{order_path}/invoiced").status_code == 200

    actions = [e.action for e in entries() if e.entity_type == "work_order"]
    assert actions == ["work_order.hours_adjusted", "work_order.reopened", "work_order.invoiced"]
    adjusted = entries("work_order.hours_adjusted")[0]
    assert adjusted.details["to"] == "1.25"
    assert adjusted.details["order_number"] == workshop["order"]["order_number"]
    assert entries("work_order.invoiced")[0].actor_id == uuid.UUID(company["office"]["id"])


def test_hours_on_an_unfinished_order_are_refused_and_not_recorded(client, company, workshop):
    response = as_(client, company, "office").patch(
        f"/workshop/work-orders/{workshop['order']['id']}", json={"billed_hours": "2"},
    )
    assert response.status_code == 409
    assert entries("work_order.hours_adjusted") == []


def test_approving_and_rejecting_counts_is_recorded_with_the_difference(client, company, workshop):
    lager = as_(client, company, "admin").post("/users", json={
        "email": "lager@verkstaden.se", "password": PASSWORD, "role": "warehouse",
    }).json()
    company = {**company, "lager": lager}

    def counted(quantity):
        return as_(client, company, "lager").post("/workshop/reconciliations", json={
            "part_id": workshop["part"]["id"], "actual_quantity": quantity,
        }).json()

    first = counted(7)
    assert as_(client, company, "admin").post(f"/workshop/reconciliations/{first['id']}/review",
                                              json={"decision": "approved"}).status_code == 200
    second = counted(9)
    assert as_(client, company, "admin").post(f"/workshop/reconciliations/{second['id']}/review",
                                              json={"decision": "rejected"}).status_code == 200

    [approved] = entries("reconciliation.approved")
    # Quantities are written as text: they can have decimals (litres).
    assert approved.details["expected"] == "10"
    assert approved.details["counted"] == "7"
    assert approved.details["difference"] == "-3"
    assert approved.details["counted_by"] == lager["id"]
    [rejected] = entries("reconciliation.rejected")
    assert rejected.details["difference"] == "2"


# -------------------------
# Reading the log
# -------------------------

def test_a_customer_administrator_sees_only_their_own_tenant(client, company):
    with TestingSessionLocal() as db:
        other = TenantDB(name="Andra", slug=f"a-{uuid.uuid4().hex[:6]}")
        db.add(other)
        db.commit()
        user_service.create_user(db=db, email="x@andra.se", password=PASSWORD,
                                 role=UserRole.TECHNICIAN, tenant_id=other.id)

    log = as_(client, company, "admin").get("/audit-log").json()

    assert {entry["tenant_id"] for entry in log} == {str(company["tenant_id"])}
    assert "x@andra.se" not in str(log)
    newest = log[0]
    assert newest["action"] == "user.created"
    assert newest["actor_email"] == "chef@verkstaden.se"


def test_a_platform_administrator_sees_every_tenant_or_one(client, company):
    with TestingSessionLocal() as db:
        other = TenantDB(name="Andra", slug=f"a-{uuid.uuid4().hex[:6]}")
        db.add(other)
        db.commit()
        other_id = other.id
        user_service.create_user(db=db, email="x@andra.se", password=PASSWORD,
                                 role=UserRole.TECHNICIAN, tenant_id=other_id)

    everything = as_(client, company, "platform").get("/audit-log").json()
    assert {str(company["tenant_id"]), str(other_id)} <= {e["tenant_id"] for e in everything}

    one = as_(client, company, "platform").get(f"/audit-log?tenant_id={other_id}").json()
    assert [e["details"]["email"] for e in one] == ["x@andra.se"]


@pytest.mark.parametrize("who", ["office", "tech"])
def test_other_roles_cannot_read_the_log(client, company, who):
    assert as_(client, company, who).get("/audit-log").status_code == 403


def test_the_log_is_newest_first_and_can_be_filtered_and_paged(client, company):
    admin = as_(client, company, "admin")
    admin.patch(f"/users/{company['tech']['id']}/role", json={"role": "viewer"})
    admin.patch(f"/users/{company['tech']['id']}/role", json={"role": "technician"})

    changes = admin.get("/audit-log?action=user.role_changed").json()
    assert [c["details"]["to"] for c in changes] == ["technician", "viewer"]
    both = admin.get("/audit-log?action=user.role_changed&action=tenant.created").json()
    assert {e["action"] for e in both} == {"user.role_changed"}
    created = admin.get("/audit-log?action=user.role_changed&action=user.created").json()
    assert len(created) == len(changes) + 3

    first_page = admin.get("/audit-log?limit=1").json()
    assert len(first_page) == 1
    older = admin.get("/audit-log", params={"before": first_page[0]["created_at"]}).json()
    assert first_page[0]["id"] not in {e["id"] for e in older}
    assert len(older) == len(admin.get("/audit-log").json()) - 1

    about_tech = admin.get(f"/audit-log?entity_type=user&entity_id={company['tech']['id']}").json()
    assert {e["entity_id"] for e in about_tech} == {company["tech"]["id"]}

    assert admin.get("/audit-log?action=no.such").status_code == 422
    assert admin.get("/audit-log?limit=500").status_code == 422


# -------------------------
# The database protects the log and the roles
# -------------------------

def test_audit_entries_cannot_be_changed_or_deleted(company):
    for statement in ("UPDATE audit_log SET action = 'x'", "DELETE FROM audit_log"):
        with TestingSessionLocal() as db:
            with pytest.raises(ProgrammingError, match="audit_log can only be added to"):
                db.execute(text(statement))
            db.rollback()

    assert len(entries()) > 0


def test_the_database_refuses_an_unknown_role(db_session):
    db_session.add(UserDB(email="x@example.com", hashed_password="x", role="superuser"))
    with pytest.raises(IntegrityError, match="ck_users_role"):
        db_session.commit()
    db_session.rollback()


def test_the_migration_refuses_to_run_with_an_unknown_role():
    with test_engine.begin() as connection:
        config = alembic_config(connection)
        command.downgrade(config, "2d7a9c41e8b3")
        connection.execute(text(
            "INSERT INTO users (id, email, hashed_password, role, is_active, created_at) "
            "VALUES (gen_random_uuid(), 'old@example.com', 'x', 'superuser', true, now())"
        ))
        with pytest.raises(RuntimeError, match=r"unknown role\(s\) \['superuser'\]"):
            command.upgrade(config, "head")
        connection.execute(text("DELETE FROM users WHERE email = 'old@example.com'"))
        command.upgrade(config, "head")
        assert "audit_log" in {
            row[0] for row in connection.execute(text(
                "SELECT tablename FROM pg_tables WHERE schemaname = 'public'"
            ))
        }
