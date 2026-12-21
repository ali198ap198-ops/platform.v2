"""Which tenant role may call which workshop endpoint.

Each case is called once per role. An allowed role must get past the
permission check (any status but 403); every other role must get 403.
"""

import uuid

import pytest

from conftest import TestingSessionLocal

from app.security.permissions import (
    ROLE_PERMISSIONS,
    TENANT_MANAGED_ROLES,
    Permission,
    UserRole,
    has_permission,
)

from test_workshop import act_as, create_tenant, create_user


ADMIN = UserRole.CUSTOMER_ADMIN
OFFICE = UserRole.OFFICE
WAREHOUSE = UserRole.WAREHOUSE
TECH = UserRole.TECHNICIAN
VIEWER = UserRole.VIEWER
TENANT_ROLES = [ADMIN, OFFICE, WAREHOUSE, TECH, VIEWER]


@pytest.fixture
def shop(client):
    with TestingSessionLocal() as db:
        tenant_id = create_tenant(db).id
        users = {role: create_user(db, tenant_id, role=role.value).id for role in TENANT_ROLES}

    def as_(role):
        act_as(client, role, tenant_id, users[role])
        return client

    customer = as_(ADMIN).post("/workshop/customers", json={"name": "Kund AB"}).json()
    machine = as_(ADMIN).post("/workshop/machines", json={
        "machine_number": "MK-1", "model": "Volvo", "customer_id": customer["id"],
    }).json()
    part = as_(ADMIN).post("/workshop/parts", json={
        "article_number": "P-1", "name": "Filter", "initial_stock": 50,
    }).json()
    count = as_(ADMIN).post("/workshop/reconciliations", json={
        "part_id": part["id"], "actual_quantity": 50,
    }).json()
    warehouse = next(
        location for location in as_(ADMIN).get("/workshop/locations").json()
        if location["is_default"]
    )
    van = as_(ADMIN).post("/workshop/locations", json={
        "kind": "vehicle", "code": "BIL-1", "name": "Servicebil 1",
        "technician_id": str(users[TECH]),
    }).json()

    def new_order():
        return as_(ADMIN).post("/workshop/work-orders", json={
            "description": "Service", "machine_id": machine["id"],
        }).json()

    return {
        "as_": as_, "users": users, "customer": customer, "machine": machine,
        "part": part, "count": count, "new_order": new_order,
        "warehouse": warehouse, "van": van,
    }


def _call(shop, role, method, path, body=None, headers=None):
    client = shop["as_"](role)
    if method in ("get", "delete"):
        return getattr(client, method)(path, headers=headers)
    return getattr(client, method)(path, json=body, headers=headers)


CASES = {
    "create work order": (
        {ADMIN, OFFICE},
        lambda s: ("post", "/workshop/work-orders", {"description": "Nytt jobb"}),
    ),
    "assign work order": (
        {ADMIN, OFFICE},
        lambda s: ("patch", f"/workshop/work-orders/{s['new_order']()['id']}",
                   {"assigned_to": str(s["users"][TECH])}),
    ),
    "write work text": (
        {ADMIN, OFFICE, WAREHOUSE, TECH},
        lambda s: ("patch", f"/workshop/work-orders/{s['new_order']()['id']}",
                   {"work_text": "Bytt filter"}),
    ),
    "start the clock": (
        {ADMIN, WAREHOUSE, TECH},
        lambda s: ("post", f"/workshop/work-orders/{s['new_order']()['id']}/start", None),
    ),
    "withdraw material": (
        {ADMIN, WAREHOUSE, TECH},
        lambda s: ("post", "/workshop/withdrawals",
                   {"part_id": s["part"]["id"], "work_order_id": s["new_order"]()["id"],
                    "quantity": 1}),
    ),
    "mark invoiced": (
        {ADMIN, OFFICE},
        lambda s: ("post", f"/workshop/work-orders/{s['new_order']()['id']}/invoiced", None),
    ),
    "reopen": (
        {ADMIN, OFFICE},
        lambda s: ("post", f"/workshop/work-orders/{s['new_order']()['id']}/reopen", None),
    ),
    "create customer": (
        {ADMIN, OFFICE},
        lambda s: ("post", "/workshop/customers", {"name": f"Kund {uuid.uuid4().hex[:6]}"}),
    ),
    "create part": (
        {ADMIN, WAREHOUSE},
        lambda s: ("post", "/workshop/parts",
                   {"article_number": uuid.uuid4().hex[:10], "name": "Del"}),
    ),
    "change part price": (
        {ADMIN, WAREHOUSE},
        lambda s: ("patch", f"/workshop/parts/{s['part']['id']}", {"unit_price": "99.00"}),
    ),
    "receive goods": (
        {ADMIN, OFFICE, WAREHOUSE},
        lambda s: ("post", "/workshop/receipts",
                   {"part_id": s["part"]["id"], "quantity": 1},
                   {"Idempotency-Key": str(uuid.uuid4())}),
    ),
    "register a count": (
        {ADMIN, WAREHOUSE},
        lambda s: ("post", "/workshop/reconciliations",
                   {"part_id": s["part"]["id"], "actual_quantity": 3}),
    ),
    "review a count": (
        {ADMIN},
        lambda s: ("post", f"/workshop/reconciliations/{s['count']['id']}/review",
                   {"decision": "rejected"}),
    ),
    "read work orders": (
        set(TENANT_ROLES),
        lambda s: ("get", "/workshop/work-orders", None),
    ),
    "create location": (
        {ADMIN, WAREHOUSE},
        lambda s: ("post", "/workshop/locations",
                   {"kind": "shelf", "code": uuid.uuid4().hex[:8], "name": "Hylla",
                    "parent_id": s["warehouse"]["id"]}),
    ),
    "rename location": (
        {ADMIN, WAREHOUSE},
        lambda s: ("patch", f"/workshop/locations/{s['van']['id']}", {"name": "Bilen"}),
    ),
    "make location default": (
        {ADMIN, WAREHOUSE},
        lambda s: ("post", f"/workshop/locations/{s['warehouse']['id']}/default", None),
    ),
    "archive location": (
        {ADMIN, WAREHOUSE},
        lambda s: ("post", f"/workshop/locations/{s['van']['id']}/archive", None),
    ),
    "move stock": (
        {ADMIN, WAREHOUSE, TECH},
        lambda s: ("post", "/workshop/transfers",
                   {"part_id": s["part"]["id"], "from_location_id": s["warehouse"]["id"],
                    "to_location_id": s["van"]["id"], "quantity": 1},
                   {"Idempotency-Key": str(uuid.uuid4())}),
    ),
    "read locations": (
        set(TENANT_ROLES),
        lambda s: ("get", "/workshop/locations", None),
    ),
    "read stock balances": (
        set(TENANT_ROLES),
        lambda s: ("get", "/workshop/stock-balances", None),
    ),
    "read stock movements": (
        set(TENANT_ROLES),
        lambda s: ("get", "/workshop/stock-movements", None),
    ),
    "read transfers": (
        set(TENANT_ROLES),
        lambda s: ("get", "/workshop/transfers", None),
    ),
    "change part tracking": (
        {ADMIN, WAREHOUSE},
        lambda s: ("post", f"/workshop/parts/{s['part']['id']}/tracking",
                   {"tracking": "batch", "lots": [{
                       "location_id": s["warehouse"]["id"], "number": "B-1", "quantity": 50,
                   }]}),
    ),
    "correct a lot's best-before date": (
        {ADMIN, WAREHOUSE},
        lambda s: ("patch", f"/workshop/stock-lots/{uuid.uuid4()}", {"best_before": "2027-01-31"}),
    ),
    "read a part's lots": (
        set(TENANT_ROLES),
        lambda s: ("get", f"/workshop/parts/{s['part']['id']}/lots", None),
    ),
    "search lots": (
        set(TENANT_ROLES),
        lambda s: ("get", "/workshop/stock-lots?number=B-1", None),
    ),
    "list stock counts": (
        set(TENANT_ROLES),
        lambda s: ("get", "/workshop/stock-counts", None),
    ),
    "read a stock count": (
        set(TENANT_ROLES),
        lambda s: ("get", f"/workshop/stock-counts/{uuid.uuid4()}", None),
    ),
    "start a stock count": (
        {ADMIN, WAREHOUSE},
        lambda s: ("post", "/workshop/stock-counts", {"name": "Inventering", "kind": "full"}),
    ),
    "count in a stock count": (
        {ADMIN, WAREHOUSE},
        lambda s: ("post", f"/workshop/stock-counts/{uuid.uuid4()}/entries",
                   {"entries": [{"line_id": str(uuid.uuid4()), "quantity": 1}]}),
    ),
    "give a count line a reason": (
        {ADMIN, WAREHOUSE},
        lambda s: ("patch", f"/workshop/stock-counts/{uuid.uuid4()}/lines/{uuid.uuid4()}",
                   {"reason": "damaged"}),
    ),
    "register unknown goods in a count": (
        {ADMIN, WAREHOUSE},
        lambda s: ("post", f"/workshop/stock-counts/{uuid.uuid4()}/unknowns",
                   {"location_id": s["warehouse"]["id"], "description": "Blå slang", "quantity": 1}),
    ),
    "link unknown goods to a part": (
        {ADMIN, WAREHOUSE},
        lambda s: ("post", f"/workshop/stock-counts/{uuid.uuid4()}/unknowns/{uuid.uuid4()}/resolve",
                   {"resolution": "dismissed"}),
    ),
    "send a stock count for review": (
        {ADMIN, WAREHOUSE},
        lambda s: ("post", f"/workshop/stock-counts/{uuid.uuid4()}/submit", None),
    ),
    "send count lines for a recount": (
        {ADMIN},
        lambda s: ("post", f"/workshop/stock-counts/{uuid.uuid4()}/recount",
                   {"line_ids": [str(uuid.uuid4())]}),
    ),
    "approve a stock count": (
        {ADMIN},
        lambda s: ("post", f"/workshop/stock-counts/{uuid.uuid4()}/approve", None),
    ),
    "cancel a stock count": (
        {ADMIN, WAREHOUSE},
        lambda s: ("post", f"/workshop/stock-counts/{uuid.uuid4()}/cancel", None),
    ),
    "plan a work order": (
        {ADMIN, OFFICE},
        lambda s: ("patch", f"/workshop/work-orders/{s['new_order']()['id']}",
                   {"priority": "urgent", "planned_date": "2026-12-07"}),
    ),
    "register travel": (
        {ADMIN, OFFICE, WAREHOUSE, TECH},
        lambda s: ("post", f"/workshop/work-orders/{s['new_order']()['id']}/charges",
                   {"kind": "mileage", "quantity": 12}),
    ),
    "remove travel": (
        {ADMIN, OFFICE, WAREHOUSE, TECH},
        lambda s: ("delete", f"/workshop/work-orders/{s['new_order']()['id']}/charges/{uuid.uuid4()}", None),
    ),
    "add a photo": (
        {ADMIN, OFFICE, WAREHOUSE, TECH},
        lambda s: ("post", f"/workshop/work-orders/{s['new_order']()['id']}/photos", None),
    ),
    "remove a photo": (
        {ADMIN, OFFICE, WAREHOUSE, TECH},
        lambda s: ("delete", f"/workshop/work-orders/{s['new_order']()['id']}/photos/{uuid.uuid4()}", None),
    ),
    "view a photo": (
        set(TENANT_ROLES),
        lambda s: ("get", f"/workshop/work-orders/{s['new_order']()['id']}/photos/{uuid.uuid4()}", None),
    ),
    "edit a customer": (
        {ADMIN, OFFICE},
        lambda s: ("patch", f"/workshop/customers/{s['customer']['id']}", {"phone": "070-174 06 99"}),
    ),
    "archive a customer": (
        {ADMIN, OFFICE},
        lambda s: ("post", f"/workshop/customers/{s['customer']['id']}/archive", None),
    ),
    "restore a customer": (
        {ADMIN, OFFICE},
        lambda s: ("post", f"/workshop/customers/{s['customer']['id']}/restore", None),
    ),
    "edit a machine": (
        {ADMIN, OFFICE},
        lambda s: ("patch", f"/workshop/machines/{s['machine']['id']}", {"registration_number": "ABC 123"}),
    ),
    "archive a machine": (
        {ADMIN, OFFICE},
        lambda s: ("post", f"/workshop/machines/{s['machine']['id']}/archive", None),
    ),
    "restore a machine": (
        {ADMIN, OFFICE},
        lambda s: ("post", f"/workshop/machines/{s['machine']['id']}/restore", None),
    ),
    "view prices": (
        set(TENANT_ROLES),
        lambda s: ("get", "/workshop/prices", None),
    ),
    "set prices": (
        {ADMIN, OFFICE},
        lambda s: ("put", "/workshop/prices", {"hourly_rate": "950", "vat_percent": "25"}),
    ),
    "set an order's hourly rate": (
        {ADMIN, OFFICE},
        lambda s: ("patch", f"/workshop/work-orders/{s['new_order']()['id']}", {"hourly_rate": "800"}),
    ),
    "adjust a travel row": (
        {ADMIN, OFFICE},
        lambda s: ("patch", f"/workshop/work-orders/{s['new_order']()['id']}/charges/{uuid.uuid4()}",
                   {"quantity": 2}),
    ),
    "set a part's price on an order": (
        {ADMIN, OFFICE},
        lambda s: ("put", f"/workshop/work-orders/{s['new_order']()['id']}/parts/{s['part']['id']}/price",
                   {"unit_price": "100"}),
    ),
    "machine history": (
        set(TENANT_ROLES),
        lambda s: ("get", f"/workshop/machines/{s['machine']['id']}/history", None),
    ),
    "service report PDF": (
        set(TENANT_ROLES),
        lambda s: ("get", f"/workshop/work-orders/{s['new_order']()['id']}/service-report.pdf", None),
    ),
    "invoice basis PDF": (
        set(TENANT_ROLES),
        lambda s: ("get", f"/workshop/work-orders/{s['new_order']()['id']}/invoice-basis.pdf", None),
    ),
    "stock value list": (
        set(TENANT_ROLES),
        lambda s: ("get", "/workshop/reports/stock-value.xlsx", None),
    ),
    "stock count report": (
        set(TENANT_ROLES),
        lambda s: ("get", f"/workshop/stock-counts/{uuid.uuid4()}/report.csv", None),
    ),
    "view the ERP settings": (
        {ADMIN, OFFICE},
        lambda s: ("get", "/workshop/integration/settings", None),
    ),
    "save the ERP settings": (
        {ADMIN, OFFICE},
        lambda s: ("put", "/workshop/integration/settings", {"config": {}}),
    ),
    "import from the ERP": (
        {ADMIN, OFFICE},
        lambda s: ("post", "/workshop/integration/import/customers", None),
    ),
    "export to the ERP": (
        {ADMIN, OFFICE},
        lambda s: ("post", "/workshop/integration/export/customers", None),
    ),
    "invoices waiting for the ERP": (
        {ADMIN, OFFICE},
        lambda s: ("get", "/workshop/integration/invoices/pending", None),
    ),
    "ERP runs": (
        {ADMIN, OFFICE},
        lambda s: ("get", "/workshop/integration/runs", None),
    ),
    "an ERP run's file": (
        {ADMIN, OFFICE},
        lambda s: ("get", f"/workshop/integration/runs/{uuid.uuid4()}/file", None),
    ),
    "repeat an ERP export": (
        {ADMIN, OFFICE},
        lambda s: ("post", f"/workshop/integration/runs/{uuid.uuid4()}/repeat", None),
    ),
}


@pytest.mark.parametrize("case", sorted(CASES))
@pytest.mark.parametrize("role", TENANT_ROLES, ids=lambda role: role.value)
def test_role_may_or_may_not_call_endpoint(shop, case, role):
    allowed, request = CASES[case]
    method, path, body, *rest = request(shop)
    headers = rest[0] if rest else None

    response = _call(shop, role, method, path, body, headers)

    if role in allowed:
        assert response.status_code != 403, (case, role, response.text)
    else:
        assert response.status_code == 403, (case, role, response.status_code)


def test_office_may_not_start_a_technicians_clock_but_may_reassign(shop):
    order = shop["new_order"]()
    as_ = shop["as_"]

    assert as_(OFFICE).post(f"/workshop/work-orders/{order['id']}/start").status_code == 403
    assigned = as_(OFFICE).patch(
        f"/workshop/work-orders/{order['id']}",
        json={"assigned_to": str(shop["users"][WAREHOUSE])},
    )
    assert assigned.status_code == 200


def test_warehouse_worker_can_be_assigned_a_job(shop):
    technicians = shop["as_"](OFFICE).get("/workshop/technicians").json()

    assert {t["id"] for t in technicians} == {
        str(shop["users"][role]) for role in (ADMIN, WAREHOUSE, TECH)
    }


def test_viewer_cannot_change_a_work_order_even_with_no_fields(shop):
    order = shop["new_order"]()

    response = shop["as_"](VIEWER).patch(f"/workshop/work-orders/{order['id']}", json={})

    assert response.status_code == 403


def test_customer_admin_holds_every_workshop_permission():
    workshop = {
        Permission.VIEW_DATA, Permission.WORK_ON_JOBS, Permission.MANAGE_WORK_ORDERS,
        Permission.INVOICE, Permission.MANAGE_REGISTRY, Permission.MANAGE_PARTS,
        Permission.RECEIVE_GOODS, Permission.MOVE_STOCK, Permission.COUNT_STOCK,
        Permission.APPROVE_COUNTS,
    }
    assert workshop <= ROLE_PERMISSIONS[ADMIN]


def test_only_administrators_approve_stock_counts():
    """Warehouse workers count; an administrator or the workshop manager
    approves (segregation of duties)."""
    holders = {role for role in UserRole if has_permission(role, Permission.APPROVE_COUNTS)}

    assert holders == {UserRole.PLATFORM_ADMIN, ADMIN, UserRole.WORKSHOP_MANAGER}


def test_only_admins_and_workshop_managers_manage_users():
    holders = {role for role in UserRole if has_permission(role, Permission.MANAGE_USERS)}

    assert holders == {UserRole.PLATFORM_ADMIN, ADMIN, UserRole.WORKSHOP_MANAGER}


def test_workshop_manager_sees_no_audit_log_or_problem_reports():
    """The workshop manager has the administrator's workshop permissions
    but not the audit log or the problem reports."""
    for permission in (Permission.VIEW_AUDIT_LOG, Permission.MANAGE_FEEDBACK):
        holders = {role for role in UserRole if has_permission(role, permission)}
        assert holders == {UserRole.PLATFORM_ADMIN, ADMIN}
    assert ROLE_PERMISSIONS[UserRole.WORKSHOP_MANAGER] == ROLE_PERMISSIONS[ADMIN] - {
        Permission.VIEW_AUDIT_LOG, Permission.MANAGE_FEEDBACK,
    }


def test_workshop_manager_adds_users_below_them_in_their_own_company(client):
    from app.security.dependencies import CurrentUser, get_current_user
    from app.tenants.db_models import TenantDB

    with TestingSessionLocal() as db:
        tenant = TenantDB(id=uuid.uuid4(), name="Agro", slug=f"a-{uuid.uuid4().hex[:6]}")
        other = TenantDB(id=uuid.uuid4(), name="Annan", slug=f"o-{uuid.uuid4().hex[:6]}")
        db.add_all([tenant, other])
        db.commit()
        tenant_id, other_id = tenant.id, other.id
        manager_id = create_user(db, tenant_id, role=UserRole.WORKSHOP_MANAGER.value).id
        admin_id = create_user(db, tenant_id, role=ADMIN.value).id
        stranger_id = create_user(db, other_id, role=OFFICE.value).id

    client.app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        user_id=str(manager_id), role=UserRole.WORKSHOP_MANAGER, tenant_id=str(tenant_id),
    )

    for role in TENANT_MANAGED_ROLES:
        created = client.post("/users", json={
            "email": f"{role.value}@agro.se", "password": "Starkt-Lösen-2026", "role": role.value,
            "tenant_id": str(other_id),
        })
        assert created.status_code == 200, created.text
        # Always the manager's own company, whatever the request says.
        assert created.json()["tenant_id"] == str(tenant_id)
    for role in (ADMIN, UserRole.WORKSHOP_MANAGER):
        refused = client.post("/users", json={
            "email": f"x-{role.value}@agro.se", "password": "Starkt-Lösen-2026", "role": role.value,
        })
        assert refused.status_code == 403

    listed = client.get("/users")
    assert listed.status_code == 200
    assert {user["tenant_id"] for user in listed.json()} == {str(tenant_id)}
    # Not the administrator, not someone in another company.
    assert client.patch(f"/users/{admin_id}/status", json={"is_active": False}).status_code == 403
    assert client.patch(f"/users/{stranger_id}/role", json={"role": "viewer"}).status_code == 403
    assert client.get("/audit-log").status_code == 403
    assert client.get("/feedback").status_code == 403
    assert client.get("/feedback/count").status_code == 403


def test_customer_admin_can_make_a_workshop_manager(client):
    from app.security.dependencies import CurrentUser, get_current_user
    from app.tenants.db_models import TenantDB

    with TestingSessionLocal() as db:
        tenant = TenantDB(id=uuid.uuid4(), name="Firma", slug=f"f-{uuid.uuid4().hex[:6]}")
        db.add(tenant)
        db.commit()
        tenant_id = tenant.id
        admin_id = create_user(db, tenant_id, role=ADMIN.value).id
        office_id = create_user(db, tenant_id, role=OFFICE.value).id

    client.app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        user_id=str(admin_id), role=ADMIN, tenant_id=str(tenant_id),
    )
    promoted = client.patch(f"/users/{office_id}/role", json={"role": "workshop_manager"})
    assert promoted.status_code == 200, promoted.text
    assert promoted.json()["role"] == "workshop_manager"


def test_unknown_role_has_no_permissions():
    assert not has_permission("superuser", Permission.VIEW_DATA)


def test_customer_admin_can_create_the_new_roles_but_not_another_admin(client):
    from app.security.dependencies import CurrentUser, get_current_user
    from app.tenants.db_models import TenantDB

    with TestingSessionLocal() as db:
        tenant = TenantDB(id=uuid.uuid4(), name="Firma", slug=f"f-{uuid.uuid4().hex[:6]}")
        db.add(tenant)
        db.commit()
        tenant_id = tenant.id
        admin_id = create_user(db, tenant_id, role=ADMIN.value).id

    client.app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        user_id=str(admin_id), role=ADMIN, tenant_id=str(tenant_id),
    )

    for role in TENANT_MANAGED_ROLES:
        created = client.post("/users", json={
            "email": f"{role.value}@firma.se", "password": "Starkt-Lösen-2026", "role": role.value,
        })
        assert created.status_code == 200, created.text
        assert created.json()["tenant_id"] == str(tenant_id)

    refused = client.post("/users", json={
        "email": "admin2@firma.se", "password": "Starkt-Lösen-2026", "role": ADMIN.value,
    })
    assert refused.status_code == 403


def test_a_company_never_loses_its_last_active_administrator(client):
    """Even the platform administrator cannot demote or deactivate the only
    active administrator of a company; with a second one it works."""
    from app.security.dependencies import CurrentUser, get_current_user
    from app.tenants.db_models import TenantDB

    with TestingSessionLocal() as db:
        tenant = TenantDB(id=uuid.uuid4(), name="Firma", slug=f"f-{uuid.uuid4().hex[:6]}")
        db.add(tenant)
        db.commit()
        tenant_id = tenant.id
        only_admin = create_user(db, tenant_id, role=ADMIN.value).id
        second = create_user(db, tenant_id, role=OFFICE.value).id
        platform = create_user(db, None, role=UserRole.PLATFORM_ADMIN.value).id

    client.app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        user_id=str(platform), role=UserRole.PLATFORM_ADMIN, tenant_id=None,
    )

    demoted = client.patch(f"/users/{only_admin}/role", json={"role": OFFICE.value})
    assert demoted.status_code == 409
    assert "minst en aktiv administratör" in demoted.json()["detail"]
    deactivated = client.patch(f"/users/{only_admin}/status", json={"is_active": False})
    assert deactivated.status_code == 409

    # Keeping the role is always fine.
    assert client.patch(f"/users/{only_admin}/role", json={"role": ADMIN.value}).status_code == 200

    # A second administrator: now the first one may step down.
    assert client.patch(f"/users/{second}/role", json={"role": ADMIN.value}).status_code == 200
    assert client.patch(f"/users/{only_admin}/status", json={"is_active": False}).status_code == 200
    # ...but not the last one left.
    assert client.patch(f"/users/{second}/role", json={"role": OFFICE.value}).status_code == 409
