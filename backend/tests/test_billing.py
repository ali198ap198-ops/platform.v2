"""Office and billing: the company's prices, customer rates, discounts and
terms, archiving customers and machines, the office's adjustments in the
billing queue, and the frozen invoice basis."""

import uuid

from decimal import Decimal

import pytest
from alembic import command
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from conftest import TestingSessionLocal, alembic_config, test_engine

from app.core.config import settings
from app.security.permissions import UserRole

from test_jobs import make_machine, make_order, make_part, shift_clock, shop  # noqa: F401
from test_workshop import act_as, create_tenant, create_user


@pytest.fixture
def office(shop, client):
    """An office user in the shop's tenant; returns a function that acts
    as them."""
    tenant_id, _, _ = shop
    with TestingSessionLocal() as db:
        office_id = create_user(db, tenant_id, role=UserRole.OFFICE.value).id

    def as_office():
        act_as(client, UserRole.OFFICE, tenant_id, office_id)
        return client

    as_office.id = office_id
    return as_office


def detail(as_, order, who="admin"):
    response = as_(who).get(f"/workshop/work-orders/{order['id']}")
    assert response.status_code == 200, response.text
    return response.json()


def ok(response, code=200):
    assert response.status_code == code, response.text
    return response.json()


def finished_job(as_, users, hours_seconds=3600, part=None, quantity=2, machine_id=None):
    """A job the technician worked on and completed, with `quantity` of
    `part` on it."""
    order = make_order(as_, assigned_to=users["tech"], machine_id=machine_id)
    ok(as_("tech").post(f"/workshop/work-orders/{order['id']}/start"))
    shift_clock(order["id"], hours_seconds)
    if part is not None:
        ok(as_("tech").post("/workshop/withdrawals", json={
            "part_id": part["id"], "work_order_id": order["id"], "quantity": quantity,
        }), 201)
    ok(as_("tech").post(f"/workshop/work-orders/{order['id']}/complete", json={"work_text": "Bytt skivor."}))
    return order


def set_prices(client, **prices):
    body = {"hourly_rate": "895", "travel_rate": None, "callout_fee": None, "mileage_rate": None,
            "vat_percent": "25", **prices}
    return client.put("/workshop/prices", json=body)


def audit(as_, action):
    return as_("admin").get("/audit-log", params={"action": action}).json()


# -------------------------
# The company's prices
# -------------------------

def test_the_company_starts_with_the_configured_prices_and_sets_its_own(shop, office):
    _, _, as_ = shop
    first = ok(as_("viewer").get("/workshop/prices"))
    assert first["configured"] is False
    assert Decimal(first["hourly_rate"]) == Decimal(str(settings.WORKSHOP_HOURLY_RATE))
    assert Decimal(first["vat_percent"]) == Decimal("25")

    saved = ok(set_prices(office(), hourly_rate="950", callout_fee="450", mileage_rate="3.50"))
    assert saved["configured"] is True
    assert (saved["hourly_rate"], saved["callout_fee"], saved["mileage_rate"]) == ("950.00", "450.00", "3.50")
    assert saved["updated_by"] == str(office.id)

    log = audit(as_, "prices.changed")
    assert log[0]["details"]["changes"]["hourly_rate"] == {"from": "895.00", "to": "950.00"}
    assert log[0]["details"]["changes"]["callout_fee"] == {"from": None, "to": "450.00"}

    # Saving the same prices again changes nothing in the log.
    ok(set_prices(office(), hourly_rate="950", callout_fee="450", mileage_rate="3.50"))
    assert len(audit(as_, "prices.changed")) == 1


@pytest.mark.parametrize("prices", [
    {"vat_percent": "101"}, {"hourly_rate": "-1"}, {"mileage_rate": "1.005"}, {"hourly_rate": None},
])
def test_impossible_prices_are_refused(shop, office, prices):
    assert set_prices(office(), **prices).status_code == 422


def test_prices_belong_to_one_company(shop, office, client):
    ok(set_prices(office(), hourly_rate="1200"))
    with TestingSessionLocal() as db:
        other = create_tenant(db, name="Annan").id
        other_admin = create_user(db, other, role=UserRole.CUSTOMER_ADMIN.value).id
    act_as(client, UserRole.CUSTOMER_ADMIN, other, other_admin)
    assert ok(client.get("/workshop/prices"))["configured"] is False


# -------------------------
# Rates, discounts and VAT
# -------------------------

def test_the_hourly_rate_is_the_orders_then_the_customers_then_the_companys(shop, office):
    _, users, as_ = shop
    customer, machine = make_machine(as_)
    ok(set_prices(office(), hourly_rate="900"))
    order = finished_job(as_, users, hours_seconds=3600, machine_id=machine["id"])

    basis = detail(as_, order)["basis"]
    assert (basis["hourly_rate"], basis["rate_source"]) == ("900.00", "company")

    ok(office().patch(f"/workshop/customers/{customer['id']}", json={"hourly_rate": "850"}))
    basis = detail(as_, order)["basis"]
    assert (basis["hourly_rate"], basis["rate_source"]) == ("850.00", "customer")

    ok(office().patch(f"/workshop/work-orders/{order['id']}", json={"hourly_rate": "700"}))
    seen = detail(as_, order)
    assert (seen["basis"]["hourly_rate"], seen["basis"]["rate_source"]) == ("700.00", "order")
    assert seen["work_order"]["hourly_rate"] == "700.00"
    labor = seen["basis"]["lines"][0]
    assert (labor["kind"], labor["quantity"], labor["amount"], labor["price_adjusted"]) == (
        "labor", 1, "700.00", True,
    )
    log = audit(as_, "work_order.rate_adjusted")
    assert (log[0]["details"]["from"], log[0]["details"]["to"]) == (None, "700.00")

    # Back to the customer's rate.
    ok(office().patch(f"/workshop/work-orders/{order['id']}", json={"hourly_rate": None}))
    assert detail(as_, order)["basis"]["rate_source"] == "customer"


def test_the_basis_has_discount_on_parts_and_vat(shop, office):
    _, users, as_ = shop
    customer, machine = make_machine(as_)
    ok(office().patch(f"/workshop/customers/{customer['id']}", json={"parts_discount_percent": "10"}))
    ok(set_prices(office(), hourly_rate="895", mileage_rate="3.50"))
    disc = make_part(as_, stock=5, price="1450.00")
    order = finished_job(as_, users, hours_seconds=4000, part=disc, quantity=2, machine_id=machine["id"])
    ok(office().post(f"/workshop/work-orders/{order['id']}/charges", json={"kind": "mileage", "quantity": "84.5"}), 201)

    seen = detail(as_, order)
    basis = seen["basis"]
    assert [line["kind"] for line in basis["lines"]] == ["labor", "mileage", "part"]
    labor, mileage, part = basis["lines"]
    assert (labor["quantity"], labor["amount"]) == (1.25, "1118.75")
    assert (mileage["description"], mileage["amount"]) == ("Milersättning", "295.75")
    assert (part["discount_percent"], part["amount"]) == ("10.00", "2610.00")
    assert basis["net_amount"] == "4024.50"
    assert (basis["vat_percent"], basis["vat_amount"], basis["total_amount"]) == ("25.00", "1006.13", "5030.63")
    # The old fields agree with the basis.
    assert (seen["labor_amount"], seen["parts_amount"], seen["charges_amount"], seen["total_amount"]) == (
        "1118.75", "2610.00", "295.75", "4024.50",
    )


def test_the_office_sets_the_price_of_a_part_on_one_order(shop, office):
    _, users, as_ = shop
    disc = make_part(as_, stock=5, price="1450.00", number="10-4410")
    order = finished_job(as_, users, part=disc, quantity=2)
    path = f"/workshop/work-orders/{order['id']}/parts/{disc['id']}/price"

    seen = ok(office().put(path, json={"unit_price": "1200"}))
    line = seen["lines"][0]
    assert (line["unit_price"], line["list_price"], line["price_adjusted"], line["amount"]) == (
        "1200.00", "1450.00", True, "2400.00",
    )
    assert seen["basis"]["lines"][-1]["amount"] == "2400.00"
    log = audit(as_, "work_order.price_adjusted")
    assert (log[0]["details"]["article_number"], log[0]["details"]["from"], log[0]["details"]["to"]) == (
        "10-4410", "1450.00", "1200.00",
    )

    # The part's own price again.
    seen = ok(office().put(path, json={"unit_price": None}))
    assert (seen["lines"][0]["unit_price"], seen["lines"][0]["price_adjusted"]) == ("1450.00", False)
    assert audit(as_, "work_order.price_adjusted")[0]["details"]["own_price"] is False

    other = make_part(as_, stock=5)
    assert office().put(
        f"/workshop/work-orders/{order['id']}/parts/{other['id']}/price", json={"unit_price": "1"},
    ).status_code == 409
    assert as_("tech").put(path, json={"unit_price": "1"}).status_code == 403


# -------------------------
# The billing queue
# -------------------------

def test_the_office_corrects_travel_in_the_billing_queue(shop, office):
    _, users, as_ = shop
    order = finished_job(as_, users)
    path = f"/workshop/work-orders/{order['id']}/charges"

    # The technician is done once the job is completed; the office is not.
    assert as_("tech").post(path, json={"kind": "callout", "quantity": 1}).status_code == 409
    row = ok(office().post(path, json={"kind": "callout", "quantity": 1}), 201)
    assert (row["unit_price"], row["amount"]) == (None, None)

    adjusted = ok(office().patch(f"{path}/{row['id']}", json={"unit_price": "450", "note": " Kumla "}))
    assert (adjusted["unit_price"], adjusted["amount"], adjusted["price_adjusted"], adjusted["note"]) == (
        "450.00", "450.00", True, "Kumla",
    )
    adjusted = ok(office().patch(f"{path}/{row['id']}", json={"quantity": 2}))
    assert adjusted["amount"] == "900.00"
    log = audit(as_, "work_order.charge_adjusted")
    assert log[0]["details"]["changes"] == {"quantity": {"from": "1.00", "to": "2.00"}}
    assert log[1]["details"]["changes"]["unit_price"] == {"from": None, "to": "450.00"}

    assert office().patch(f"{path}/{row['id']}", json={"quantity": "1.5"}).status_code == 422
    assert office().patch(f"{path}/{row['id']}", json={"quantity": None}).status_code == 422
    assert as_("tech").patch(f"{path}/{row['id']}", json={"quantity": 1}).status_code == 403
    assert office().patch(f"{path}/{uuid.uuid4()}", json={"quantity": 1}).status_code == 404


def test_the_offices_change_of_the_work_text_is_logged(shop, office):
    _, users, as_ = shop
    order = finished_job(as_, users)
    ok(office().patch(f"/workshop/work-orders/{order['id']}", json={"work_text": "Bytt bromsskivor fram."}))
    log = audit(as_, "work_order.text_adjusted")
    assert (log[0]["details"]["from"], log[0]["details"]["to"]) == ("Bytt skivor.", "Bytt bromsskivor fram.")


def test_invoicing_freezes_the_basis(shop, office):
    _, users, as_ = shop
    customer, machine = make_machine(as_)
    ok(office().patch(f"/workshop/customers/{customer['id']}", json={
        "org_number": "556677-8899", "email": "faktura@ekholm.example", "terms": "30 dagar netto",
    }))
    disc = make_part(as_, stock=5, price="1450.00", number="10-4410")
    order = finished_job(as_, users, part=disc, quantity=1, machine_id=machine["id"])
    charges = f"/workshop/work-orders/{order['id']}/charges"
    callout = ok(office().post(charges, json={"kind": "callout", "quantity": 1}), 201)

    # A row without a price stops the invoicing.
    invoice = f"/workshop/work-orders/{order['id']}/invoiced"
    assert office().post(invoice).status_code == 409
    assert detail(as_, order)["work_order"]["status"] == "completed"

    ok(office().patch(f"{charges}/{callout['id']}", json={"unit_price": "450"}))
    before = detail(as_, order)["basis"]
    ok(office().post(invoice))

    seen = detail(as_, order)
    frozen = seen["basis"]
    assert frozen["frozen"] is True and frozen["created_by"] == str(office.id)
    assert [(line["kind"], line["amount"], line["price_adjusted"]) for line in frozen["lines"]] == [
        (line["kind"], line["amount"], line["price_adjusted"]) for line in before["lines"]
    ]
    assert [line["price_adjusted"] for line in frozen["lines"] if line["kind"] == "callout"] == [True]
    assert before["billed_to"] is None
    assert frozen["billed_to"] == {
        "customer_name": "Ekholms Åkeri AB", "customer_org_number": "556677-8899",
        "customer_address": customer["address"], "customer_email": "faktura@ekholm.example",
        "customer_terms": "30 dagar netto", "machine": "MK-1042 Volvo L60H",
        "work_text": seen["work_order"]["work_text"],
    }
    assert frozen["total_amount"] == before["total_amount"]
    log = audit(as_, "work_order.invoiced")
    assert log[0]["details"]["total_amount"] == before["total_amount"]

    # Later price changes do not touch an invoiced order.
    ok(set_prices(office(), hourly_rate="2000"))
    ok(as_("admin").patch(f"/workshop/parts/{disc['id']}", json={"unit_price": "9999"}))
    ok(office().patch(f"/workshop/customers/{customer['id']}", json={
        "parts_discount_percent": "50", "terms": "Förskott",
    }))
    again = detail(as_, order)
    assert again["basis"] == frozen
    assert again["lines"][0]["unit_price"] == "1450.00"

    # Nothing on it can be adjusted any more.
    assert office().patch(f"/workshop/work-orders/{order['id']}", json={"hourly_rate": "1"}).status_code == 409
    assert office().patch(f"{charges}/{callout['id']}", json={"quantity": 2}).status_code == 409
    assert office().post(charges, json={"kind": "callout", "quantity": 1}).status_code == 409
    assert office().put(
        f"/workshop/work-orders/{order['id']}/parts/{disc['id']}/price", json={"unit_price": "1"},
    ).status_code == 409

    # The database refuses to change a frozen basis.
    with TestingSessionLocal() as db:
        for statement in ("UPDATE invoice_bases SET total_amount = 0", "DELETE FROM invoice_basis_lines"):
            with pytest.raises(DBAPIError, match="frozen once invoiced"):
                db.execute(text(statement))
            db.rollback()

    with TestingSessionLocal() as db:
        stored = db.execute(text(
            "SELECT customer_name, customer_org_number, customer_email, machine FROM invoice_bases"
            " WHERE work_order_id = :id"
        ), {"id": order["id"]}).one()
    assert tuple(stored) == ("Ekholms Åkeri AB", "556677-8899", "faktura@ekholm.example", "MK-1042 Volvo L60H")


# -------------------------
# Customers and machines
# -------------------------

def test_the_office_edits_a_customer_and_every_change_is_logged(shop, office):
    _, _, as_ = shop
    customer = ok(office().post("/workshop/customers", json={
        "name": "Lindqvist Lantbruk", "hourly_rate": "800", "parts_discount_percent": "5",
        "terms": "Serviceavtal, 30 dagar netto",
    }), 201)
    assert (customer["hourly_rate"], customer["parts_discount_percent"], customer["terms"]) == (
        "800.00", "5.00", "Serviceavtal, 30 dagar netto",
    )
    changed = ok(office().patch(f"/workshop/customers/{customer['id']}", json={
        "phone": "070-174 06 27", "hourly_rate": None, "email": "info@lindqvist.example",
    }))
    assert (changed["phone"], changed["hourly_rate"], changed["name"]) == (
        "070-174 06 27", None, "Lindqvist Lantbruk",
    )
    log = audit(as_, "customer.updated")[0]["details"]
    assert log["changes"]["hourly_rate"] == {"from": "800.00", "to": None}
    assert log["changes"]["phone"] == {"from": None, "to": "070-174 06 27"}

    for body in ({"name": None}, {"name": ""}, {"parts_discount_percent": "101"}, {"email": "inte en adress"}):
        assert office().patch(f"/workshop/customers/{customer['id']}", json=body).status_code == 422, body
    assert as_("tech").patch(f"/workshop/customers/{customer['id']}", json={"phone": "1"}).status_code == 403


def test_archived_customers_and_machines_get_no_new_work(shop, office):
    _, _, as_ = shop
    customer, machine = make_machine(as_)
    open_job = make_order(as_, machine_id=machine["id"])

    archived = ok(office().post(f"/workshop/machines/{machine['id']}/archive"))
    assert archived["archived_at"] is not None
    assert office().post(f"/workshop/machines/{machine['id']}/archive").status_code == 409
    assert as_("admin").post("/workshop/work-orders", json={"machine_id": machine["id"]}).status_code == 409
    # The job already open goes on, and the history stays.
    assert detail(as_, open_job)["machine"]["id"] == machine["id"]
    ok(office().post(f"/workshop/machines/{machine['id']}/restore"))

    ok(office().post(f"/workshop/customers/{customer['id']}/archive"))
    assert as_("admin").post("/workshop/work-orders", json={"machine_id": machine["id"]}).status_code == 409
    assert as_("admin").post("/workshop/machines", json={
        "machine_number": "MK-2", "model": "Volvo", "customer_id": customer["id"],
    }).status_code == 409
    other_job = make_order(as_)
    assert office().patch(
        f"/workshop/work-orders/{other_job['id']}", json={"machine_id": machine["id"]},
    ).status_code == 409
    ok(office().post(f"/workshop/customers/{customer['id']}/restore"))
    ok(office().patch(f"/workshop/work-orders/{other_job['id']}", json={"machine_id": machine["id"]}))

    actions = [entry["action"] for entry in as_("admin").get("/audit-log").json()]
    for action in ("machine.archived", "machine.restored", "customer.archived", "customer.restored"):
        assert action in actions


def test_the_office_edits_a_machine_card(shop, office):
    _, _, as_ = shop
    customer, machine = make_machine(as_, number="MK-1042")
    make_machine(as_, number="MK-0877")
    new_owner = ok(office().post("/workshop/customers", json={"name": "Bygg & Mark Norden AB"}), 201)

    path = f"/workshop/machines/{machine['id']}"
    assert office().patch(path, json={"machine_number": "mk-0877"}).status_code == 409
    changed = ok(office().patch(path, json={"registration_number": "ABC 123", "customer_id": new_owner["id"]}))
    assert (changed["registration_number"], changed["customer_id"]) == ("ABC 123", new_owner["id"])
    log = audit(as_, "machine.updated")[0]["details"]
    assert log["changes"]["customer_id"] == {"from": customer["id"], "to": new_owner["id"]}

    ok(office().post(f"/workshop/customers/{customer['id']}/archive"))
    assert office().patch(path, json={"customer_id": customer["id"]}).status_code == 409
    assert office().patch(path, json={"model": None}).status_code == 422


def test_other_companies_cannot_touch_the_register(shop, client):
    _, _, as_ = shop
    customer, machine = make_machine(as_)
    with TestingSessionLocal() as db:
        other = create_tenant(db, name="Annan").id
        other_office = create_user(db, other, role=UserRole.OFFICE.value).id
    act_as(client, UserRole.OFFICE, other, other_office)
    assert client.patch(f"/workshop/customers/{customer['id']}", json={"phone": "1"}).status_code == 404
    assert client.post(f"/workshop/customers/{customer['id']}/archive").status_code == 404
    assert client.patch(f"/workshop/machines/{machine['id']}", json={"model": "X"}).status_code == 404
    assert client.post(f"/workshop/machines/{machine['id']}/archive").status_code == 404


def test_the_office_is_named_in_the_user_directory(shop, office):
    _, users, as_ = shop
    disc = make_part(as_, stock=5)
    order = finished_job(as_, users, part=disc, quantity=1)
    ok(office().put(f"/workshop/work-orders/{order['id']}/parts/{disc['id']}/price", json={"unit_price": "1"}))
    ok(office().post(f"/workshop/work-orders/{order['id']}/invoiced"))
    named = {entry["id"] for entry in as_("tech").get("/workshop/users").json()}
    assert str(office.id) in named


# -------------------------
# Migration
# -------------------------

def test_the_migration_removes_billing_and_comes_back(shop, office):
    _, users, as_ = shop
    customer, machine = make_machine(as_)
    ok(set_prices(office(), hourly_rate="950"))
    ok(office().patch(f"/workshop/customers/{customer['id']}", json={"hourly_rate": "800"}))
    order = finished_job(as_, users, machine_id=machine["id"])
    ok(office().post(f"/workshop/work-orders/{order['id']}/invoiced"))

    with test_engine.connect() as connection:
        outer = connection.begin()
        try:
            command.downgrade(alembic_config(connection), "e5c3a9d7b1f4")
            status = connection.execute(
                text("SELECT status, billed_hours FROM work_orders WHERE id = :id"), {"id": order["id"]},
            ).one()
            gone = connection.execute(text("SELECT to_regclass('invoice_bases')")).scalar()
            command.upgrade(alembic_config(connection), "head")
            counts = connection.execute(text(
                "SELECT (SELECT count(*) FROM invoice_bases), (SELECT count(*) FROM workshop_settings),"
                " (SELECT parts_discount_percent FROM customers WHERE id = :id)"
            ), {"id": customer["id"]}).one()
        finally:
            outer.rollback()

    assert tuple(status) == ("invoiced", Decimal("1.00")) and gone is None
    assert tuple(counts) == (0, 0, Decimal("0"))


def test_the_migration_stops_if_the_tables_exist(shop):
    with test_engine.connect() as connection:
        outer = connection.begin()
        try:
            command.downgrade(alembic_config(connection), "e5c3a9d7b1f4")
            connection.execute(text("CREATE TABLE workshop_settings (tenant_id uuid)"))
            with pytest.raises(RuntimeError, match="workshop_settings already exists"):
                command.upgrade(alembic_config(connection), "head")
        finally:
            outer.rollback()
