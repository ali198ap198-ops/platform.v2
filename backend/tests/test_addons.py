"""The add-ons after the first: the floor, the machine, articles, the
planning board, kits, quotes and unknown parts (app/workshop/addons)."""

import uuid

from datetime import timedelta

import pytest

from sqlalchemy import func, select

from conftest import TestingSessionLocal

from app.workshop.addons.kits import serial_fits
from app.workshop.addons.switches import ADDONS
from app.workshop.billing import local_day
from app.workshop.common import now
from app.workshop.models import StockBalanceDB, StockMovementDB

from test_addon_basis import turn_on
from test_billing import ok
from test_feedback import png
from test_jobs import make_customer, make_machine
from test_locations import new_part, new_shop, van


API = "/workshop/addons"


@pytest.fixture
def shop(client):
    _, users, as_ = new_shop(client)
    turn_on(as_, *ADDONS)
    return users, as_


def put_in(as_, part, place, quantity, **extra):
    return ok(as_("lager").post("/workshop/receipts", json={"part_id": part["id"], "quantity": quantity, "location_id": place["id"], **extra},
                                headers={"Idempotency-Key": str(uuid.uuid4())}), 201)


def job(as_, users, machine=None, **fields):
    owner = {"machine_id": machine["id"]} if machine else {"customer_id": make_customer(as_)["id"]}
    return ok(as_("admin").post("/workshop/work-orders", json={
        "description": "Service", "assigned_to": str(users["tech"]), **owner, **fields}), 201)


def take(as_, part, order, quantity, who="tech", **fields):
    return ok(as_(who).post("/workshop/withdrawals", json={
        "part_id": part["id"], "work_order_id": order["id"], "quantity": quantity, **fields}), 201)


def plan(as_, order, part, quantity):
    return as_("admin").put(f"/workshop/work-orders/{order['id']}/planned-parts",
                            json={"lines": [{"part_id": part["id"], "quantity": quantity}]})


def at(place, part):
    with TestingSessionLocal() as db:
        return float(db.scalar(select(func.coalesce(func.sum(StockBalanceDB.quantity), 0)).where(
            StockBalanceDB.part_id == uuid.UUID(part["id"]), StockBalanceDB.location_id == uuid.UUID(place["id"]))))


def moves(part):
    with TestingSessionLocal() as db:
        return db.scalar(select(func.count()).select_from(StockMovementDB).where(StockMovementDB.part_id == uuid.UUID(part["id"])))


# -------------------------
# Off by default
# -------------------------

def test_every_add_on_is_off_until_somebody_turns_it_on(client):
    _, _, as_ = new_shop(client)
    listed = ok(as_("viewer").get(f"{API}/switches"))
    assert {each["key"] for each in listed} == set(ADDONS) and not any(each["enabled"] for each in listed)
    for path in ("basis-control", "favorites", "shipments", "warranty-claims", "articles?q=1", "board", "kits", "identifications"):
        answer = as_("admin").get(f"{API}/{path}")
        assert answer.status_code == 409 and "turned off" in answer.text, path


# -------------------------
# The floor
# -------------------------

def test_favorites_and_recent_parts_are_ones_own(shop):
    users, as_ = shop
    car = van(as_, users)
    oil, screw = new_part(as_, name="Olja"), new_part(as_, name="Skruv")
    put_in(as_, oil, car, 5)
    take(as_, oil, job(as_, users), 1)
    assert ok(as_("tech").put(f"{API}/favorites/{screw['id']}")) == {"favorites": [screw["id"]], "recent": [oil["id"]]}
    assert ok(as_("tech").put(f"{API}/favorites/{screw['id']}"))["favorites"] == [screw["id"]]
    assert ok(as_("lager").get(f"{API}/favorites")) == {"favorites": [], "recent": []}
    assert ok(as_("tech").delete(f"{API}/favorites/{screw['id']}"))["favorites"] == []


def test_a_return_is_tied_to_its_withdrawal_and_place(shop):
    """Taken from the van although the part belongs on a shelf."""
    users, as_ = shop
    car = van(as_, users)
    shelf = ok(as_("admin").post("/workshop/locations", json={"kind": "warehouse", "code": "2B", "name": "Hylla 2B"}), 201)
    part = new_part(as_, default_location=shelf)
    put_in(as_, part, car, 10)
    order = job(as_, users)
    take(as_, part, order, 4)
    row = ok(as_("tech").get(f"{API}/work-orders/{order['id']}/withdrawals"))[0]
    assert (row["location_name"], row["home_code"], row["may_return"]) == ("Servicebil tech", "2B", "4")

    back = {"withdrawal_id": row["id"], "quantity": "1", "reason": "En blev över"}
    after = ok(as_("tech").post(f"{API}/returns", json=back), 201)[0]
    assert (after["quantity"], after["returned"], after["may_return"]) == ("4", "1", "3")
    assert after["returns"][0]["reason"] == "En blev över"
    assert at(car, part) == 7 and at(shelf, part) == 0
    assert as_("tech").post(f"{API}/returns", json={**back, "quantity": "4"}).status_code == 409
    assert as_("tech").post(f"{API}/returns", json={**back, "reason": " "}).status_code == 422
    # The order's own list knows the return too.
    events = ok(as_("tech").get(f"/workshop/work-orders/{order['id']}"))["material_events"]
    assert sorted(each["quantity"] for each in events) == [1, 4]


def test_a_batch_comes_back_as_the_same_batch(shop):
    users, as_ = shop
    car = van(as_, users)
    part = new_part(as_, tracking="batch")
    put_in(as_, part, car, 5, lots=[{"number": "B-1", "quantity": 3}, {"number": "B-2", "quantity": 2}])
    order = job(as_, users)
    take(as_, part, order, 4, lots=[{"number": "B-1", "quantity": 2}, {"number": "B-2", "quantity": 2}])
    row = ok(as_("tech").get(f"{API}/work-orders/{order['id']}/withdrawals"))[0]
    back = {"withdrawal_id": row["id"], "quantity": "1", "reason": "Över"}
    assert as_("tech").post(f"{API}/returns", json=back).status_code == 422
    assert as_("tech").post(f"{API}/returns", json={**back, "quantity": "3", "lot_number": "B-1"}).status_code == 409
    ok(as_("tech").post(f"{API}/returns", json={**back, "lot_number": "B-2"}), 201)
    lots = {row["number"]: row["quantity"] for row in ok(as_("tech").get(f"/workshop/parts/{part['id']}/lots")) if row["quantity"]}
    assert lots == {"B-1": 1, "B-2": 1}


def test_goods_on_the_way_are_in_neither_van(shop):
    users, as_ = shop
    one, other = van(as_, users), van(as_, users, "lager")
    part = new_part(as_, name="Hydraulslang")
    put_in(as_, part, one, 6)
    sent = ok(as_("tech").post(f"{API}/shipments", json={
        "from_location_id": one["id"], "to_location_id": other["id"], "lines": [{"part_id": part["id"], "quantity": "5"}]}), 201)
    assert sent["status"] == "sent" and (at(one, part), at(other, part)) == (1, 0)

    line = sent["lines"][0]["id"]
    path = f"{API}/shipments/{sent['id']}"
    assert as_("tech").post(f"{path}/receive", json={}).status_code == 403
    part_of = ok(as_("lager").post(f"{path}/receive", json={"lines": [{"id": line, "quantity": "2"}]}))
    assert part_of["status"] == "partly_received" and (at(one, part), at(other, part)) == (1, 2)
    assert as_("lager").post(f"{path}/receive", json={"lines": [{"id": line, "quantity": "4"}]}).status_code == 409
    done = ok(as_("lager").post(f"{path}/cancel"))
    assert done["status"] == "cancelled" and (at(one, part), at(other, part)) == (4, 2)
    assert as_("lager").post(f"{path}/receive", json={}).status_code == 409
    assert next(each for each in ok(as_("lager").get("/workshop/parts")) if each["id"] == part["id"])["stock_quantity"] == 6
    assert as_("tech").post(f"{API}/shipments", json={
        "from_location_id": one["id"], "to_location_id": other["id"], "lines": [{"part_id": part["id"], "quantity": "5"}]}).status_code == 409


# -------------------------
# The machine
# -------------------------

def test_the_machine_has_one_line_of_time_and_hides_the_economy(shop):
    users, as_ = shop
    _, machine = make_machine(as_)
    car, part = van(as_, users), new_part(as_, unit_price="100.00")
    put_in(as_, part, car, 5)
    order = job(as_, users, machine)
    take(as_, part, order, 2)
    ok(as_("office").post(f"{API}/work-orders/{order['id']}/warranty-claims", json={
        "supplier": "Volvo", "grounds": "Läckage inom garantitiden", "requested_amount": "1000"}), 201)
    path = f"{API}/machines/{machine['id']}"
    ok(as_("office").put(f"{path}/facts", json={"serial_number": "VCE-00100", "meter_hours": 4200}))

    seen = ok(as_("office").get(f"{path}/timeline"))
    assert seen["machine"]["serial_number"] == "VCE-00100"
    assert {each["kind"] for each in seen["events"]} == {"job", "withdrawal", "warranty"}
    assert all(each["work_order_id"] == order["id"] for each in seen["events"])
    hidden = ok(as_("tech").get(f"{path}/timeline"))
    assert {each["kind"] for each in hidden["events"]} == {"job", "withdrawal"}
    assert not any(each["amount"] for each in hidden["events"])
    assert as_("tech").get(f"{API}/work-orders/{order['id']}/payers").status_code == 403
    assert as_("tech").put(f"{path}/facts", json={}).status_code == 403


def test_the_payers_add_up_to_the_basis_without_changing_it(shop):
    users, as_ = shop
    car, part = van(as_, users), new_part(as_, unit_price="33.33")
    put_in(as_, part, car, 5)
    order = job(as_, users)
    take(as_, part, order, 1)
    before = ok(as_("office").get(f"/workshop/work-orders/{order['id']}"))["basis"]
    path = f"{API}/work-orders/{order['id']}/payers"
    share = {"scope": "material", "payer": "warranty", "percent": "50", "rule": "Halva materialet på garanti"}
    split = ok(as_("office").put(path, json={"shares": [share]}))
    material = next(each for each in split["scopes"] if each["scope"] == "material")
    assert [(each["payer"], each["amount"]) for each in material["payers"]] in (
        [("warranty", "16.67"), ("customer", "16.66")], [("warranty", "16.66"), ("customer", "16.67")])
    assert as_("office").put(path, json={"shares": [share, {**share, "payer": "internal", "percent": "51"}]}).status_code == 422
    assert ok(as_("office").get(path)) == split
    assert ok(as_("office").get(f"/workshop/work-orders/{order['id']}"))["basis"] == before


def test_a_partly_approved_claim_shows_what_is_left(shop):
    users, as_ = shop
    order = job(as_, users)
    claim = ok(as_("office").post(f"{API}/work-orders/{order['id']}/warranty-claims", json={
        "supplier": "Volvo", "grounds": "Pump", "requested_amount": "1000"}), 201)[0]
    path = f"{API}/warranty-claims/{claim['id']}/events"

    def says(code=201, **body):
        answer = as_("office").post(path, json=body)
        assert answer.status_code == code, answer.text
        return answer.json()[0] if code == 201 else None

    says(409, kind="paid", amount="100")
    says(kind="sent")
    partly = says(kind="decided", amount="600", comment="Arbetet ersätts inte")
    assert partly["status"] == "partly_approved" and partly["approved_left_amount"] == "600.00"
    paid = says(kind="paid", amount="250")
    assert (paid["paid_amount"], paid["approved_left_amount"], paid["outstanding_amount"]) == ("250.00", "350.00", "750.00")
    says(409, kind="paid", amount="351")
    assert [each["kind"] for each in paid["events"]] == ["created", "sent", "decided", "paid"]


# -------------------------
# Articles
# -------------------------

def test_two_suppliers_with_the_same_number_are_a_choice(shop):
    _, as_ = shop
    made = []
    for name in ("Swedol", "Ahlsell"):
        supplier = ok(as_("admin").post("/workshop/suppliers", json={"name": name}), 201)
        made.append(new_part(as_, name=f"Filter {name}"))
        ok(as_("admin").patch(f"/workshop/parts/{made[-1]['id']}", json={"supplier_id": supplier["id"], "supplier_article_number": "HF-100"}))
    found = ok(as_("viewer").get(f"{API}/articles", params={"q": "HF-100"}))
    assert found["verdict"] == "choose" and {each["part_id"] for each in found["matches"]} == {each["id"] for each in made}
    rows = ok(as_("admin").post(f"{API}/articles/match", json={"rows": [
        {"number": "HF-100"}, {"number": "HF-100", "supplier": "Ahlsell"}, {"number": "OKÄND-1"}]}))
    assert [row["verdict"] for row in rows] == ["choose", "one", "none"]
    assert rows[1]["matches"][0]["part_id"] == made[1]["id"]


def test_another_spelling_lost_zeros_and_an_old_number(shop):
    _, as_ = shop
    part = new_part(as_, article_number="HF-00712", name="Hydraulfilter")
    spelled = ok(as_("tech").get(f"{API}/articles", params={"q": "hf 00712"}))
    assert (spelled["verdict"], spelled["matches"][0]["how"]) == ("choose", "spelling")
    number = new_part(as_, article_number="000455")
    zeros = ok(as_("tech").get(f"{API}/articles", params={"q": "455"}))
    assert (zeros["verdict"], zeros["matches"][0]["part_id"], zeros["matches"][0]["how"]) == ("choose", number["id"], "zeros")
    ok(as_("admin").post(f"/workshop/parts/{part['id']}/primary-number", json={"number": "NY-712"}))
    old = ok(as_("tech").get(f"{API}/articles", params={"q": "HF-00712"}))
    assert old["matches"][0]["part_id"] == part["id"]
    assert ok(as_("tech").get(f"{API}/articles", params={"q": "HF-00712"}))["matches"][0]["article_number"] == "NY-712"


def test_stock_that_keeps_differing_is_counted_again_not_changed(shop):
    users, as_ = shop
    part = new_part(as_, stock=10)
    for actual in (8, 9):
        made = ok(as_("admin").post("/workshop/reconciliations", json={"part_id": part["id"], "actual_quantity": actual, "notes": "Hittade fel"}), 201)
        ok(as_("admin").post(f"/workshop/reconciliations/{made['id']}/review", json={"decision": "approved", "own_count_reason": "Ensam på plats"}))
    found = ok(as_("lager").get(f"{API}/differences"))
    assert [(each["part_id"], each["times"], each["net"], each["to_count"]) for each in found] == [(part["id"], 2, "-1", False)]
    assert found[0]["events"][0]["note"] == "Hittade fel"
    before = moves(part)
    assert ok(as_("lager").post(f"{API}/differences/{part['id']}/recount"))[0]["to_count"] is True
    assert moves(part) == before
    assert len(ok(as_("lager").get(f"{API}/differences/{part['id']}/movements"))) == before
    assert as_("viewer").get(f"{API}/differences").status_code == 403


# -------------------------
# The board
# -------------------------

def test_a_late_delivery_hits_the_right_job_and_goes_away_when_it_comes(shop):
    users, as_ = shop
    today = local_day(now())
    supplier = ok(as_("admin").post("/workshop/suppliers", json={"name": "Swedol"}), 201)
    part = new_part(as_, name="Hydraulslang", unit="m")
    waits = job(as_, users, planned_date=(today + timedelta(days=1)).isoformat())
    ready = job(as_, users, planned_date=(today + timedelta(days=2)).isoformat())
    ok(plan(as_, waits, part, 3))

    def row(order):
        return next(each for each in ok(as_("office").get(f"{API}/board"))["jobs"] if each["id"] == order["id"])

    nothing = row(waits)
    assert nothing["obstacles"][0]["text"] == "Saknar 3 m Hydraulslang, inte beställt"
    assert nothing["earliest_start"] is None and nothing["missing_facts"] and nothing["risk"] == "risk"
    assert row(ready)["obstacles"] == [] and row(ready)["earliest_start"] == today.isoformat() and row(ready)["risk"] is None

    bought = ok(as_("lager").post("/workshop/purchase-orders", json={
        "supplier_id": supplier["id"], "expected_date": (today + timedelta(days=5)).isoformat(),
        "lines": [{"part_id": part["id"], "quantity": 3}]}), 201)
    bought = ok(as_("lager").post(f"/workshop/purchase-orders/{bought['id']}/order"))
    late = row(waits)
    assert late["earliest_start"] == (today + timedelta(days=5)).isoformat() and late["risk"] == "risk" and row(ready)["risk"] is None

    ok(as_("lager").post("/workshop/receipts", json={"part_id": part["id"], "quantity": 3, "purchase_order_line_id": bought["lines"][0]["id"]},
                         headers={"Idempotency-Key": str(uuid.uuid4())}), 201)
    come = row(waits)
    assert come["obstacles"] == [] and come["risk"] is None and come["earliest_start"] == today.isoformat()


def test_the_board_says_what_fact_is_missing_and_finds_the_serial_number(shop):
    _, as_ = shop
    _, machine = make_machine(as_)
    ok(as_("office").put(f"{API}/machines/{machine['id']}/facts", json={"serial_number": "VCE-77"}))
    ok(as_("admin").post("/workshop/work-orders", json={"description": "Service", "machine_id": machine["id"]}), 201)
    row = ok(as_("viewer").get(f"{API}/board"))["jobs"][0]
    assert row["serial_number"] == "VCE-77" and row["missing_facts"] == ["Ingen tekniker är tilldelad"]


# -------------------------
# Kits
# -------------------------

@pytest.mark.parametrize("serial, fits", [
    ("VCE-00099", False), ("VCE-00100", True), ("vce 150", True), ("VCE-00199", True), ("VCE-00200", False), ("ABC-150", None), (None, None)])
def test_the_serial_number_decides_on_each_side_of_the_boundary(serial, fits):
    assert serial_fits(serial, "VCE-00100", "VCE-00199") is fits


def test_a_kit_is_planned_whole_and_the_job_keeps_its_version(shop):
    users, as_ = shop
    _, inside = make_machine(as_)
    _, outside = make_machine(as_, "MK-2")
    for machine, serial in ((inside, "VCE-00199"), (outside, "VCE-00200")):
        ok(as_("office").put(f"{API}/machines/{machine['id']}/facts", json={"serial_number": serial}))
    oil, filter_, other = (new_part(as_, name=name, unit_price="100.00", stock=20) for name in ("Olja", "Filter", "Filter B"))
    body = {"name": "500-timmarsservice", "model": "Volvo L60H", "serial_from": "VCE-00100", "serial_to": "VCE-00199", "interval_hours": 500,
            "lines": [{"part_id": oil["id"], "quantity": "12"}, {"part_id": filter_["id"], "quantity": "1"},
                      {"part_id": other["id"], "quantity": "1", "substitute_for": filter_["id"]}]}
    kit = ok(as_("admin").post(f"{API}/kits", json=body), 201)[0]
    order, wrong = job(as_, users, inside), job(as_, users, outside)
    use = {"work_order_id": order["id"], "substitutes": {filter_["id"]: other["id"]}}
    assert as_("tech").post(f"{API}/kits/{kit['id']}/plan", json=use).status_code == 409
    ok(as_("admin").post(f"{API}/kits/{kit['id']}/status/approve"))
    assert [each["fits"] for each in ok(as_("tech").get(f"{API}/machines/{inside['id']}/kits"))["kits"]] == [True]
    assert [each["fits"] for each in ok(as_("tech").get(f"{API}/machines/{outside['id']}/kits"))["kits"]] == [False]
    assert as_("tech").post(f"{API}/kits/{kit['id']}/plan", json={"work_order_id": wrong["id"]}).status_code == 409

    before = moves(oil)
    planned = ok(as_("tech").post(f"{API}/kits/{kit['id']}/plan", json=use), 201)
    assert moves(oil) == before
    assert [(each["article_number"], each["instead_of"]) for each in planned["kits"][0]["contents"]] == [
        (oil["article_number"], None), (other["article_number"], filter_["article_number"])]
    lines = ok(as_("tech").get(f"/workshop/work-orders/{order['id']}/planned-parts"))
    assert {(line["part_id"], line["quantity"]) for line in lines} == {(oil["id"], 12), (other["id"], 1)}
    assert as_("tech").post(f"{API}/kits/{kit['id']}/plan", json=use).status_code == 409

    # A new version and a new price: the job keeps what it was planned with.
    newer = ok(as_("admin").post(f"{API}/kits/{kit['id']}/versions", json={**body, "lines": body["lines"][:1]}), 201)[0]
    assert newer["version"] == 2 and newer["status"] == "draft"
    ok(as_("admin").post(f"{API}/kits/{newer['id']}/status/approve"))
    ok(as_("admin").patch(f"/workshop/parts/{oil['id']}", json={"unit_price": "150.00"}))
    kits = {each["version"]: each for each in ok(as_("admin").get(f"{API}/kits"))}
    assert (kits[1]["status"], kits[2]["status"]) == ("retired", "active")
    change = kits[2]["lines"][0]["price_change"]
    assert (change["before"], change["after"]) == ("100.00", "150.00")
    kept = ok(as_("admin").get(f"{API}/work-orders/{order['id']}/kits"))["kits"][0]
    assert kept["version"] == 1 and kept["contents"][0]["unit_price"] == "100.00"
    # Without a price for whoever may not see one.
    assert ok(as_("tech").get(f"{API}/work-orders/{order['id']}/kits"))["kits"][0]["contents"][0]["unit_price"] is None


# -------------------------
# Quotes
# -------------------------

def test_a_dearer_part_waits_for_the_customer(shop):
    users, as_ = shop
    car = van(as_, users)
    cheap, dear = new_part(as_, name="Filter", unit_price="100.00"), new_part(as_, name="Originalfilter", unit_price="400.00")
    for part in (cheap, dear):
        put_in(as_, part, car, 5)
    order = job(as_, users)
    path = f"{API}/work-orders/{order['id']}/quotes"
    first = ok(as_("office").put(path, json={"lines": [
        {"kind": "part", "part_id": cheap["id"], "quantity": "1"},
        {"kind": "other", "description": "Resa", "quantity": "1", "unit_price": "500"}]}))["versions"][0]
    assert (first["version"], first["net_amount"]) == (1, "600.00")
    yes = {"status": "approved", "name": "Anna Ek", "how": "Per telefon 2 januari"}
    assert as_("office").post(f"{API}/quotes/{first['id']}/decision", json=yes).status_code == 409
    ok(as_("office").post(f"{API}/quotes/{first['id']}/send"))
    approved = ok(as_("office").post(f"{API}/quotes/{first['id']}/decision", json=yes))
    assert approved["approved_version"] == 1 and approved["versions"][0]["decided_name"] == "Anna Ek" and not approved["waits_for_customer"]

    take(as_, cheap, order, 1)
    assert not ok(as_("office").get(path))["waits_for_customer"]
    take(as_, dear, order, 1)
    waits = ok(as_("office").get(path))
    assert waits["waits_for_customer"]
    assert {each["part_id"]: each["needs_approval"] for each in waits["comparison"]} == {cheap["id"]: False, dear["id"]: True}
    ok(as_("tech").post(f"/workshop/work-orders/{order['id']}/start"))
    ok(as_("tech").post(f"/workshop/work-orders/{order['id']}/complete", json={"work_text": "Bytt filter."}))
    ok(as_("office").post(f"/workshop/work-orders/{order['id']}/approve"))
    refused = as_("office").post(f"/workshop/work-orders/{order['id']}/invoiced", json={})
    assert refused.status_code == 409, refused.text

    second = ok(as_("office").put(path, json={"lines": [
        {"kind": "part", "part_id": cheap["id"], "quantity": "1"},
        {"kind": "part", "part_id": dear["id"], "replaces_part_id": cheap["id"], "quantity": "1"}]}))["versions"][0]
    assert second["version"] == 2 and second["compared_with_version"] == 1
    assert {(each["description"], each["change"]) for each in second["changes"]} == {("Originalfilter", "added"), ("Resa", "removed")}
    ok(as_("office").post(f"{API}/quotes/{second['id']}/send"))
    done = ok(as_("office").post(f"{API}/quotes/{second['id']}/decision", json=yes))
    assert not done["waits_for_customer"] and [each["status"] for each in done["versions"]] == ["approved", "superseded"]
    assert as_("tech").get(path).status_code == 403


def test_without_the_add_on_a_withdrawal_never_holds_the_invoice(shop):
    users, as_ = shop
    car, part = van(as_, users), new_part(as_, unit_price="10.00")
    put_in(as_, part, car, 5)
    order = job(as_, users)
    made = ok(as_("office").put(f"{API}/work-orders/{order['id']}/quotes", json={"lines": [{"kind": "labor", "quantity": "1", "unit_price": "900"}]}))
    ok(as_("office").post(f"{API}/quotes/{made['versions'][0]['id']}/send"))
    ok(as_("office").post(f"{API}/quotes/{made['versions'][0]['id']}/decision", json={"status": "approved", "name": "Ek", "how": "E-post"}))
    ok(as_("admin").put(f"{API}/switches/quotes", json={"enabled": False}))
    take(as_, part, order, 1)
    assert ok(as_("office").get(f"/workshop/work-orders/{order['id']}"))["invoice_holds"] == []


# -------------------------
# Unknown parts
# -------------------------

def test_an_unknown_part_is_matched_by_a_person_or_stays_unknown(shop):
    _, as_ = shop
    part = new_part(as_, article_number="HF-712", name="Hydraulfilter")
    row = ok(as_("tech").post(f"{API}/identifications", data={"label_text": "Filter HF 712 Made in EU, art HF-712"},
                              files={"file": ("etikett.png", png(), "image/png")}), 201)[0]
    path = f"{API}/identifications/{row['id']}"
    assert as_("tech").get(f"{path}/image").headers["content-type"] == "image/webp"
    assert [each["part_id"] for each in ok(as_("tech").get(f"{path}/matches"))] == [part["id"]]
    assert row["status"] == "open" and row["part_id"] is None
    assert as_("tech").post(f"{path}/decision", json={"part_id": part["id"]}).status_code == 403
    assert ok(as_("lager").post(f"{path}/decision", json={"comment": "Går inte att avgöra"}))[0]["status"] == "unidentified"
    assert ok(as_("lager").post(f"{path}/decision", json={"part_id": part["id"]}))[0]["article_number"] == "HF-712"
    assert as_("tech").post(f"{API}/identifications", files={"file": ("x.png", b"nej", "image/png")}).status_code in (400, 415, 422)


# -------------------------
# Three questions before the job is handed over
# -------------------------

def test_the_material_check_keeps_three_questions_apart(shop):
    users, as_ = shop
    car, hose, filter_ = van(as_, users), new_part(as_, name="Hydraulslang", unit="m"), new_part(as_, name="Oljefilter")
    put_in(as_, filter_, car, 3)
    order = job(as_, users)
    take(as_, filter_, order, 1)
    ok(as_("tech").post(f"/workshop/work-orders/{order['id']}/backorders", json={"part_id": hose["id"], "quantity": 3}), 201)
    check = ok(as_("tech").get(f"{API}/material-check/{order['id']}"))
    assert [(each["part_id"], each["quantity"]) for each in check["not_delivered"]] == [(hose["id"], "3")]
    assert check["compared_with"] == "havra" and check["not_on_basis"] == [] and check["text_suggests"] == []


@pytest.mark.parametrize("text, suggests", [
    ("Bytt oljefilter.", True), ("Oljefiltret ej bytt.", False), ("Ska byta oljefilter nästa gång.", False),
    ("Kunden hade egen olja och eget oljefilter.", False)])
def test_what_was_not_used_suggests_no_sale(shop, text, suggests):
    users, as_ = shop
    new_part(as_, name="Oljefilter", stock=5)
    order = job(as_, users)
    ok(as_("tech").post(f"/workshop/work-orders/{order['id']}/start"))
    ok(as_("tech").post(f"/workshop/work-orders/{order['id']}/complete", json={"work_text": text}))
    check = ok(as_("tech").get(f"{API}/material-check/{order['id']}"))
    assert bool(check["text_suggests"]) is suggests, check["text_suggests"]
    assert ok(as_("tech").get(f"{API}/work-orders/{order['id']}/withdrawals")) == []


# -------------------------
# Another company
# -------------------------

def test_another_company_finds_none_of_it(shop, client):
    users, as_ = shop
    order, place, other = job(as_, users), van(as_, users), van(as_, users, "lager")
    part = new_part(as_, unit_price="10.00")
    put_in(as_, part, place, 5)
    kit = ok(as_("admin").post(f"{API}/kits", json={"name": "K", "model": "M", "lines": [{"part_id": part["id"], "quantity": "1"}]}), 201)[0]
    quote = ok(as_("office").put(f"{API}/work-orders/{order['id']}/quotes", json={
        "lines": [{"kind": "part", "part_id": part["id"], "quantity": "1"}]}))["versions"][0]
    claim = ok(as_("office").post(f"{API}/work-orders/{order['id']}/warranty-claims", json={
        "supplier": "V", "grounds": "G", "requested_amount": "1"}), 201)[0]
    shipment = ok(as_("tech").post(f"{API}/shipments", json={
        "from_location_id": place["id"], "to_location_id": other["id"], "lines": [{"part_id": part["id"], "quantity": "1"}]}), 201)
    unknown = ok(as_("tech").post(f"{API}/identifications", files={"file": ("e.png", png(), "image/png")}), 201)[0]

    _, _, stranger = new_shop(client)
    turn_on(stranger, *ADDONS)
    for method, path, body in (
        ("post", f"kits/{kit['id']}/status/approve", None), ("post", f"quotes/{quote['id']}/send", None),
        ("post", f"warranty-claims/{claim['id']}/events", {"kind": "sent"}), ("post", f"shipments/{shipment['id']}/receive", {}),
        ("post", f"shipments/{shipment['id']}/cancel", None), ("post", f"identifications/{unknown['id']}/decision", {}),
        ("get", f"identifications/{unknown['id']}/image", None), ("get", f"identifications/{unknown['id']}/matches", None),
        ("get", f"work-orders/{order['id']}/quotes", None), ("get", f"material-check/{order['id']}", None),
        ("put", f"favorites/{part['id']}", None),
    ):
        answer = stranger("admin").request(method.upper(), f"{API}/{path}", json=body)
        assert answer.status_code == 404, (path, answer.status_code, answer.text)
    for path in ("kits", "shipments", "warranty-claims", "identifications", "differences"):
        assert ok(stranger("admin").get(f"{API}/{path}")) == []
    assert ok(stranger("admin").get(f"{API}/board"))["jobs"] == []


ROLES = ("admin", "office", "lager", "tech", "viewer")
# Address -> who gets past the permission check, with every add-on on.
MAY = {
    ("get", "/basis-control"): {"admin", "office"},
    ("get", "/basis-control/{id}"): {"admin", "office"},
    ("post", "/basis-control/{id}/documents"): {"admin", "office"},
    ("post", "/basis-control/{id}/decisions"): {"admin", "office"},
    ("get", "/questions"): {"admin", "office", "lager", "tech"},
    ("get", "/material-check/{id}"): {"admin", "office", "lager", "tech"},
    ("get", "/work-orders/{id}/withdrawals"): set(ROLES),
    ("post", "/returns"): {"admin", "lager", "tech"},
    ("post", "/shipments"): {"admin", "lager", "tech"},
    ("get", "/machines/{id}/timeline"): set(ROLES),
    ("put", "/machines/{id}/facts"): {"admin", "office"},
    ("get", "/work-orders/{id}/payers"): {"admin", "office", "lager", "viewer"},
    ("put", "/work-orders/{id}/payers"): {"admin", "office"},
    ("get", "/warranty-claims"): {"admin", "office", "lager", "viewer"},
    ("post", "/articles/match"): {"admin", "lager"},
    ("get", "/board"): set(ROLES),
    ("post", "/kits"): {"admin", "lager"},
    ("get", "/work-orders/{id}/quotes"): {"admin", "office", "lager", "viewer"},
    ("put", "/work-orders/{id}/quotes"): {"admin", "office"},
    ("post", "/identifications/{id}/decision"): {"admin", "lager"},
}


@pytest.mark.parametrize("method,path", MAY, ids=[f"{method} {path}" for method, path in MAY])
def test_only_the_right_roles_get_past_the_server(shop, method, path):
    _, as_ = shop
    address = "/workshop/addons" + path.replace("{id}", str(uuid.uuid4()))
    got = {role for role in ROLES
           if (as_(role).get(address) if method == "get" else getattr(as_(role), method)(address, json={})).status_code != 403}
    assert got == MAY[(method, path)]
