"""Batches and serial numbers (stock lots), best-before dates and FEFO."""

import uuid

from datetime import timedelta
from decimal import Decimal

import pytest
from alembic import command
from pydantic import ValidationError
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from conftest import TestingSessionLocal, alembic_config, test_engine

from app.core.config import Settings
from app.workshop import lots as lots_module

from test_locations import (
    balance,
    default_location,
    flagged,
    new_order,
    new_shop,
    van,
)


TODAY = lots_module.today()


def day(offset: int) -> str:
    return (TODAY + timedelta(days=offset)).isoformat()


def part(as_, tracking="batch", best_before=False, stock=0, place=None, **fields):
    body = {"article_number": uuid.uuid4().hex[:10], "name": "Motorolja 5W-30",
            "tracking": tracking, "tracks_best_before": best_before,
            "initial_stock": stock, **fields}
    if place is not None:
        body["default_location_id"] = place["id"]
    response = as_("admin").post("/workshop/parts", json=body)
    assert response.status_code == 201, response.text
    return response.json()


def lot(number, quantity=1, best_before=None):
    line = {"number": number, "quantity": quantity}
    if best_before is not None:
        line["best_before"] = best_before
    return line


def receive(as_, item, lines, place=None, quantity=None, key=None, **fields):
    body = {"part_id": item["id"], "lots": lines,
            "quantity": quantity if quantity is not None else sum(line["quantity"] for line in lines),
            **fields}
    if lines is None:
        del body["lots"]
    if place is not None:
        body["location_id"] = place["id"]
    return as_("lager").post("/workshop/receipts", json=body,
                             headers={"Idempotency-Key": str(key or uuid.uuid4())})


def received(as_, item, lines, place=None, **fields):
    response = receive(as_, item, lines, place, **fields)
    assert response.status_code == 201, response.text
    return response.json()


def withdraw(as_, item, order, quantity, lines=None, place=None, who="tech"):
    body = {"part_id": item["id"], "work_order_id": order["id"], "quantity": quantity}
    if lines is not None:
        body["lots"] = lines
    if place is not None:
        body["location_id"] = place["id"]
    return as_(who).post("/workshop/withdrawals", json=body)


def give_back(as_, item, order, quantity, lines=None, place=None, who="tech"):
    body = {"part_id": item["id"], "work_order_id": order["id"], "quantity": quantity}
    if lines is not None:
        body["lots"] = lines
    if place is not None:
        body["location_id"] = place["id"]
    return as_(who).post("/workshop/returns", json=body)


def move(as_, item, source, target, quantity, lines=None, key=None):
    body = {"part_id": item["id"], "from_location_id": source["id"],
            "to_location_id": target["id"], "quantity": quantity}
    if lines is not None:
        body["lots"] = lines
    return as_("lager").post("/workshop/transfers", json=body,
                             headers={"Idempotency-Key": str(key or uuid.uuid4())})


def taken(response):
    assert response.status_code in (200, 201), response.text
    return [(row["number"], row["quantity"]) for row in response.json()["lots"]]


def part_lots(as_, item, **params):
    response = as_("viewer").get(f"/workshop/parts/{item['id']}/lots", params=params)
    assert response.status_code == 200, response.text
    return response.json()


def lot_at(as_, item, number, place):
    for row in part_lots(as_, item, include_empty=True):
        if row["number"].upper() == number.upper():
            for at in row["balances"]:
                if at["location_id"] == place["id"]:
                    return Decimal(str(at["quantity"]))
            return Decimal("0")
    return None


def count(as_, item, quantity, place, number=None, who="lager", **fields):
    body = {"part_id": item["id"], "actual_quantity": quantity, "location_id": place["id"], **fields}
    if number is not None:
        body["lot_number"] = number
    return as_(who).post("/workshop/reconciliations", json=body)


def review(as_, counted, decision="approved"):
    return as_("admin").post(f"/workshop/reconciliations/{counted['id']}/review",
                             json={"decision": decision})


def change_tracking(as_, item, tracking, lines=(), best_before=False, who="admin"):
    return as_(who).post(f"/workshop/parts/{item['id']}/tracking", json={
        "tracking": tracking, "tracks_best_before": best_before, "lots": list(lines),
    })


@pytest.fixture
def shop(client):
    return new_shop(client)


# -------------------------
# The part
# -------------------------

def test_a_part_gets_batch_or_serial_numbers_when_created(shop):
    _, _, as_ = shop
    oil = part(as_, "batch", best_before=True)
    pump = part(as_, "serial")

    assert (oil["tracking"], oil["tracks_best_before"]) == ("batch", True)
    assert (pump["tracking"], pump["tracks_best_before"]) == ("serial", False)
    assert part(as_, "none")["earliest_best_before"] is None


@pytest.mark.parametrize(("fields", "message"), [
    ({"tracking": "none", "tracks_best_before": True}, "Best-before dates need batch or serial numbers"),
    ({"tracking": "serial", "whole_units": False, "unit": "l"}, "counted in whole units"),
    ({"tracking": "batch", "initial_stock": 5}, "entered with a receipt"),
    ({"tracking": "lot"}, "Input should be"),
])
def test_impossible_tracking_is_refused_at_creation(shop, fields, message):
    _, _, as_ = shop
    response = as_("admin").post("/workshop/parts", json={
        "article_number": uuid.uuid4().hex[:10], "name": "X", **fields,
    })

    assert response.status_code == 422
    assert message in response.text


def test_best_before_dates_and_whole_units_follow_the_tracking(shop):
    _, _, as_ = shop
    plain = part(as_, "none")
    pump = part(as_, "serial")

    assert as_("admin").patch(f"/workshop/parts/{plain['id']}",
                              json={"tracks_best_before": True}).status_code == 422
    assert as_("admin").patch(f"/workshop/parts/{pump['id']}",
                              json={"whole_units": False}).status_code == 422
    turned_on = as_("admin").patch(f"/workshop/parts/{pump['id']}", json={"tracks_best_before": True})
    assert turned_on.status_code == 200 and turned_on.json()["tracks_best_before"] is True


# -------------------------
# Receipts
# -------------------------

def test_a_receipt_names_its_batch_and_best_before_date(shop):
    _, _, as_ = shop
    oil = part(as_, best_before=True)
    receipt = receive(as_, oil, [lot("B-100", 6, day(200)), lot("b-200", 4, day(90))], reference="FS 77")

    assert sorted(taken(receipt)) == [("B-100", 6), ("b-200", 4)]
    assert balance(as_, oil, default_location(as_)) == 10
    rows = part_lots(as_, oil)
    assert [(row["number"], row["best_before"], row["quantity"]) for row in rows] == [
        ("b-200", day(90), 4), ("B-100", day(200), 6),
    ]
    refreshed = as_("viewer").get("/workshop/parts").json()
    assert next(p for p in refreshed if p["id"] == oil["id"])["earliest_best_before"] == day(90)


@pytest.mark.parametrize(("tracking", "lines", "message"), [
    ("batch", None, "Give the batch number of the goods"),
    ("serial", None, "Give the serial number of every unit"),
    ("none", [lot("B-1")], "not tracked per batch or serial number"),
    ("serial", [lot("SN-1", 2)], "A serial number is one unit"),
    ("serial", [lot("SN-1"), lot("sn-1")], "SN-1 is listed twice"),
])
def test_receipts_must_name_the_lots_the_part_needs(shop, tracking, lines, message):
    _, _, as_ = shop
    item = part(as_, tracking)

    response = receive(as_, item, lines, quantity=None if lines else 2)

    assert response.status_code == 422, response.text
    assert message in response.text
    assert balance(as_, item, default_location(as_)) == 0


def test_the_lots_must_add_up_to_the_quantity(shop):
    _, _, as_ = shop
    oil = part(as_)

    response = receive(as_, oil, [lot("B-1", 2)], quantity=3)

    assert response.status_code == 422
    assert "must add up to the quantity" in response.text


def test_a_new_batch_needs_its_best_before_date(shop):
    _, _, as_ = shop
    oil = part(as_, best_before=True)

    response = receive(as_, oil, [lot("B-1", 2)])

    assert response.status_code == 422
    assert "Give the best-before date of B-1" in response.text


def test_a_known_batch_keeps_its_date(shop):
    _, _, as_ = shop
    oil = part(as_, best_before=True)
    received(as_, oil, [lot("B-1", 2, day(100))])

    again = receive(as_, oil, [lot("b-1", 3)])
    other_date = receive(as_, oil, [lot("B-1", 1, day(101))])

    assert taken(again) == [("B-1", 3)]
    assert other_date.status_code == 409
    assert f"B-1 already has the best-before date {day(100)}" in other_date.text
    assert [(row["number"], row["quantity"]) for row in part_lots(as_, oil)] == [("B-1", 5)]


def test_a_serial_number_in_stock_cannot_be_received_again(shop):
    _, _, as_ = shop
    pump = part(as_, "serial")
    received(as_, pump, [lot("SN-1"), lot("SN-2")])

    response = receive(as_, pump, [lot("sn-2"), lot("SN-3")])

    assert response.status_code == 409
    assert "Serial number SN-2 is already in stock" in response.text


def test_a_repeated_receipt_must_name_the_same_lots(shop):
    _, _, as_ = shop
    oil = part(as_)
    key = uuid.uuid4()
    first = receive(as_, oil, [lot("B-1", 2)], key=key)

    same = receive(as_, oil, [lot("b-1", 2)], key=key)
    other = receive(as_, oil, [lot("B-2", 2)], key=key)

    assert first.status_code == 201
    assert same.status_code == 200 and same.headers["Idempotent-Replayed"] == "true"
    assert other.status_code == 409
    assert balance(as_, oil, default_location(as_)) == 2


def test_a_receipt_onto_an_order_carries_its_lots(shop):
    _, _, as_ = shop
    pump = part(as_, "serial")
    order = new_order(as_)

    received(as_, pump, [lot("SN-9")], work_order_id=order["id"])
    detail = as_("tech").get(f"/workshop/work-orders/{order['id']}").json()

    assert [(entry["number"], entry["quantity"]) for entry in detail["lines"][0]["lots"]] == [("SN-9", 1)]
    assert lot_at(as_, pump, "SN-9", default_location(as_)) == 0


# -------------------------
# Withdrawals: first expired, first out
# -------------------------

def test_a_withdrawal_takes_the_batch_that_expires_first(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    oil = part(as_, best_before=True)
    received(as_, oil, [lot("LATE", 3, day(300)), lot("SOON", 2, day(30))], place=bil)

    response = withdraw(as_, oil, new_order(as_), 4)

    assert taken(response) == [("SOON", 2), ("LATE", 2)]
    assert lot_at(as_, oil, "SOON", bil) == 0
    assert lot_at(as_, oil, "LATE", bil) == 1
    assert balance(as_, oil, bil) == 1


def test_batches_without_a_date_go_last_and_expired_ones_are_not_picked(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    oil = part(as_)
    received(as_, oil, [lot("NODATE", 2), lot("OLD", 5, day(-1)), lot("FRESH", 1, day(10))], place=bil)

    response = withdraw(as_, oil, new_order(as_), 2)

    assert taken(response) == [("FRESH", 1), ("NODATE", 1)]
    assert lot_at(as_, oil, "OLD", bil) == 5


def test_an_expired_batch_is_taken_only_when_named(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    oil = part(as_)
    received(as_, oil, [lot("OLD", 5, day(-1))], place=bil)
    order = new_order(as_)

    refused = withdraw(as_, oil, order, 1)
    named = withdraw(as_, oil, order, 1, [lot("old", 1)])

    assert refused.status_code == 409
    assert "Give the batch number" in refused.text
    assert taken(named) == [("OLD", 1)]


def test_taking_more_than_the_batches_cover_flags_the_location(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    oil = part(as_)
    received(as_, oil, [lot("A", 2, day(10)), lot("B", 1, day(20))], place=bil)

    response = withdraw(as_, oil, new_order(as_), 5)

    assert response.status_code == 201
    assert taken(response) == [("A", 2), ("B", 3)]
    assert response.json()["shortfall"] == 2
    assert lot_at(as_, oil, "B", bil) == -2
    assert balance(as_, oil, bil) == -2 and flagged(as_, oil, bil)


def test_a_batch_the_system_did_not_know_is_recorded_and_flagged(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    oil = part(as_, best_before=True)
    received(as_, oil, [lot("A", 2, day(10))], place=bil)

    response = withdraw(as_, oil, new_order(as_), 1, [lot("X-42", 1)])

    assert taken(response) == [("X-42", 1)]
    assert lot_at(as_, oil, "X-42", bil) == -1
    assert balance(as_, oil, bil) == 1
    assert flagged(as_, oil, bil)


def test_serial_numbers_must_be_named_when_taken(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    pump = part(as_, "serial")
    received(as_, pump, [lot("SN-1"), lot("SN-2")], place=bil)
    order = new_order(as_)

    unnamed = withdraw(as_, pump, order, 1)
    named = withdraw(as_, pump, order, 1, [lot("sn-2")])

    assert unnamed.status_code == 422 and "Give the serial number of every unit" in unnamed.text
    assert taken(named) == [("SN-2", 1)]
    assert lot_at(as_, pump, "SN-1", bil) == 1


def test_an_untracked_part_takes_no_lots(shop):
    _, users, as_ = shop
    van(as_, users)
    plain = part(as_, "none", stock=3)

    response = withdraw(as_, plain, new_order(as_), 1, [lot("B-1")])

    assert response.status_code == 422
    assert "not tracked per batch or serial number" in response.text


# -------------------------
# Returns
# -------------------------

def test_a_return_puts_back_the_only_batch_on_the_order(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    oil = part(as_)
    received(as_, oil, [lot("A", 4, day(10))], place=bil)
    order = new_order(as_)
    taken(withdraw(as_, oil, order, 3))

    response = give_back(as_, oil, order, 2)

    assert taken(response) == [("A", 2)]
    assert lot_at(as_, oil, "A", bil) == 3
    detail = as_("tech").get(f"/workshop/work-orders/{order['id']}").json()
    assert [(entry["number"], entry["quantity"]) for entry in detail["lines"][0]["lots"]] == [("A", 1)]


def test_a_return_names_the_batch_when_the_order_has_several(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    oil = part(as_)
    received(as_, oil, [lot("A", 1, day(10)), lot("B", 3, day(20))], place=bil)
    order = new_order(as_)
    assert taken(withdraw(as_, oil, order, 3)) == [("A", 1), ("B", 2)]

    unnamed = give_back(as_, oil, order, 1)
    too_much = give_back(as_, oil, order, 2, [lot("A", 2)])
    not_on_order = give_back(as_, oil, order, 1, [lot("C", 1)])
    named = give_back(as_, oil, order, 2, [lot("b", 2)])

    assert unnamed.status_code == 422 and "more than one" in unnamed.text
    assert too_much.status_code == 409 and "Only 1 of A is on the work order" in too_much.text
    assert not_on_order.status_code == 409 and "Only 0 of C is on the work order" in not_on_order.text
    assert taken(named) == [("B", 2)]
    assert lot_at(as_, oil, "B", bil) == 3


def test_material_taken_before_the_part_got_batches_comes_back_under_one(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    oil = part(as_, "none", stock=4)
    order = new_order(as_)
    assert withdraw(as_, oil, order, 2, place=default_location(as_)).status_code == 201
    changed = change_tracking(as_, oil, "batch", [
        {**lot("A", 2), "location_id": default_location(as_)["id"]},
    ])
    assert changed.status_code == 200, changed.text

    response = give_back(as_, oil, order, 2, [lot("RETUR-1", 2)], place=bil)

    assert taken(response) == [("RETUR-1", 2)]
    assert give_back(as_, oil, order, 1, [lot("RETUR-1", 1)]).status_code == 409


# -------------------------
# Transfers
# -------------------------

def test_a_van_is_loaded_with_the_batches_that_expire_first(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    warehouse = default_location(as_)
    oil = part(as_)
    received(as_, oil, [lot("LATE", 5, day(90)), lot("SOON", 2, day(5))])

    response = move(as_, oil, warehouse, bil, 3)

    assert response.status_code == 201, response.text
    assert taken(response) == [("SOON", 2), ("LATE", 1)]
    assert (lot_at(as_, oil, "SOON", bil), lot_at(as_, oil, "LATE", bil)) == (2, 1)
    assert (lot_at(as_, oil, "SOON", warehouse), lot_at(as_, oil, "LATE", warehouse)) == (0, 4)
    rows = as_("viewer").get("/workshop/stock-movements",
                             params={"location_id": bil["id"]}).json()
    assert sorted((row["lot_number"], row["kind"]) for row in rows) == [
        ("LATE", "transfer_in"), ("SOON", "transfer_in"),
    ]


def test_a_serial_number_cannot_be_at_one_location_twice(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    warehouse = default_location(as_)
    pump = part(as_, "serial")
    received(as_, pump, [lot("SN-1")], place=bil)
    assert taken(move(as_, pump, bil, warehouse, 1, [lot("SN-1")])) == [("SN-1", 1)]

    again = move(as_, pump, bil, warehouse, 1, [lot("SN-1")])

    assert again.status_code == 409
    assert "The serial number is already at the location" in again.text
    assert (lot_at(as_, pump, "SN-1", bil), lot_at(as_, pump, "SN-1", warehouse)) == (0, 1)


def test_a_repeated_transfer_without_lots_matches_the_picked_ones(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    warehouse = default_location(as_)
    oil = part(as_)
    received(as_, oil, [lot("A", 5, day(10))])
    key = uuid.uuid4()

    first = move(as_, oil, warehouse, bil, 2, key=key)
    again = move(as_, oil, warehouse, bil, 2, key=key)
    other = move(as_, oil, warehouse, bil, 2, [lot("B", 2)], key=key)

    assert first.status_code == 201 and again.status_code == 200
    assert other.status_code == 409
    assert lot_at(as_, oil, "A", bil) == 2


# -------------------------
# Counts
# -------------------------

def test_a_count_of_a_batch_sets_that_batch_only(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    oil = part(as_)
    received(as_, oil, [lot("A", 3, day(10)), lot("B", 2, day(20))], place=bil)

    counted = count(as_, oil, 1, bil, "a")
    assert counted.status_code == 201, counted.text
    assert (counted.json()["lot_number"], counted.json()["expected_quantity"]) == ("A", 3)
    assert review(as_, counted.json()).status_code == 200

    assert (lot_at(as_, oil, "A", bil), lot_at(as_, oil, "B", bil)) == (1, 2)
    assert balance(as_, oil, bil) == 3


def test_a_count_of_a_tracked_part_names_the_lot(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    oil = part(as_)
    plain = part(as_, "none")

    without = count(as_, oil, 1, bil)
    on_untracked = count(as_, plain, 1, bil, "A")
    serial_two = count(as_, part(as_, "serial"), 2, bil, "SN-1")

    assert without.status_code == 422 and "Give the batch or serial number counted" in without.text
    assert on_untracked.status_code == 422
    assert serial_two.status_code == 422 and "A serial number is one unit" in serial_two.text


def test_a_batch_found_on_the_shelf_is_counted_in(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    oil = part(as_, best_before=True)

    without_date = count(as_, oil, 4, bil, "FOUND")
    counted = count(as_, oil, 4, bil, "FOUND", best_before=day(60))
    assert without_date.status_code == 422
    assert counted.status_code == 201 and counted.json()["expected_quantity"] == 0
    assert review(as_, counted.json()).status_code == 200

    assert lot_at(as_, oil, "FOUND", bil) == 4
    assert part_lots(as_, oil)[0]["best_before"] == day(60)


def test_the_flag_stays_until_no_batch_at_the_location_is_below_zero(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    oil = part(as_)
    received(as_, oil, [lot("A", 1, day(10))], place=bil)
    order = new_order(as_)
    taken(withdraw(as_, oil, order, 2, [lot("B", 2)]))
    taken(withdraw(as_, oil, order, 1, [lot("C", 1)]))
    assert flagged(as_, oil, bil)

    first = count(as_, oil, 0, bil, "B").json()
    assert review(as_, first).status_code == 200
    assert flagged(as_, oil, bil)
    second = count(as_, oil, 0, bil, "C").json()
    assert review(as_, second).status_code == 200

    assert not flagged(as_, oil, bil)
    assert balance(as_, oil, bil) == 1


def test_a_lot_count_goes_stale_when_the_lot_moves(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    oil = part(as_)
    received(as_, oil, [lot("A", 3, day(10)), lot("B", 3, day(20))], place=bil)
    on_b = count(as_, oil, 3, bil, "B").json()
    on_a = count(as_, oil, 2, bil, "A").json()

    taken(withdraw(as_, oil, new_order(as_), 1, [lot("A", 1)]))

    assert review(as_, on_b).status_code == 200
    stale = review(as_, on_a)
    assert stale.status_code == 409 and "Stock has changed" in stale.text


# -------------------------
# Changing the tracking
# -------------------------

def test_stock_on_hand_is_put_into_batches_without_changing_balances(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    warehouse = default_location(as_)
    oil = part(as_, "none", stock=10)
    assert move(as_, oil, warehouse, bil, 3).status_code == 201

    changed = change_tracking(as_, oil, "batch", [
        {**lot("A", 6, day(40)), "location_id": warehouse["id"]},
        {**lot("B", 1, day(80)), "location_id": warehouse["id"]},
        {**lot("A", 3, day(40)), "location_id": bil["id"]},
    ], best_before=True)

    assert changed.status_code == 200, changed.text
    assert (changed.json()["tracking"], changed.json()["tracks_best_before"]) == ("batch", True)
    assert (balance(as_, oil, warehouse), balance(as_, oil, bil)) == (7, 3)
    assert (lot_at(as_, oil, "A", warehouse), lot_at(as_, oil, "B", warehouse),
            lot_at(as_, oil, "A", bil)) == (6, 1, 3)
    rows = as_("viewer").get("/workshop/stock-movements", params={"part_id": oil["id"]}).json()
    assert sorted((row["lot_number"] or "", row["quantity"]) for row in rows
                  if row["kind"] == "tracking_change") == [("", -7), ("", -3), ("A", 3), ("A", 6), ("B", 1)]
    log = as_("admin").get("/audit-log").json()
    entry = next(row for row in log if row["action"] == "part.tracking_changed")
    assert (entry["details"]["from"], entry["details"]["to"]) == ("none", "batch")


@pytest.mark.parametrize(("lines", "message"), [
    ([], "The lots at HUVUDLAGER must add up to its stock of 4"),
    ([("A", 3)], "The lots at HUVUDLAGER must add up to its stock of 4"),
    ([("A", 4), ("B", 1)], "must add up to its stock of 4"),
])
def test_the_lots_must_cover_each_locations_stock(shop, lines, message):
    _, _, as_ = shop
    warehouse = default_location(as_)
    oil = part(as_, "none", stock=4)

    response = change_tracking(as_, oil, "batch", [
        {**lot(number, quantity), "location_id": warehouse["id"]} for number, quantity in lines
    ])

    assert response.status_code == 422
    assert message in response.text
    assert as_("viewer").get("/workshop/parts").json()[0]["tracking"] == "none"


def test_lots_at_a_location_without_stock_are_refused(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    oil = part(as_, "none", stock=1)

    response = change_tracking(as_, oil, "batch", [
        {**lot("A", 1), "location_id": default_location(as_)["id"]},
        {**lot("B", 1), "location_id": bil["id"]},
    ])

    assert response.status_code == 422
    assert "no stock at a location in the list" in response.text


def test_stock_below_zero_is_counted_before_it_gets_lots(shop):
    _, users, as_ = shop
    van(as_, users)
    oil = part(as_, "none", stock=0)
    assert withdraw(as_, oil, new_order(as_), 1).status_code == 201

    response = change_tracking(as_, oil, "batch")

    assert response.status_code == 409
    assert "Count the part first" in response.text


def test_serial_numbers_are_given_one_per_unit(shop):
    _, _, as_ = shop
    warehouse = default_location(as_)
    pump = part(as_, "none", stock=2)

    twice = change_tracking(as_, pump, "serial", [
        {**lot("SN-1"), "location_id": warehouse["id"]},
        {**lot("sn-1"), "location_id": warehouse["id"]},
    ])
    done = change_tracking(as_, pump, "serial", [
        {**lot("SN-1"), "location_id": warehouse["id"]},
        {**lot("SN-2"), "location_id": warehouse["id"]},
    ])

    assert twice.status_code == 422
    assert done.status_code == 200, done.text
    assert {row["number"] for row in part_lots(as_, pump)} == {"SN-1", "SN-2"}


def test_back_to_no_tracking_merges_the_lots(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    oil = part(as_, best_before=True)
    received(as_, oil, [lot("A", 2, day(10))], place=bil)
    taken(withdraw(as_, oil, new_order(as_), 1, [lot("B", 1)]))  # B at -1

    changed = change_tracking(as_, oil, "none")

    assert changed.status_code == 200, changed.text
    assert (changed.json()["tracking"], changed.json()["tracks_best_before"]) == ("none", False)
    assert balance(as_, oil, bil) == 1
    assert part_lots(as_, oil) == []
    assert withdraw(as_, oil, new_order(as_), 1).status_code == 201


def test_batch_and_serial_swap_only_without_stock_in_lots(shop):
    _, _, as_ = shop
    pump = part(as_, "batch")
    empty = part(as_, "batch")
    received(as_, pump, [lot("A", 1)])

    assert change_tracking(as_, pump, "serial").status_code == 409
    assert change_tracking(as_, empty, "serial").status_code == 200
    assert change_tracking(as_, empty, "serial").status_code == 409  # unchanged


def test_a_pending_count_goes_stale_when_the_tracking_changes(shop):
    _, _, as_ = shop
    warehouse = default_location(as_)
    oil = part(as_, "none", stock=2)
    pending = count(as_, oil, 2, warehouse).json()
    assert change_tracking(as_, oil, "batch", [
        {**lot("A", 2), "location_id": warehouse["id"]},
    ]).status_code == 200

    response = review(as_, pending)

    assert response.status_code == 409 and "Stock has changed" in response.text


def test_only_part_managers_change_tracking_and_dates(shop):
    _, _, as_ = shop
    oil = part(as_)
    received(as_, oil, [lot("A", 1)])
    lot_id = part_lots(as_, oil)[0]["id"]

    for who in ("tech", "office", "viewer"):
        assert change_tracking(as_, oil, "none", who=who).status_code == 403
        assert as_(who).patch(f"/workshop/stock-lots/{lot_id}",
                              json={"best_before": day(5)}).status_code == 403


# -------------------------
# Reading and correcting lots
# -------------------------

def test_a_scanned_serial_number_finds_its_part_and_place(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    pump = part(as_, "serial")
    received(as_, pump, [lot("SN-77")], place=bil)

    found = as_("tech").get("/workshop/stock-lots", params={"number": " sn-77 "}).json()

    assert [(row["part_id"], row["number"], row["quantity"]) for row in found] == [(pump["id"], "SN-77", 1)]
    assert [at["location_code"] for at in found[0]["balances"]] == [bil["code"]]


def test_the_expiry_list_shows_lots_in_stock_by_date(shop):
    _, _, as_ = shop
    oil = part(as_, best_before=True)
    grease = part(as_, best_before=True)
    received(as_, oil, [lot("OIL-1", 2, day(5)), lot("OIL-2", 2, day(400))])
    received(as_, grease, [lot("GR-1", 1, day(-3))])
    received(as_, grease, [lot("GR-2", 1, day(10))])
    taken(withdraw(as_, grease, new_order(as_), 1, [lot("GR-2", 1)], place=default_location(as_)))

    rows = as_("viewer").get("/workshop/stock-lots", params={"expires_before": day(30)}).json()

    assert [(row["number"], row["best_before"], row["article_number"]) for row in rows] == [
        ("GR-1", day(-3), grease["article_number"]), ("OIL-1", day(5), oil["article_number"]),
    ]


def test_the_briefing_tells_expired_lots_from_lots_about_to_expire(shop):
    _, _, as_ = shop
    oil = part(as_, best_before=True)
    received(as_, oil, [lot("OLD", 2, day(-4)), lot("SOON", 1, day(6)), lot("LATER", 1, day(300))])

    items = {item["key"]: item for item in as_("lager").get("/assistant/briefing").json()["items"]}

    assert items["expired"]["severity"] == "high"
    assert items["expired"]["title"] == "1 parti har gått ut" and "OLD" in items["expired"]["detail"]
    assert items["expiring"]["title"] == "1 parti går snart ut" and "SOON" in items["expiring"]["detail"]


def test_a_best_before_date_can_be_corrected_and_is_logged(shop):
    _, _, as_ = shop
    oil = part(as_, best_before=True)
    received(as_, oil, [lot("A", 1, day(10))])
    lot_id = part_lots(as_, oil)[0]["id"]

    response = as_("lager").patch(f"/workshop/stock-lots/{lot_id}", json={"best_before": day(20)})

    assert response.status_code == 200 and response.json()["best_before"] == day(20)
    entry = next(row for row in as_("admin").get("/audit-log").json()
                 if row["action"] == "stock_lot.changed")
    assert (entry["details"]["best_before_from"], entry["details"]["best_before_to"]) == (day(10), day(20))


def test_the_history_of_a_batch_shows_its_work_orders(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    oil = part(as_)
    received(as_, oil, [lot("A", 3)], place=bil)
    order = new_order(as_)
    taken(withdraw(as_, oil, order, 2))
    lot_id = part_lots(as_, oil)[0]["id"]

    rows = as_("viewer").get("/workshop/stock-movements", params={"lot_id": lot_id}).json()

    assert [(row["kind"], row["quantity"], row["work_order_id"]) for row in rows] == [
        ("withdrawal", -2, order["id"]), ("receipt", 3, None),
    ]


def test_part_of_a_number_finds_lots_of_any_part(shop):
    _, _, as_ = shop
    pump = part(as_, "serial")
    oil = part(as_)
    received(as_, pump, [lot("HP-58213"), lot("HP-58214")])
    received(as_, oil, [lot("OL_2609", 2)])

    found = as_("viewer").get("/workshop/stock-lots", params={"q": "5821"}).json()
    assert sorted(row["number"] for row in found) == ["HP-58213", "HP-58214"]
    # LIKE wildcards in the typed text are taken literally.
    assert [row["number"] for row in as_("viewer").get("/workshop/stock-lots", params={"q": "l_2"}).json()] == ["OL_2609"]
    assert as_("viewer").get("/workshop/stock-lots", params={"q": "%"}).status_code == 422
    assert as_("viewer").get("/workshop/stock-lots", params={"q": "x%"}).json() == []


def test_a_serial_number_traces_to_the_customer_and_machine(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    pump = part(as_, "serial")
    received(as_, pump, [lot("SN-9")], place=bil, reference="FS-100")
    customer = as_("admin").post("/workshop/customers", json={"name": "Ekholms Åkeri"}).json()
    machine = as_("admin").post("/workshop/machines", json={
        "machine_number": "MK-77", "model": "Volvo L60H", "customer_id": customer["id"],
    }).json()
    order = as_("admin").post("/workshop/work-orders", json={"description": "Pump", "machine_id": machine["id"]}).json()
    taken(withdraw(as_, pump, order, 1, [lot("SN-9")]))
    lot_id = part_lots(as_, pump, include_empty=True)[0]["id"]

    trace = as_("viewer").get(f"/workshop/stock-lots/{lot_id}/trace").json()

    assert trace["lot"]["number"] == "SN-9" and trace["lot"]["quantity"] == 0
    receipt, withdrawal = trace["events"]
    assert (receipt["kind"], receipt["quantity"], receipt["reference"], receipt["location_code"]) == (
        "receipt", 1, "FS-100", bil["code"])
    assert (withdrawal["kind"], withdrawal["quantity"], withdrawal["order_number"],
            withdrawal["customer_name"], withdrawal["machine_number"]) == (
        "withdrawal", -1, order["order_number"], "Ekholms Åkeri", "MK-77")


def test_companies_never_see_each_others_lots(shop, client):
    _, users, as_ = shop
    _, _, other = new_shop(client)
    oil = part(as_)
    received(as_, oil, [lot("SECRET-1", 1)])
    lot_id = part_lots(as_, oil)[0]["id"]
    their_oil = part(other)

    assert other("viewer").get(f"/workshop/parts/{oil['id']}/lots").status_code == 404
    assert other("viewer").get("/workshop/stock-lots", params={"number": "SECRET-1"}).json() == []
    assert other("viewer").get("/workshop/stock-movements", params={"lot_id": lot_id}).status_code == 404
    assert other("viewer").get(f"/workshop/stock-lots/{lot_id}/trace").status_code == 404
    assert other("viewer").get("/workshop/stock-lots", params={"q": "SECRET"}).json() == []
    assert other("admin").patch(f"/workshop/stock-lots/{lot_id}", json={"best_before": day(1)}).status_code == 404
    # The same number in another company is another lot.
    assert receive(other, their_oil, [lot("SECRET-1", 1)]).status_code == 201
    assert len(part_lots(as_, oil)) == 1


# -------------------------
# What the database guarantees
# -------------------------

def _first(db, sql, **params):
    return db.execute(text(sql), params).one()


def test_the_database_refuses_a_movement_without_a_lot_for_a_tracked_part(shop):
    _, users, as_ = shop
    oil = part(as_)
    received(as_, oil, [lot("A", 1)])

    with TestingSessionLocal() as db:
        receipt_id, location_id = _first(
            db, "SELECT id, location_id FROM stock_receipts WHERE part_id = :part", part=oil["id"])
        with pytest.raises(DBAPIError, match="must name a lot"):
            db.execute(text(
                "INSERT INTO stock_movements (id, tenant_id, part_id, location_id, kind, quantity, "
                "user_id, receipt_id, created_at) SELECT gen_random_uuid(), tenant_id, :part, :location, "
                "'receipt', 1, user_id, :receipt, now() FROM stock_receipts WHERE id = :receipt"
            ), {"part": oil["id"], "location": location_id, "receipt": receipt_id})
        db.rollback()


def test_the_database_keeps_a_lot_on_its_own_part(shop):
    _, _, as_ = shop
    oil = part(as_)
    grease = part(as_)
    received(as_, oil, [lot("A", 1)])
    received(as_, grease, [lot("G", 1)])
    oil_lot = part_lots(as_, oil)[0]["id"]

    with TestingSessionLocal() as db:
        receipt_id, location_id = _first(
            db, "SELECT id, location_id FROM stock_receipts WHERE part_id = :part", part=grease["id"])
        # The trigger's lot balance meets the same composite key first.
        with pytest.raises(DBAPIError, match="lot_same_part"):
            db.execute(text(
                "INSERT INTO stock_movements (id, tenant_id, part_id, location_id, kind, quantity, "
                "user_id, receipt_id, lot_id, created_at) SELECT gen_random_uuid(), tenant_id, part_id, "
                ":location, 'receipt', 1, user_id, id, :lot, now() FROM stock_receipts WHERE id = :receipt"
            ), {"location": location_id, "receipt": receipt_id, "lot": oil_lot})
        db.rollback()


def test_lot_balances_change_only_through_the_ledger(shop):
    _, _, as_ = shop
    oil = part(as_)
    received(as_, oil, [lot("A", 1)])

    with TestingSessionLocal() as db:
        with pytest.raises(DBAPIError, match="lot balances change only through stock_movements"):
            db.execute(text("UPDATE stock_lot_balances SET quantity = 99 WHERE part_id = :part"),
                       {"part": oil["id"]})
        db.rollback()
        with pytest.raises(DBAPIError, match="lot balances change only through stock_movements"):
            db.execute(text("DELETE FROM stock_lot_balances WHERE part_id = :part"), {"part": oil["id"]})
        db.rollback()


def test_an_unknown_time_zone_is_refused():
    with pytest.raises(ValidationError, match="not a known time zone"):
        Settings(WORKSHOP_TIMEZONE="Mars/Olympus_Mons")


def test_the_workshop_day_follows_its_time_zone(monkeypatch):
    monkeypatch.setattr(lots_module.settings, "WORKSHOP_TIMEZONE", "Pacific/Kiritimati")
    ahead = lots_module.today()
    monkeypatch.setattr(lots_module.settings, "WORKSHOP_TIMEZONE", "Pacific/Pago_Pago")
    behind = lots_module.today()

    # UTC+14 and UTC-11 are 25 hours apart: one day, or two during the
    # hour when Kiritimati has already reached the day after tomorrow.
    assert ahead - behind in (timedelta(days=1), timedelta(days=2))


# -------------------------
# The migration
# -------------------------

def test_the_downgrade_keeps_balances_and_drops_the_lots(shop):
    _, users, as_ = shop
    bil = van(as_, users)
    warehouse = default_location(as_)
    oil = part(as_, "none", stock=5)
    assert change_tracking(as_, oil, "batch", [
        {**lot("A", 5), "location_id": warehouse["id"]},
    ]).status_code == 200
    assert move(as_, oil, warehouse, bil, 2).status_code == 201

    with test_engine.connect() as connection:
        outer = connection.begin()
        try:
            command.downgrade(alembic_config(connection), "a3c9e5f17b42")
            balances = dict(connection.execute(text(
                "SELECT l.code, b.quantity FROM stock_balances b JOIN stock_locations l "
                "ON l.id = b.location_id WHERE b.part_id = :part"
            ), {"part": oil["id"]}).all())
            kinds = connection.execute(text(
                "SELECT count(*) FROM stock_movements WHERE kind NOT IN "
                "('opening_balance', 'receipt', 'withdrawal', 'return', 'transfer_out', "
                "'transfer_in', 'count_adjustment')"
            )).scalar()
            tables = connection.execute(text(
                "SELECT count(*) FROM information_schema.tables WHERE table_name = 'stock_lots'"
            )).scalar()
            command.upgrade(alembic_config(connection), "head")
        finally:
            outer.rollback()

    assert balances == {"HUVUDLAGER": Decimal("3.000"), bil["code"]: Decimal("2.000")}
    assert (kinds, tables) == (0, 0)


def test_the_downgrade_refuses_while_a_lot_count_is_pending(shop):
    _, _, as_ = shop
    oil = part(as_)
    received(as_, oil, [lot("A", 2)])
    assert count(as_, oil, 1, default_location(as_), "A").status_code == 201

    with test_engine.connect() as connection:
        with pytest.raises(RuntimeError, match="1 counts of a batch or serial number are pending"):
            with connection.begin():
                command.downgrade(alembic_config(connection), "a3c9e5f17b42")

    with TestingSessionLocal() as db:
        assert db.execute(text("SELECT count(*) FROM stock_lots")).scalar() == 1


def test_the_migration_keeps_its_own_copy_of_the_character_rule():
    import importlib.util
    from pathlib import Path
    from app.workshop.part_number_rules import FORBIDDEN_POSTGRES_CLASS

    path = Path(__file__).resolve().parent.parent / "migrations" / "versions" / "b6f1d3a8c2e9_add_stock_lots.py"
    spec = importlib.util.spec_from_file_location("lots_migration", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    assert module.FORBIDDEN_POSTGRES_CLASS == FORBIDDEN_POSTGRES_CLASS
