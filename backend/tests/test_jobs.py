"""The technician's job flow: customers, machine cards, timing, material,
completion for invoicing and invoicing."""

import uuid

from datetime import datetime, timedelta, timezone
from decimal import Decimal

import pytest
from sqlalchemy import select

from conftest import TestingSessionLocal

from app.security.permissions import UserRole
from app.workshop.work_order_service import billable_hours
from app.workshop.models import PartDB, WorkSessionDB

from test_workshop import act_as, create_tenant, create_user


ADMIN, TECH, VIEWER = UserRole.CUSTOMER_ADMIN, UserRole.TECHNICIAN, UserRole.VIEWER


@pytest.fixture
def shop(client):
    """A tenant with an admin, two technicians and a viewer."""
    with TestingSessionLocal() as db:
        tenant_id = create_tenant(db).id
        users = {
            "admin": create_user(db, tenant_id, role=ADMIN.value).id,
            "tech": create_user(db, tenant_id, role=TECH.value).id,
            "tech2": create_user(db, tenant_id, role=TECH.value).id,
            "viewer": create_user(db, tenant_id, role=VIEWER.value).id,
        }
    roles = {"admin": ADMIN, "tech": TECH, "tech2": TECH, "viewer": VIEWER}

    def as_(who):
        act_as(client, roles[who], tenant_id, users[who])
        return client

    return tenant_id, users, as_


def make_machine(as_, number="MK-1042"):
    api = as_("admin")
    customer = api.post("/workshop/customers", json={
        "name": "Ekholms Åkeri AB", "phone": "070-174 06 11",
        "address": "Industrivägen 4, Enköping",
    })
    assert customer.status_code == 201, customer.text
    machine = api.post("/workshop/machines", json={
        "machine_number": number, "model": "Volvo L60H", "year": 2018,
        "customer_id": customer.json()["id"],
    })
    assert machine.status_code == 201, machine.text
    return customer.json(), machine.json()


def shelf(as_, code):
    """The active shelf `code` in the default warehouse, created if needed."""
    api = as_("admin")
    locations = api.get("/workshop/locations").json()
    for location in locations:
        if location["code"] == code and location["archived_at"] is None:
            return location
    warehouse = next(location for location in locations if location["is_default"])
    response = api.post("/workshop/locations", json={
        "kind": "shelf", "code": code, "name": f"Hylla {code}", "parent_id": warehouse["id"],
    })
    assert response.status_code == 201, response.text
    return response.json()


def make_part(as_, stock=5, price="1450.00", number=None):
    response = as_("admin").post("/workshop/parts", json={
        "article_number": number or uuid.uuid4().hex[:8],
        "name": "Bromsskiva fram", "initial_stock": stock,
        "unit_price": price, "default_location_id": shelf(as_, "14B")["id"],
    })
    assert response.status_code == 201, response.text
    return response.json()


def make_order(as_, machine_id=None, assigned_to=None, **extra):
    body = {"description": "Gnissel från bromsar", **extra}
    if machine_id:
        body["machine_id"] = machine_id
    if assigned_to:
        body["assigned_to"] = str(assigned_to)
    response = as_("admin").post("/workshop/work-orders", json=body)
    assert response.status_code == 201, response.text
    return response.json()


def shift_clock(work_order_id, seconds):
    """Pretend the running work session was started `seconds` ago."""
    with TestingSessionLocal() as db:
        session = db.scalar(select(WorkSessionDB).where(
            WorkSessionDB.work_order_id == uuid.UUID(work_order_id),
            WorkSessionDB.started_at.is_not(None),
            WorkSessionDB.ended_at.is_(None),
        ))
        session.started_at = datetime.now(timezone.utc) - timedelta(seconds=seconds)
        db.commit()


# -------------------------
# Rules
# -------------------------

@pytest.mark.parametrize("seconds, hours", [
    (0, "0.25"), (1, "0.25"), (900, "0.25"), (901, "0.5"), (3600, "1"), (4500, "1.25"),
])
def test_every_started_quarter_is_billed(seconds, hours):
    assert billable_hours(seconds) == Decimal(hours)


# -------------------------
# Customers and machine cards
# -------------------------

def test_admin_creates_customer_and_machine_card(shop):
    _, _, as_ = shop
    customer, machine = make_machine(as_)

    assert machine["customer_id"] == customer["id"]
    assert as_("tech").get("/workshop/machines").json()[0]["machine_number"] == "MK-1042"
    assert as_("viewer").get("/workshop/customers").json()[0]["phone"] == "070-174 06 11"


def test_machine_number_is_unique_per_tenant_ignoring_case(shop):
    _, _, as_ = shop
    customer, _ = make_machine(as_)
    response = as_("admin").post("/workshop/machines", json={
        "machine_number": "mk-1042", "model": "X", "customer_id": customer["id"],
    })
    assert response.status_code == 409


def test_technician_cannot_create_customers_or_machines(shop):
    _, _, as_ = shop
    api = as_("tech")
    assert api.post("/workshop/customers", json={"name": "X"}).status_code == 403
    assert api.post("/workshop/machines", json={
        "machine_number": "MK-1", "model": "X", "customer_id": str(uuid.uuid4()),
    }).status_code == 403


def test_machine_cannot_belong_to_other_tenants_customer(shop, client):
    _, _, as_ = shop
    customer, _ = make_machine(as_)

    with TestingSessionLocal() as db:
        other_id = create_tenant(db, name="Other").id
        other_admin_id = create_user(db, other_id, role=ADMIN.value).id
    act_as(client, ADMIN, other_id, other_admin_id)

    response = client.post("/workshop/machines", json={
        "machine_number": "MK-9", "model": "X", "customer_id": customer["id"],
    })
    assert response.status_code == 404
    assert client.get("/workshop/customers").json() == []


# -------------------------
# Work orders
# -------------------------

def test_order_numbers_are_generated_when_left_out(shop):
    _, _, as_ = shop
    first = make_order(as_)
    second = make_order(as_)
    assert (first["order_number"], second["order_number"]) == ("1001", "1002")
    assert first["status"] == "open"


def test_assignee_must_be_technician_in_same_tenant(shop, client):
    _, users, as_ = shop
    response = as_("admin").post("/workshop/work-orders", json={
        "assigned_to": str(users["viewer"]),
    })
    assert response.status_code == 422

    with TestingSessionLocal() as db:
        other_id = create_tenant(db, name="Other").id
        stranger_id = create_user(db, other_id, role=TECH.value).id
    response = as_("admin").post("/workshop/work-orders", json={
        "assigned_to": str(stranger_id),
    })
    assert response.status_code == 422


def test_detail_shows_customer_machine_and_history(shop):
    _, users, as_ = shop
    customer, machine = make_machine(as_)
    earlier = make_order(as_, machine["id"], users["tech"])
    as_("tech").post(f"/workshop/work-orders/{earlier['id']}/complete",
                     json={"work_text": "Kamrem bytt."})
    order = make_order(as_, machine["id"], users["tech"])

    detail = as_("tech").get(f"/workshop/work-orders/{order['id']}").json()

    assert detail["customer"]["name"] == customer["name"]
    assert detail["customer"]["phone"] == "070-174 06 11"
    assert detail["machine"]["machine_number"] == "MK-1042"
    assert [h["text"] for h in detail["machine_history"]] == ["Kamrem bytt."]
    assert detail["lines"] == []


def test_detail_of_other_tenants_order_is_not_found(shop, client):
    _, _, as_ = shop
    order = make_order(as_)
    with TestingSessionLocal() as db:
        other_id = create_tenant(db, name="Other").id
        other_admin_id = create_user(db, other_id, role=ADMIN.value).id
    act_as(client, ADMIN, other_id, other_admin_id)
    assert client.get(f"/workshop/work-orders/{order['id']}").status_code == 404
    assert client.post(f"/workshop/work-orders/{order['id']}/start").status_code == 404


# -------------------------
# The technician's day
# -------------------------

def test_full_job_from_open_to_invoiced(shop):
    _, users, as_ = shop
    _, machine = make_machine(as_)
    part = make_part(as_, stock=5, price="1450.00")
    order = make_order(as_, machine["id"])
    tech = as_("tech")

    started = tech.post(f"/workshop/work-orders/{order['id']}/start").json()
    assert started["status"] == "in_progress"
    assert started["assigned_to"] == str(users["tech"])  # took the free job

    assert tech.post("/workshop/withdrawals", json={
        "part_id": part["id"], "work_order_id": order["id"], "quantity": 2,
    }).status_code == 201
    tech.patch(f"/workshop/work-orders/{order['id']}", json={"work_text": "Bytt skivor"})

    shift_clock(order["id"], 3700)  # 1 h 1 min 40 s -> 1.25 h
    done = tech.post(f"/workshop/work-orders/{order['id']}/complete",
                     json={"work_text": "Bytt bromsskivor fram, provkört."})
    assert done.status_code == 200, done.text
    done = done.json()
    assert done["status"] == "completed"
    assert done["timer_started_at"] is None
    assert Decimal(done["billed_hours"]) == Decimal("1.25")
    assert done["completed_by"] == str(users["tech"])

    detail = as_("admin").get(f"/workshop/work-orders/{order['id']}").json()
    [line] = detail["lines"]
    assert line["quantity"] == 2 and line["location"] == "14B"
    assert Decimal(detail["parts_amount"]) == Decimal("2900")
    assert Decimal(detail["labor_amount"]) == Decimal("1.25") * Decimal("895")
    assert Decimal(detail["total_amount"]) == Decimal("2900") + Decimal("1118.75")
    assert detail["work_order"]["work_text"] == "Bytt bromsskivor fram, provkört."

    # The job is closed for more material.
    assert tech.post("/workshop/withdrawals", json={
        "part_id": part["id"], "work_order_id": order["id"], "quantity": 1,
    }).status_code == 409

    adjusted = as_("admin").patch(f"/workshop/work-orders/{order['id']}",
                                  json={"billed_hours": "1.5"})
    assert Decimal(adjusted.json()["billed_hours"]) == Decimal("1.5")

    invoiced = as_("admin").post(f"/workshop/work-orders/{order['id']}/invoiced").json()
    assert invoiced["status"] == "invoiced"
    assert invoiced["invoiced_by"] == str(users["admin"])
    assert as_("admin").post(f"/workshop/work-orders/{order['id']}/reopen").status_code == 409


def test_pause_keeps_worked_time(shop):
    _, users, as_ = shop
    order = make_order(as_, assigned_to=users["tech"])
    tech = as_("tech")
    tech.post(f"/workshop/work-orders/{order['id']}/start")
    shift_clock(order["id"], 600)

    paused = tech.post(f"/workshop/work-orders/{order['id']}/pause").json()
    assert paused["status"] == "paused"
    assert paused["timer_started_at"] is None
    assert 600 <= paused["worked_seconds"] < 610

    resumed = tech.post(f"/workshop/work-orders/{order['id']}/start").json()
    assert resumed["status"] == "in_progress"
    assert resumed["worked_seconds"] == paused["worked_seconds"]


def test_technician_cannot_work_on_someone_elses_job(shop):
    _, users, as_ = shop
    order = make_order(as_, assigned_to=users["tech"])
    other = as_("tech2")
    for action in ("start", "pause"):
        assert other.post(f"/workshop/work-orders/{order['id']}/{action}").status_code == 403
    assert other.post(f"/workshop/work-orders/{order['id']}/complete", json={}).status_code == 403
    assert other.patch(f"/workshop/work-orders/{order['id']}",
                       json={"work_text": "x"}).status_code == 403


def test_only_the_office_assigns_and_adjusts_hours(shop):
    _, users, as_ = shop
    order = make_order(as_, assigned_to=users["tech"])
    tech = as_("tech")
    assert tech.patch(f"/workshop/work-orders/{order['id']}",
                      json={"assigned_to": str(users["tech2"])}).status_code == 403
    assert tech.patch(f"/workshop/work-orders/{order['id']}",
                      json={"billed_hours": "9"}).status_code == 403
    # Hours can only be adjusted on a completed job.
    assert as_("admin").patch(f"/workshop/work-orders/{order['id']}",
                              json={"billed_hours": "2"}).status_code == 409


def test_viewer_cannot_run_the_job_flow(shop):
    _, _, as_ = shop
    order = make_order(as_)
    viewer = as_("viewer")
    assert viewer.post(f"/workshop/work-orders/{order['id']}/start").status_code == 403
    assert viewer.post("/workshop/returns", json={
        "part_id": str(uuid.uuid4()), "work_order_id": order["id"], "quantity": 1,
    }).status_code == 403
    assert viewer.get(f"/workshop/work-orders/{order['id']}").status_code == 200


def test_invoicing_requires_a_completed_job(shop):
    _, _, as_ = shop
    order = make_order(as_)
    assert as_("admin").post(f"/workshop/work-orders/{order['id']}/invoiced").status_code == 409
    assert as_("tech").post(f"/workshop/work-orders/{order['id']}/invoiced").status_code == 403


def test_reopened_job_takes_material_again(shop):
    _, users, as_ = shop
    part = make_part(as_)
    order = make_order(as_, assigned_to=users["tech"])
    as_("tech").post(f"/workshop/work-orders/{order['id']}/complete", json={})
    reopened = as_("admin").post(f"/workshop/work-orders/{order['id']}/reopen").json()
    assert reopened["status"] == "paused" and reopened["billed_hours"] is None
    assert as_("tech").post("/workshop/withdrawals", json={
        "part_id": part["id"], "work_order_id": order["id"], "quantity": 1,
    }).status_code == 201


# -------------------------
# Material
# -------------------------

def test_return_puts_unused_material_back(shop):
    _, users, as_ = shop
    part = make_part(as_, stock=5)
    order = make_order(as_, assigned_to=users["tech"])
    tech = as_("tech")
    tech.post("/workshop/withdrawals", json={
        "part_id": part["id"], "work_order_id": order["id"], "quantity": 3,
    })

    too_many = tech.post("/workshop/returns", json={
        "part_id": part["id"], "work_order_id": order["id"], "quantity": 4,
    })
    assert too_many.status_code == 409

    returned = tech.post("/workshop/returns", json={
        "part_id": part["id"], "work_order_id": order["id"], "quantity": 2,
    })
    assert returned.status_code == 201, returned.text

    with TestingSessionLocal() as db:
        assert db.get(PartDB, uuid.UUID(part["id"])).stock_quantity == 4
    [line] = tech.get(f"/workshop/work-orders/{order['id']}").json()["lines"]
    assert line["quantity"] == 1


def test_receipt_for_a_repair_goes_straight_onto_the_work_order(shop):
    _, _, as_ = shop
    part = make_part(as_, stock=2)
    order = make_order(as_)
    response = as_("admin").post(
        "/workshop/receipts",
        json={"part_id": part["id"], "quantity": 1, "work_order_id": order["id"]},
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert response.status_code == 201, response.text
    assert response.json()["work_order_id"] == order["id"]

    with TestingSessionLocal() as db:
        assert db.get(PartDB, uuid.UUID(part["id"])).stock_quantity == 2
    [line] = as_("admin").get(f"/workshop/work-orders/{order['id']}").json()["lines"]
    assert line["quantity"] == 1


def test_receipt_goes_to_the_chosen_location(shop):
    _, _, as_ = shop
    part = make_part(as_, stock=2)
    other = shelf(as_, "2A")
    response = as_("admin").post(
        "/workshop/receipts",
        json={"part_id": part["id"], "quantity": 3, "location_id": other["id"]},
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert response.status_code == 201, response.text
    assert response.json()["location_id"] == other["id"]
    [listed] = as_("tech").get("/workshop/parts").json()
    assert listed["stock_quantity"] == 5
    # The part is still kept on 14B; 2A now holds some of it too.
    assert listed["location"] == "14B"
    assert {(b["location_code"], b["quantity"]) for b in listed["stock_balances"]} == {
        ("14B", 2), ("2A", 3),
    }


def test_office_sets_price_and_default_location(shop):
    _, _, as_ = shop
    part = make_part(as_)
    updated = as_("admin").patch(f"/workshop/parts/{part['id']}", json={
        "unit_price": "99.50", "default_location_id": shelf(as_, "1C")["id"],
    })
    assert updated.status_code == 200
    assert Decimal(updated.json()["unit_price"]) == Decimal("99.50")
    assert updated.json()["location"] == "1C"
    assert as_("tech").patch(f"/workshop/parts/{part['id']}",
                             json={"unit_price": "1"}).status_code == 403


def test_technicians_list_contains_only_active_workers(shop):
    _, users, as_ = shop
    ids = {row["id"] for row in as_("tech").get("/workshop/technicians").json()}
    assert ids == {str(users["admin"]), str(users["tech"]), str(users["tech2"])}
