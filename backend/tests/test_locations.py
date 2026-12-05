"""Stock locations, balances per location, transfers and the stock ledger."""

import uuid

from decimal import Decimal

import pytest
from alembic import command
from sqlalchemy import select, text, update
from sqlalchemy.exc import DBAPIError

from conftest import TestingSessionLocal, alembic_config, test_engine

from app.security.permissions import UserRole
from app.tenants.models import TenantCreate
from app.tenants.service import tenant_service
from app.workshop.models import StockLocationDB

from test_workshop import act_as, create_tenant, create_user


ROLES = {
    "admin": UserRole.CUSTOMER_ADMIN,
    "office": UserRole.OFFICE,
    "lager": UserRole.WAREHOUSE,
    "tech": UserRole.TECHNICIAN,
    "tech2": UserRole.TECHNICIAN,
    "viewer": UserRole.VIEWER,
}


def new_shop(client):
    with TestingSessionLocal() as db:
        tenant_id = create_tenant(db).id
        users = {who: create_user(db, tenant_id, role=role.value).id for who, role in ROLES.items()}

    def as_(who):
        act_as(client, ROLES[who], tenant_id, users[who])
        return client

    return tenant_id, users, as_


@pytest.fixture
def shop(client):
    return new_shop(client)


def locations(as_):
    return as_("admin").get("/workshop/locations").json()


def default_location(as_):
    return next(location for location in locations(as_) if location["is_default"])


def add_location(as_, kind, code, parent=None, technician=None, name=None, who="admin"):
    body = {"kind": kind, "code": code, "name": name or code}
    if parent is not None:
        body["parent_id"] = parent["id"]
    if technician is not None:
        body["technician_id"] = str(technician)
    return as_(who).post("/workshop/locations", json=body)


def location(as_, kind, code, parent=None, technician=None, name=None):
    response = add_location(as_, kind, code, parent, technician, name)
    assert response.status_code == 201, response.text
    return response.json()


def shelf(as_, code):
    return location(as_, "shelf", code, parent=default_location(as_))


def van(as_, users, who="tech", code=None):
    return location(as_, "vehicle", code or f"BIL-{who.upper()}", technician=users[who],
                    name=f"Servicebil {who}")


def new_part(as_, stock=0, default_location=None, **fields):
    body = {"article_number": uuid.uuid4().hex[:10], "name": "Hydraulfilter",
            "initial_stock": stock, **fields}
    if default_location is not None:
        body["default_location_id"] = default_location["id"]
    response = as_("admin").post("/workshop/parts", json=body)
    assert response.status_code == 201, response.text
    return response.json()


def new_order(as_):
    response = as_("admin").post("/workshop/work-orders", json={"description": "Service"})
    assert response.status_code == 201, response.text
    return response.json()


def balances(as_, **filters):
    response = as_("admin").get("/workshop/stock-balances", params=filters)
    assert response.status_code == 200, response.text
    return {(row["part_id"], row["location_id"]): row for row in response.json()}


def balance(as_, part, place):
    row = balances(as_, part_id=part["id"]).get((part["id"], place["id"]))
    return Decimal(row["quantity"]) if row else Decimal("0")


def flagged(as_, part, place):
    row = balances(as_, part_id=part["id"]).get((part["id"], place["id"]))
    return bool(row and row["needs_count"])


def transfer(as_, part, source, target, quantity, who="lager", key=None):
    return as_(who).post(
        "/workshop/transfers",
        json={"part_id": part["id"], "from_location_id": source["id"],
              "to_location_id": target["id"], "quantity": quantity},
        headers={"Idempotency-Key": str(key or uuid.uuid4())},
    )


def receive(as_, part, quantity, place=None, who="lager", **fields):
    body = {"part_id": part["id"], "quantity": quantity, **fields}
    if place is not None:
        body["location_id"] = place["id"]
    return as_(who).post("/workshop/receipts", json=body,
                         headers={"Idempotency-Key": str(uuid.uuid4())})


def withdraw(as_, part, order, quantity, place=None, who="tech"):
    body = {"part_id": part["id"], "work_order_id": order["id"], "quantity": quantity}
    if place is not None:
        body["location_id"] = place["id"]
    return as_(who).post("/workshop/withdrawals", json=body)


# -------------------------
# The default location
# -------------------------

def test_a_new_company_gets_a_default_warehouse(client):
    with TestingSessionLocal() as db:
        tenant = tenant_service.create_tenant(db, TenantCreate(name="Nya Verkstaden", slug="nya"), None)
        default = db.scalars(
            select(StockLocationDB).where(StockLocationDB.tenant_id == tenant.id)
        ).all()

    assert [(place.kind, place.code, place.name, place.is_default) for place in default] == [
        ("warehouse", "HUVUDLAGER", "Huvudlager", True),
    ]


def test_a_company_without_locations_gets_the_default_on_first_read(shop):
    _, _, as_ = shop

    first = locations(as_)
    second = locations(as_)

    assert [place["code"] for place in first] == ["HUVUDLAGER"]
    assert first == second


def test_stock_without_a_location_goes_to_the_default(shop):
    _, _, as_ = shop
    part = new_part(as_, stock=4)

    assert part["stock_balances"] == [{
        "location_id": default_location(as_)["id"], "location_code": "HUVUDLAGER",
        "quantity": 4, "needs_count": False,
    }]
    assert part["default_location_id"] is None


def test_another_warehouse_can_become_the_default(shop):
    _, _, as_ = shop
    old = default_location(as_)
    new = location(as_, "warehouse", "FILIAL", name="Filialen")

    response = as_("lager").post(f"/workshop/locations/{new['id']}/default")

    assert response.status_code == 200, response.text
    assert response.json()["is_default"] is True
    assert {place["code"] for place in locations(as_) if place["is_default"]} == {"FILIAL"}
    part = new_part(as_)
    assert receive(as_, part, 2).status_code == 201
    assert balance(as_, part, new) == 2
    assert balance(as_, part, old) == 0


def test_a_vehicle_cannot_be_the_default(shop):
    _, users, as_ = shop
    bil = van(as_, users)

    response = as_("admin").post(f"/workshop/locations/{bil['id']}/default")

    assert response.status_code == 422
    assert default_location(as_)["code"] == "HUVUDLAGER"


def test_the_default_cannot_be_archived(shop):
    _, _, as_ = shop

    response = as_("admin").post(f"/workshop/locations/{default_location(as_)['id']}/archive")

    assert response.status_code == 409
    assert "default" in response.json()["detail"]


# -------------------------
# The tree
# -------------------------

def test_warehouse_zone_shelf_and_bin_form_a_path(shop):
    _, _, as_ = shop
    zone = location(as_, "zone", "A", parent=default_location(as_), name="Zon A")
    hylla = location(as_, "shelf", "14b", parent=zone, name="Hylla 14B")
    fack = location(as_, "bin", "14B-3", parent=hylla, name="Fack 3")

    assert hylla["code"] == "14B"
    assert fack["path"] == "Huvudlager › Zon A › Hylla 14B › Fack 3"
    assert fack["parent_id"] == hylla["id"]


@pytest.mark.parametrize(("kind", "parent_kind"), [
    ("zone", None), ("shelf", None), ("bin", None),
    ("bin", "warehouse"), ("bin", "zone"), ("zone", "zone"), ("shelf", "shelf"),
    ("warehouse", "warehouse"), ("vehicle", "warehouse"),
])
def test_a_location_must_sit_where_its_kind_belongs(shop, kind, parent_kind):
    _, users, as_ = shop
    warehouse = default_location(as_)
    parents = {
        None: None,
        "warehouse": warehouse,
        "zone": location(as_, "zone", "Z1", parent=warehouse),
        "shelf": location(as_, "shelf", "S1", parent=warehouse),
    }
    technician = users["tech"] if kind == "vehicle" else None

    response = add_location(as_, kind, "NY", parent=parents[parent_kind], technician=technician)

    assert response.status_code == 422, response.text


def test_the_database_refuses_a_bin_directly_in_a_warehouse(shop):
    tenant_id, _, as_ = shop
    warehouse = default_location(as_)

    with TestingSessionLocal() as db:
        db.add(StockLocationDB(tenant_id=tenant_id, kind="bin", code="FEL", name="Fel",
                               parent_id=uuid.UUID(warehouse["id"])))
        with pytest.raises(DBAPIError, match="kind bin cannot be in a warehouse"):
            db.commit()


def test_the_database_refuses_changing_a_locations_kind(shop):
    _, _, as_ = shop
    hylla = shelf(as_, "1A")

    with TestingSessionLocal() as db:
        with pytest.raises(DBAPIError, match="kind"):
            db.execute(update(StockLocationDB)
                       .where(StockLocationDB.id == uuid.UUID(hylla["id"]))
                       .values(kind="bin"))
            db.commit()


def test_a_shelf_can_move_to_a_zone(shop):
    _, _, as_ = shop
    hylla = shelf(as_, "7")
    zone = location(as_, "zone", "B", parent=default_location(as_), name="Zon B")

    response = as_("lager").patch(f"/workshop/locations/{hylla['id']}",
                                  json={"parent_id": zone["id"], "name": "Hylla 7"})

    assert response.status_code == 200, response.text
    assert response.json()["path"] == "Huvudlager › Zon B › Hylla 7"


def test_nothing_is_placed_in_an_archived_location(shop):
    _, _, as_ = shop
    zone = location(as_, "zone", "C", parent=default_location(as_))
    assert as_("admin").post(f"/workshop/locations/{zone['id']}/archive").status_code == 200

    response = add_location(as_, "shelf", "C1", parent=zone)

    assert response.status_code == 409


def test_codes_are_unique_among_active_locations_ignoring_case(shop):
    _, _, as_ = shop
    first = shelf(as_, "12C")

    again = add_location(as_, "shelf", "12c", parent=default_location(as_))
    assert again.status_code == 409
    assert again.json()["detail"] == "Location code already exists"

    assert as_("admin").post(f"/workshop/locations/{first['id']}/archive").status_code == 200
    reused = add_location(as_, "shelf", "12C", parent=default_location(as_))
    assert reused.status_code == 201, reused.text


@pytest.mark.parametrize("code", ["", "   ", "A\tB", "A​B", "X" * 31])
def test_invalid_codes_are_refused(shop, code):
    _, _, as_ = shop

    response = add_location(as_, "shelf", code, parent=default_location(as_), name="Hylla")

    assert response.status_code == 422


# -------------------------
# Vans
# -------------------------

def test_a_van_belongs_to_one_technician(shop):
    _, users, as_ = shop
    bil = van(as_, users)

    assert bil["technician_id"] == str(users["tech"])
    assert bil["path"] == "Servicebil tech"
    second = add_location(as_, "vehicle", "BIL-2", technician=users["tech"])
    assert second.status_code == 409
    assert second.json()["detail"] == "The technician already has a vehicle"


@pytest.mark.parametrize("who", ["viewer", "office", None, "other company"])
def test_a_van_needs_a_technician_in_the_company(shop, client, who):
    _, users, as_ = shop
    if who == "other company":
        _, other_users, _ = new_shop(client)
        technician = other_users["tech"]
    else:
        technician = users[who] if who else None

    response = add_location(as_, "vehicle", "BIL-9", technician=technician)

    assert response.status_code == 422, response.text


def test_only_a_van_has_a_technician(shop):
    _, users, as_ = shop

    response = add_location(as_, "shelf", "9", parent=default_location(as_),
                            technician=users["tech"])

    assert response.status_code == 422


def test_a_van_can_change_hands(shop):
    _, users, as_ = shop
    bil = van(as_, users)

    response = as_("admin").patch(f"/workshop/locations/{bil['id']}",
                                  json={"technician_id": str(users["tech2"])})

    assert response.status_code == 200, response.text
    assert response.json()["technician_id"] == str(users["tech2"])


# -------------------------
# Archiving
# -------------------------

def test_a_location_holding_stock_cannot_be_archived(shop):
    _, _, as_ = shop
    hylla = shelf(as_, "5")
    new_part(as_, stock=1, default_location=hylla)

    response = as_("admin").post(f"/workshop/locations/{hylla['id']}/archive")

    assert response.status_code == 409
    assert "holds stock" in response.json()["detail"]


def test_a_location_flagged_for_count_cannot_be_archived(shop):
    _, _, as_ = shop
    hylla = shelf(as_, "6")
    part = new_part(as_, stock=1, default_location=hylla)
    # Two taken, one there: the shelf goes to -1 and is flagged.
    assert withdraw(as_, part, new_order(as_), 2, place=hylla).status_code == 201
    assert receive(as_, part, 1, place=hylla).status_code == 201
    assert balance(as_, part, hylla) == 0 and flagged(as_, part, hylla)

    response = as_("admin").post(f"/workshop/locations/{hylla['id']}/archive")

    assert response.status_code == 409
    assert "flagged" in response.json()["detail"]


def test_a_location_with_active_locations_in_it_cannot_be_archived(shop):
    _, _, as_ = shop
    zone = location(as_, "zone", "D", parent=default_location(as_))
    location(as_, "shelf", "D1", parent=zone)

    response = as_("admin").post(f"/workshop/locations/{zone['id']}/archive")

    assert response.status_code == 409


def test_an_archived_location_takes_no_stock_but_keeps_its_history(shop):
    _, _, as_ = shop
    hylla = shelf(as_, "8")
    part = new_part(as_, stock=3, default_location=hylla)
    assert transfer(as_, part, hylla, default_location(as_), 3).status_code == 201
    archived = as_("admin").post(f"/workshop/locations/{hylla['id']}/archive")
    assert archived.status_code == 200, archived.text
    assert archived.json()["archived_at"] is not None

    refused = receive(as_, part, 1, place=hylla)
    assert refused.status_code == 409
    assert refused.json()["detail"] == "The location is archived"
    assert as_("admin").patch(f"/workshop/locations/{hylla['id']}",
                              json={"name": "Ny"}).status_code == 409

    listed = {place["id"]: place for place in locations(as_)}
    assert listed[hylla["id"]]["archived_at"] is not None
    history = as_("viewer").get("/workshop/stock-movements",
                                params={"location_id": hylla["id"]}).json()
    assert [(row["kind"], row["quantity"]) for row in history] == [
        ("transfer_out", -3), ("opening_balance", 3),
    ]


def test_receipts_go_to_the_default_when_the_parts_location_is_archived(shop):
    _, _, as_ = shop
    hylla = shelf(as_, "11")
    part = new_part(as_, default_location=hylla)
    assert as_("admin").post(f"/workshop/locations/{hylla['id']}/archive").status_code == 200

    assert receive(as_, part, 2).status_code == 201

    assert balance(as_, part, default_location(as_)) == 2


# -------------------------
# Where material is taken
# -------------------------

def test_a_technician_takes_from_their_own_van_without_choosing(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    hylla = shelf(as_, "14B")
    part = new_part(as_, stock=10, default_location=hylla)
    assert transfer(as_, part, hylla, bil, 4, who="tech").status_code == 201

    response = withdraw(as_, part, new_order(as_), 3)

    assert response.status_code == 201, response.text
    assert response.json()["location_id"] == bil["id"]
    assert balance(as_, part, bil) == 1
    assert balance(as_, part, hylla) == 6


def test_an_empty_van_goes_negative_and_is_flagged_not_blocked(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    hylla = shelf(as_, "15")
    part = new_part(as_, stock=10, default_location=hylla)

    response = withdraw(as_, part, new_order(as_), 2)

    assert response.status_code == 201, response.text
    assert balance(as_, part, bil) == -2
    assert flagged(as_, part, bil)
    assert not flagged(as_, part, hylla)
    listed = as_("admin").get("/workshop/parts").json()
    mine = next(row for row in listed if row["id"] == part["id"])
    assert (mine["stock_quantity"], mine["needs_count"]) == (8, True)


def test_without_a_van_material_comes_from_the_parts_location(shop):
    _, _, as_ = shop
    hylla = shelf(as_, "16")
    part = new_part(as_, stock=5, default_location=hylla)

    response = withdraw(as_, part, new_order(as_), 2, who="lager")

    assert response.json()["location_id"] == hylla["id"]
    assert balance(as_, part, hylla) == 3


def test_a_chosen_location_wins_over_the_van(shop):
    _, users, as_ = shop
    van(as_, users)
    hylla = shelf(as_, "17")
    part = new_part(as_, stock=5, default_location=hylla)

    response = withdraw(as_, part, new_order(as_), 1, place=hylla)

    assert response.json()["location_id"] == hylla["id"]
    assert balance(as_, part, hylla) == 4


def test_unused_material_goes_back_into_the_van(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    hylla = shelf(as_, "18")
    part = new_part(as_, stock=5, default_location=hylla)
    assert transfer(as_, part, hylla, bil, 3).status_code == 201
    order = new_order(as_)
    assert withdraw(as_, part, order, 3).status_code == 201

    response = as_("tech").post("/workshop/returns", json={
        "part_id": part["id"], "work_order_id": order["id"], "quantity": 1,
    })

    assert response.status_code == 201, response.text
    assert response.json()["location_id"] == bil["id"]
    assert balance(as_, part, bil) == 1


def test_a_receipt_straight_onto_an_order_passes_through_the_location(shop):
    _, _, as_ = shop
    hylla = shelf(as_, "19")
    part = new_part(as_, default_location=hylla)
    order = new_order(as_)

    response = receive(as_, part, 2, work_order_id=order["id"])

    assert response.status_code == 201, response.text
    assert balance(as_, part, hylla) == 0
    history = as_("admin").get("/workshop/stock-movements", params={"part_id": part["id"]}).json()
    assert [(row["kind"], row["quantity"], row["balance_after"]) for row in history] == [
        ("withdrawal", -2, 0), ("receipt", 2, 2),
    ]


# -------------------------
# Transfers
# -------------------------

def test_loading_a_van_moves_stock_and_writes_two_ledger_rows(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    warehouse = default_location(as_)
    part = new_part(as_, stock=10)

    response = transfer(as_, part, warehouse, bil, 4, who="tech")

    assert response.status_code == 201, response.text
    moved = response.json()
    assert (moved["quantity"], moved["user_id"]) == (4, str(users["tech"]))
    assert balance(as_, part, warehouse) == 6
    assert balance(as_, part, bil) == 4
    rows = as_("admin").get("/workshop/stock-movements", params={"part_id": part["id"]}).json()
    assert [(row["kind"], row["quantity"], row["balance_after"], row["transfer_id"])
            for row in rows[:2]] == [
        ("transfer_in", 4, 4, moved["id"]),
        ("transfer_out", -4, 6, moved["id"]),
    ]
    assert rows[0]["sequence"] > rows[1]["sequence"]
    listed = as_("viewer").get("/workshop/transfers").json()
    assert [row["id"] for row in listed] == [moved["id"]]


def test_the_same_transfer_sent_twice_moves_once(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    warehouse = default_location(as_)
    part = new_part(as_, stock=10)
    key = uuid.uuid4()

    first = transfer(as_, part, warehouse, bil, 2, key=key)
    again = transfer(as_, part, warehouse, bil, 2, key=key)

    assert first.status_code == 201
    assert again.status_code == 200
    assert again.headers["Idempotent-Replayed"] == "true"
    assert again.json()["id"] == first.json()["id"]
    assert balance(as_, part, bil) == 2


def test_a_key_used_for_another_transfer_is_refused(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    warehouse = default_location(as_)
    part = new_part(as_, stock=10)
    key = uuid.uuid4()
    assert transfer(as_, part, warehouse, bil, 2, key=key).status_code == 201

    response = transfer(as_, part, warehouse, bil, 3, key=key)

    assert response.status_code == 409
    assert balance(as_, part, bil) == 2


def test_moving_more_than_the_source_shows_flags_the_source(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    warehouse = default_location(as_)
    part = new_part(as_, stock=1)

    response = transfer(as_, part, warehouse, bil, 3)

    assert response.status_code == 201, response.text
    assert balance(as_, part, warehouse) == -2
    assert flagged(as_, part, warehouse)
    assert not flagged(as_, part, bil)
    flagged_rows = balances(as_, flagged="true")
    assert list(flagged_rows) == [(part["id"], warehouse["id"])]


@pytest.mark.parametrize("quantity", [0, -1, "1.5"])
def test_invalid_transfer_quantities_are_refused(shop, quantity):
    _, users, as_ = shop
    part = new_part(as_, stock=5)

    response = transfer(as_, part, default_location(as_), van(as_, users), quantity)

    assert response.status_code == 422


def test_a_transfer_needs_two_different_locations(shop):
    _, _, as_ = shop
    warehouse = default_location(as_)
    part = new_part(as_, stock=5)

    assert transfer(as_, part, warehouse, warehouse, 1).status_code == 422


def test_a_transfer_into_an_archived_location_is_refused(shop):
    _, _, as_ = shop
    hylla = shelf(as_, "20")
    assert as_("admin").post(f"/workshop/locations/{hylla['id']}/archive").status_code == 200
    part = new_part(as_, stock=5)

    response = transfer(as_, part, default_location(as_), hylla, 1)

    assert response.status_code == 409
    assert balance(as_, part, default_location(as_)) == 5


# -------------------------
# Counting per location
# -------------------------

def test_a_count_sets_the_counted_location_only(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    warehouse = default_location(as_)
    part = new_part(as_, stock=10)
    assert transfer(as_, part, warehouse, bil, 3).status_code == 201
    assert withdraw(as_, part, new_order(as_), 5).status_code == 201
    assert balance(as_, part, bil) == -2 and flagged(as_, part, bil)

    count = as_("lager").post("/workshop/reconciliations", json={
        "part_id": part["id"], "actual_quantity": 1, "location_id": bil["id"],
    })
    assert count.status_code == 201, count.text
    assert (count.json()["expected_quantity"], count.json()["location_id"]) == (-2, bil["id"])
    review = as_("admin").post(f"/workshop/reconciliations/{count.json()['id']}/review",
                               json={"decision": "approved"})

    assert review.status_code == 200, review.text
    assert balance(as_, part, bil) == 1
    assert not flagged(as_, part, bil)
    assert balance(as_, part, warehouse) == 7
    last = as_("admin").get("/workshop/stock-movements",
                            params={"location_id": bil["id"], "limit": 1}).json()[0]
    assert (last["kind"], last["quantity"], last["reconciliation_id"]) == (
        "count_adjustment", 3, count.json()["id"],
    )


def test_a_count_without_a_location_counts_the_parts_location(shop):
    _, _, as_ = shop
    hylla = shelf(as_, "21")
    part = new_part(as_, stock=4, default_location=hylla)

    count = as_("lager").post("/workshop/reconciliations", json={
        "part_id": part["id"], "actual_quantity": 4,
    })

    assert count.json()["location_id"] == hylla["id"]
    assert count.json()["expected_quantity"] == 4


# -------------------------
# Reading the ledger
# -------------------------

def test_the_ledger_pages_by_sequence_without_gaps(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    warehouse = default_location(as_)
    part = new_part(as_, stock=10)
    for _ in range(3):
        assert transfer(as_, part, warehouse, bil, 1).status_code == 201

    pages, before = [], None
    while True:
        params = {"part_id": part["id"], "limit": 2}
        if before is not None:
            params["before_sequence"] = before
        page = as_("viewer").get("/workshop/stock-movements", params=params).json()
        if not page:
            break
        pages.append(page)
        before = page[-1]["sequence"]

    rows = [row for page in pages for row in page]
    assert len(rows) == 7
    assert [len(page) for page in pages] == [2, 2, 2, 1]
    assert [row["sequence"] for row in rows] == sorted((row["sequence"] for row in rows), reverse=True)
    assert rows[-1]["kind"] == "opening_balance"


def test_a_parts_balances_are_listed_per_location(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    hylla = shelf(as_, "22")
    part = new_part(as_, stock=6, default_location=hylla)
    assert transfer(as_, part, hylla, bil, 2).status_code == 201

    listed = as_("viewer").get("/workshop/parts").json()
    mine = next(row for row in listed if row["id"] == part["id"])

    assert mine["stock_quantity"] == 6
    assert mine["location"] == "22"
    assert sorted((row["location_code"], row["quantity"]) for row in mine["stock_balances"]) == [
        ("22", 4), ("BIL-TECH", 2),
    ]


# -------------------------
# Permissions and companies
# -------------------------

def test_technicians_and_the_office_do_not_manage_locations(shop):
    _, _, as_ = shop
    warehouse = default_location(as_)

    for who in ("tech", "office", "viewer"):
        response = add_location(as_, "shelf", f"X-{who}", parent=warehouse, who=who)
        assert response.status_code == 403, who


def test_the_office_and_viewers_cannot_move_stock(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    part = new_part(as_, stock=5)

    for who in ("office", "viewer"):
        assert transfer(as_, part, default_location(as_), bil, 1, who=who).status_code == 403


def test_companies_never_see_or_use_each_others_locations(shop, client):
    _, users, as_ = shop
    _, _, other = new_shop(client)
    bil = van(as_, users)
    hylla = shelf(as_, "23")
    part = new_part(as_, stock=5, default_location=hylla)
    their_part = new_part(other, stock=5)
    their_order = new_order(other)

    assert {place["code"] for place in locations(other)} == {"HUVUDLAGER"}
    assert balances(other) == {(their_part["id"], default_location(other)["id"]):
                               balances(other)[(their_part["id"], default_location(other)["id"])]}
    assert withdraw(other, their_part, their_order, 1, place=hylla).status_code == 404
    assert receive(other, their_part, 1, place=hylla).status_code == 404
    assert transfer(other, their_part, default_location(other), bil, 1).status_code == 404
    assert other("admin").get("/workshop/stock-movements",
                              params={"part_id": part["id"]}).status_code == 404
    assert other("admin").get("/workshop/stock-balances",
                              params={"location_id": hylla["id"]}).status_code == 404
    assert other("admin").post(f"/workshop/locations/{hylla['id']}/archive").status_code == 404
    assert other("admin").patch(f"/workshop/locations/{hylla['id']}",
                                json={"name": "Min"}).status_code == 404
    assert add_location(other, "shelf", "Z", parent=hylla).status_code == 404
    assert balance(as_, part, hylla) == 5


# -------------------------
# The migration
# -------------------------

def test_the_migration_moves_shelves_stock_flags_and_documents(client):
    """From the schema before locations: a part's location text becomes a
    shelf in Huvudlager, its stock an opening balance there, and its flag
    and documents follow it."""
    with test_engine.connect() as connection:
        outer = connection.begin()
        try:
            config = alembic_config(connection)
            command.downgrade(config, "8c1d5a7e3f20")
            tenant = connection.execute(text(
                "INSERT INTO tenants (id, name, slug, is_active, created_at) "
                "VALUES (gen_random_uuid(), 'Gamla', 'gamla', true, now()) RETURNING id"
            )).scalar_one()
            user = connection.execute(text(
                "INSERT INTO users (id, email, hashed_password, role, tenant_id, is_active, created_at) "
                "VALUES (gen_random_uuid(), 'gammal@example.com', 'x', 'technician', :tenant, true, now()) "
                "RETURNING id"
            ), {"tenant": tenant}).scalar_one()
            parts = {}
            for number, stock, place, needs_count in [
                ("A", "5", " 14b ", False), ("B", "2.5", "14B", True), ("C", "0", None, True),
                ("D", "3", "huvudlager", False),
            ]:
                parts[number] = connection.execute(text(
                    "INSERT INTO parts (id, tenant_id, article_number, name, stock_quantity, location, "
                    "needs_count, unit, whole_units, unit_price, created_at) VALUES (gen_random_uuid(), "
                    ":tenant, :number, 'Del', :stock, :place, :needs_count, 'l', false, 0, now()) RETURNING id"
                ), {"tenant": tenant, "number": number, "stock": stock, "place": place,
                    "needs_count": needs_count}).scalar_one()
            order = connection.execute(text(
                "INSERT INTO work_orders (id, tenant_id, order_number, status, created_at) "
                "VALUES (gen_random_uuid(), :tenant, 'AO-1', 'open', now()) RETURNING id"
            ), {"tenant": tenant}).scalar_one()
            connection.execute(text(
                "INSERT INTO part_withdrawals (id, tenant_id, part_id, work_order_id, quantity, "
                "user_id, created_at) VALUES (gen_random_uuid(), :tenant, :part, :order, 1, :user, now())"
            ), {"tenant": tenant, "part": parts["A"], "order": order, "user": user})

            command.upgrade(config, "head")

            places = connection.execute(text(
                "SELECT code, kind, name, is_default FROM stock_locations "
                "WHERE tenant_id = :tenant ORDER BY code"
            ), {"tenant": tenant}).all()
            assert places == [
                ("14B", "shelf", "Hylla 14B", False),
                ("HUVUDLAGER", "shelf", "Hylla HUVUDLAGER", False),
                ("HUVUDLAGER-2", "warehouse", "Huvudlager", True),
            ]
            stock = connection.execute(text(
                "SELECT p.article_number, l.code, b.quantity, b.needs_count FROM stock_balances b "
                "JOIN parts p ON p.id = b.part_id JOIN stock_locations l ON l.id = b.location_id "
                "WHERE b.tenant_id = :tenant ORDER BY p.article_number"
            ), {"tenant": tenant}).all()
            assert stock == [
                ("A", "14B", Decimal("5.000"), False),
                ("B", "14B", Decimal("2.500"), True),
                ("C", "HUVUDLAGER-2", Decimal("0.000"), True),
                ("D", "HUVUDLAGER", Decimal("3.000"), False),
            ]
            ledger = connection.execute(text(
                "SELECT count(*), bool_and(kind = 'opening_balance' AND user_id IS NULL) "
                "FROM stock_movements WHERE tenant_id = :tenant"
            ), {"tenant": tenant}).one()
            assert tuple(ledger) == (3, True)
            withdrawal_place = connection.execute(text(
                "SELECT l.code FROM part_withdrawals w JOIN stock_locations l ON l.id = w.location_id "
                "WHERE w.tenant_id = :tenant"
            ), {"tenant": tenant}).scalar_one()
            assert withdrawal_place == "14B"
        finally:
            outer.rollback()


def test_the_downgrade_puts_totals_back_on_the_part(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    hylla = shelf(as_, "24")
    part = new_part(as_, stock=5, default_location=hylla)
    assert transfer(as_, part, hylla, bil, 2).status_code == 201
    assert withdraw(as_, part, new_order(as_), 3).status_code == 201  # van at -1, flagged

    with test_engine.connect() as connection:
        outer = connection.begin()
        try:
            command.downgrade(alembic_config(connection), "8c1d5a7e3f20")
            row = connection.execute(text(
                "SELECT stock_quantity, location, needs_count FROM parts WHERE id = :id"
            ), {"id": part["id"]}).one()
        finally:
            outer.rollback()

    assert tuple(row) == (Decimal("2.000"), "24", True)


def test_the_downgrade_refuses_while_a_part_is_below_zero_in_total(shop):
    _, users, as_ = shop
    van(as_, users)
    part = new_part(as_, stock=1)
    assert withdraw(as_, part, new_order(as_), 3).status_code == 201

    with test_engine.connect() as connection:
        with pytest.raises(RuntimeError, match="1 parts have a total stock below zero"):
            with connection.begin():
                command.downgrade(alembic_config(connection), "8c1d5a7e3f20")

    with TestingSessionLocal() as db:
        assert db.execute(text("SELECT count(*) FROM stock_locations")).scalar() > 0
