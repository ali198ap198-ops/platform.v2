"""Stock counts (inventeringar): many balances, many counters, one approval."""

import uuid

from decimal import Decimal

import pytest
from alembic import command
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from conftest import TestingSessionLocal, alembic_config, test_engine

from app.security.permissions import UserRole

from test_locations import (
    balance,
    default_location,
    flagged,
    location,
    new_order,
    new_part,
    new_shop,
    shelf,
    transfer,
    van,
)
from test_lots import (
    change_tracking,
    count as reconcile,
    day,
    lot,
    lot_at,
    part as tracked_part,
    received,
    review,
    withdraw,
)
from test_workshop import act_as, create_user


@pytest.fixture
def shop(client):
    return new_shop(client)


def start(as_, kind="full", who="lager", place=None, **fields):
    body = {"name": f"Inventering {kind}", "kind": kind, **fields}
    if place is not None:
        body["location_id"] = place["id"]
    return as_(who).post("/workshop/stock-counts", json=body)


def started(as_, kind="full", who="lager", place=None, **fields):
    response = start(as_, kind, who, place, **fields)
    assert response.status_code == 201, response.text
    return response.json()


def detail(as_, counted, who="lager"):
    response = as_(who).get(f"/workshop/stock-counts/{counted['id']}")
    assert response.status_code == 200, response.text
    return response.json()


def line_of(counted, item, place, number=None):
    for line in counted["lines"]:
        if (line["part_id"], line["location_id"]) == (item["id"], place["id"]) and (
            number is None or line["lot_number"] == number
        ):
            return line
    return None


def enter(as_, counted, entries, who="lager"):
    return as_(who).post(f"/workshop/stock-counts/{counted['id']}/entries", json={"entries": entries})


def entered(as_, counted, entries, who="lager"):
    response = enter(as_, counted, entries, who)
    assert response.status_code == 200, response.text
    return response.json()


def on_line(line, quantity, comment=None):
    body = {"line_id": line["id"], "quantity": quantity}
    if comment is not None:
        body["comment"] = comment
    return body


def found(item, place, quantity, number=None, best_before=None):
    body = {"part_id": item["id"], "location_id": place["id"], "quantity": quantity}
    if number is not None:
        body["lot_number"] = number
    if best_before is not None:
        body["best_before"] = best_before
    return body


def act(as_, counted, action, who="admin", body=None):
    return as_(who).post(f"/workshop/stock-counts/{counted['id']}/{action}", json=body)


def done(as_, counted, action, who="admin", body=None):
    response = act(as_, counted, action, who, body)
    assert response.status_code == 200, response.text
    return response.json()


def count_all(as_, counted, quantities, who="lager"):
    """Count every line: quantities maps line id -> counted, default the
    expected quantity (read by an approver)."""
    lines = detail(as_, counted, "admin")["lines"]
    return entered(as_, counted, [
        on_line(line, quantities.get(line["id"], 0)) for line in lines
    ], who)


def movements(as_, item, place=None):
    params = {"part_id": item["id"]}
    if place is not None:
        params["location_id"] = place["id"]
    response = as_("admin").get("/workshop/stock-movements", params=params)
    assert response.status_code == 200, response.text
    return response.json()


# -------------------------
# Starting a count
# -------------------------

def test_a_full_count_lists_every_balance_in_stock_or_flagged(shop):
    _, users, as_ = shop
    warehouse = default_location(as_)
    bil = van(as_, users)
    filters = new_part(as_, stock=5)
    oil = new_part(as_, stock=2)
    empty = new_part(as_, stock=0)
    assert transfer(as_, oil, warehouse, bil, 2).status_code == 201
    # Taken below zero: flagged at zero stock after a receipt.
    taken = new_part(as_, stock=0)
    assert withdraw(as_, taken, new_order(as_), 1, place=bil).status_code == 201

    counted = started(as_)

    places = {(line["part_id"], line["location_id"]) for line in counted["lines"]}
    assert places == {
        (filters["id"], warehouse["id"]),
        (oil["id"], bil["id"]),
        (taken["id"], bil["id"]),
    }
    assert empty["id"] not in {line["part_id"] for line in counted["lines"]}
    assert counted["status"] == "counting"
    assert (counted["line_count"], counted["counted_count"]) == (3, 0)
    assert all(line["counted"] is None and line["expected"] is None for line in counted["lines"])


def test_a_count_of_a_location_covers_every_location_in_it(shop):
    _, users, as_ = shop
    warehouse = default_location(as_)
    hylla = shelf(as_, "14B")
    fack = location(as_, "bin", "14B-1", parent=hylla)
    bil = van(as_, users)
    on_shelf = new_part(as_, stock=1, default_location=hylla)
    in_bin = new_part(as_, stock=1, default_location=fack)
    in_van = new_part(as_, stock=1, default_location=bil)

    counted = started(as_, place=hylla)

    assert {line["part_id"] for line in counted["lines"]} == {on_shelf["id"], in_bin["id"]}
    assert counted["location_id"] == hylla["id"]
    done(as_, counted, "cancel", who="lager")
    whole = started(as_, place=warehouse)
    assert {line["part_id"] for line in whole["lines"]} == {on_shelf["id"], in_bin["id"]}
    assert in_van["id"] in {line["part_id"] for line in started(as_, place=bil)["lines"]}


def test_a_rolling_count_takes_the_parts_counted_longest_ago(shop):
    _, _, as_ = shop
    warehouse = default_location(as_)
    recent = new_part(as_, stock=3, article_number="A-RECENT")
    never_a = new_part(as_, stock=3, article_number="B-NEVER")
    never_b = new_part(as_, stock=3, article_number="C-NEVER")
    review(as_, reconcile(as_, recent, 3, warehouse).json())

    counted = started(as_, "rolling", parts=2)

    assert {line["part_id"] for line in counted["lines"]} == {never_a["id"], never_b["id"]}


def test_a_flagged_count_takes_only_flagged_balances(shop):
    _, _, as_ = shop
    warehouse = default_location(as_)
    new_part(as_, stock=4)
    short = new_part(as_, stock=1)
    assert withdraw(as_, short, new_order(as_), 3, place=warehouse).status_code == 201

    counted = started(as_, "flagged")

    assert [line["part_id"] for line in counted["lines"]] == [short["id"]]


@pytest.mark.parametrize(("fields", "status"), [
    ({"kind": "everything"}, 422),
    ({"kind": "full", "parts": 5}, 422),
    ({"kind": "rolling", "parts": 0}, 422),
    ({"kind": "rolling", "parts": 501}, 422),
    ({"kind": "full", "name": " "}, 422),
])
def test_impossible_counts_are_refused(shop, fields, status):
    _, _, as_ = shop
    new_part(as_, stock=1)

    response = as_("lager").post("/workshop/stock-counts", json={"name": "Inventering", **fields})

    assert response.status_code == status, response.text


def test_stock_already_being_counted_is_not_counted_twice(shop):
    _, _, as_ = shop
    new_part(as_, stock=1)
    first = started(as_)

    again = start(as_)
    assert again.status_code == 409
    assert "already being counted" in again.json()["detail"]

    done(as_, first, "cancel", who="lager")
    assert len(started(as_)["lines"]) == 1


def test_a_count_of_an_archived_location_is_refused(shop):
    _, _, as_ = shop
    hylla = shelf(as_, "12A")
    assert as_("admin").post(f"/workshop/locations/{hylla['id']}/archive").status_code == 200

    assert start(as_, place=hylla).status_code == 409


# -------------------------
# Counting
# -------------------------

def test_the_entries_of_several_people_add_up(shop):
    _, users, as_ = shop
    warehouse = default_location(as_)
    item = new_part(as_, stock=10)
    counted = started(as_)
    line = line_of(counted, item, warehouse)

    entered(as_, counted, [on_line(line, 4, "Hylla 1")], who="lager")
    [after] = entered(as_, counted, [on_line(line, 5, "Hylla 2")], who="admin")

    assert after["counted"] == 9
    assert [(e["quantity"], e["user_id"], e["comment"]) for e in after["entries"]] == [
        (4, str(users["lager"]), "Hylla 1"),
        (5, str(users["admin"]), "Hylla 2"),
    ]
    assert detail(as_, counted)["counted_count"] == 1


def test_a_negative_entry_corrects_but_cannot_go_below_zero(shop):
    _, _, as_ = shop
    item = new_part(as_, stock=10)
    counted = started(as_)
    line = counted["lines"][0]
    entered(as_, counted, [on_line(line, 3)])

    [after] = entered(as_, counted, [on_line(line, -1)])
    assert after["counted"] == 2

    refused = enter(as_, counted, [on_line(line, -3)])
    assert refused.status_code == 422
    assert refused.json()["detail"] == "The counted quantity cannot be below zero"
    assert line_of(detail(as_, counted), item, default_location(as_))["counted"] == 2


def test_zero_records_that_none_were_there(shop):
    _, _, as_ = shop
    new_part(as_, stock=2)
    counted = started(as_)

    [after] = entered(as_, counted, [on_line(counted["lines"][0], 0)])

    assert after["counted"] == 0
    assert after["expected"] == 2
    assert after["difference"] == -2


def test_one_bad_entry_saves_none(shop):
    _, _, as_ = shop
    new_part(as_, stock=2)
    new_part(as_, stock=2, whole_units=True)
    counted = started(as_)
    first, second = counted["lines"]
    bad = first if first["whole_units"] else second
    good = second if bad is first else first

    response = enter(as_, counted, [on_line(good, 2), on_line(bad, 1.5)])

    assert response.status_code == 422
    assert detail(as_, counted)["counted_count"] == 0


def test_only_lines_of_the_count_are_counted(shop):
    _, users, as_ = shop
    new_part(as_, stock=2)
    bil = van(as_, users)
    in_van = new_part(as_, stock=1, default_location=bil)
    counted = started(as_, place=default_location(as_))
    other = started(as_, place=bil)
    assert line_of(other, in_van, bil) is not None

    for line_id in (str(uuid.uuid4()), other["lines"][0]["id"]):
        response = enter(as_, counted, [{"line_id": line_id, "quantity": 1}])
        assert response.status_code == 404


@pytest.mark.parametrize("entry", [
    {"quantity": 1},
    {"line_id": str(uuid.uuid4()), "part_id": str(uuid.uuid4()), "location_id": str(uuid.uuid4()),
     "quantity": 1},
    {"line_id": str(uuid.uuid4()), "lot_number": "A", "quantity": 1},
    {"part_id": str(uuid.uuid4()), "quantity": 1},
])
def test_an_entry_names_a_line_or_a_part_and_a_location(shop, entry):
    _, _, as_ = shop
    new_part(as_, stock=2)
    counted = started(as_)

    assert enter(as_, counted, [entry]).status_code == 422


def test_goods_found_where_the_count_did_not_expect_them_get_a_line(shop):
    _, users, as_ = shop
    warehouse = default_location(as_)
    bil = van(as_, users)
    expected = new_part(as_, stock=1)
    stray = new_part(as_, stock=0)
    counted = started(as_)

    [line] = entered(as_, counted, [found(stray, bil, 2)])

    assert (line["found"], line["counted"], line["part_id"], line["location_id"]) == (
        True, 2, stray["id"], bil["id"],
    )
    assert line_of(detail(as_, counted), expected, warehouse)["found"] is False
    assert detail(as_, counted)["line_count"] == 2


def test_found_goods_are_counted_on_the_line_already_there(shop):
    _, _, as_ = shop
    warehouse = default_location(as_)
    item = new_part(as_, stock=3)
    counted = started(as_)

    entered(as_, counted, [found(item, warehouse, 1), found(item, warehouse, 2)])

    line = line_of(detail(as_, counted), item, warehouse)
    assert (line["found"], line["counted"], len(detail(as_, counted)["lines"])) == (False, 3, 1)


def test_goods_outside_the_counted_location_are_refused(shop):
    _, users, as_ = shop
    hylla = shelf(as_, "14B")
    bil = van(as_, users)
    new_part(as_, stock=1, default_location=hylla)
    stray = new_part(as_, stock=0)
    counted = started(as_, place=hylla)

    response = enter(as_, counted, [found(stray, bil, 1)])

    assert response.status_code == 422
    assert response.json()["detail"] == "The location is not part of the count"


def test_quantities_follow_the_parts_unit(shop):
    _, _, as_ = shop
    new_part(as_, stock=2, whole_units=True)
    counted = started(as_)

    response = enter(as_, counted, [on_line(counted["lines"][0], 1.5)])

    assert response.status_code == 422
    assert response.json()["detail"] == "The part is counted in whole units"


# -------------------------
# Blind counts
# -------------------------

def test_a_blind_count_hides_what_the_system_expects_until_review(shop):
    _, _, as_ = shop
    new_part(as_, stock=5, purchase_price="10.00")
    counted = started(as_, blind=True)
    line = counted["lines"][0]

    [seen] = entered(as_, counted, [on_line(line, 4)])
    assert (seen["counted"], seen["expected"], seen["difference"], seen["difference_value"]) == (
        4, None, None, None,
    )
    assert detail(as_, counted, "admin")["shows_expected"] is False

    done(as_, counted, "submit", who="lager")

    by_counter = detail(as_, counted, "lager")
    by_approver = detail(as_, counted, "admin")
    assert by_counter["shows_expected"] is False
    assert by_counter["lines"][0]["expected"] is None
    assert by_approver["shows_expected"] is True
    assert (by_approver["lines"][0]["expected"], by_approver["lines"][0]["difference"]) == (5, -1)

    done(as_, counted, "approve")
    assert detail(as_, counted, "lager")["lines"][0]["expected"] == 5


def test_an_open_count_shows_expected_quantities_to_everyone(shop):
    _, _, as_ = shop
    new_part(as_, stock=5)
    counted = started(as_)

    [line] = entered(as_, counted, [on_line(counted["lines"][0], 5)])

    assert (line["expected"], line["difference"]) == (5, 0)
    assert detail(as_, counted, "viewer")["shows_expected"] is True


# -------------------------
# Review and approval
# -------------------------

def test_every_line_is_counted_before_review(shop):
    _, _, as_ = shop
    new_part(as_, stock=1)
    new_part(as_, stock=1)
    counted = started(as_)
    entered(as_, counted, [on_line(counted["lines"][0], 1)])

    response = act(as_, counted, "submit", who="lager")

    assert response.status_code == 409
    assert response.json()["detail"] == "1 lines are not counted yet. Count them (0 if none are there)."


def test_approval_posts_the_differences_through_the_ledger(shop):
    _, users, as_ = shop
    warehouse = default_location(as_)
    short = new_part(as_, stock=5, purchase_price="120.00")
    exact = new_part(as_, stock=2, purchase_price="50.00")
    extra = new_part(as_, stock=1)
    counted = started(as_)
    entered(as_, counted, [
        on_line(line_of(counted, short, warehouse), 3),
        on_line(line_of(counted, exact, warehouse), 2),
        on_line(line_of(counted, extra, warehouse), 4),
    ])
    reviewed = done(as_, counted, "submit", who="lager")
    assert reviewed["status"] == "review"
    assert reviewed["submitted_by"] == str(users["lager"])
    assert reviewed["difference_value"] == "-240.00"
    assert line_of(reviewed, extra, warehouse)["difference_value"] is None

    approved = done(as_, counted, "approve")

    assert approved["status"] == "approved"
    assert approved["approved_by"] == str(users["admin"])
    assert (balance(as_, short, warehouse), balance(as_, exact, warehouse), balance(as_, extra, warehouse)) == (
        Decimal("3"), Decimal("2"), Decimal("4"),
    )
    [latest, *_] = movements(as_, short)
    assert (latest["kind"], latest["quantity"], latest["stock_count_id"], latest["user_id"]) == (
        "stock_count", -2, counted["id"], str(users["admin"]),
    )
    assert movements(as_, exact)[0]["kind"] != "stock_count"

    with TestingSessionLocal() as db:
        action, details = db.execute(text(
            "SELECT action, details FROM audit_log WHERE entity_id = :id"
        ), {"id": counted["id"]}).one()
    assert action == "stock_count.approved"
    assert details == {"name": "Inventering full", "kind": "full", "lines": 3, "adjusted": 2,
                       "value": "-240.00"}


def test_an_approved_count_is_locked(shop):
    _, _, as_ = shop
    new_part(as_, stock=1)
    counted = started(as_)
    count_all(as_, counted, {counted["lines"][0]["id"]: 1})
    done(as_, counted, "submit", who="lager")
    done(as_, counted, "approve")

    line = counted["lines"][0]
    assert enter(as_, counted, [on_line(line, 1)]).status_code == 409
    assert act(as_, counted, "approve").status_code == 409
    assert act(as_, counted, "cancel").status_code == 409
    assert act(as_, counted, "recount", body={"line_ids": [line["id"]]}).status_code == 409
    assert as_("lager").patch(
        f"/workshop/stock-counts/{counted['id']}/lines/{line['id']}", json={"note": "x"},
    ).status_code == 409


def test_approval_clears_the_count_flag(shop):
    _, _, as_ = shop
    warehouse = default_location(as_)
    short = new_part(as_, stock=1)
    assert withdraw(as_, short, new_order(as_), 2, place=warehouse).status_code == 201
    assert flagged(as_, short, warehouse)
    counted = started(as_, "flagged")
    entered(as_, counted, [on_line(counted["lines"][0], 0)])
    done(as_, counted, "submit", who="lager")

    done(as_, counted, "approve")

    assert (balance(as_, short, warehouse), flagged(as_, short, warehouse)) == (Decimal("0"), False)


def test_stock_taken_while_counting_is_kept(shop):
    _, _, as_ = shop
    warehouse = default_location(as_)
    item = new_part(as_, stock=5)
    counted = started(as_)
    # Counted 4 on the shelf (one was missing), then a technician took 2.
    entered(as_, counted, [on_line(counted["lines"][0], 4)])
    assert withdraw(as_, item, new_order(as_), 2, place=warehouse).status_code == 201
    done(as_, counted, "submit", who="lager")

    line = detail(as_, counted, "admin")["lines"][0]
    assert (line["expected"], line["counted"], line["difference"], line["moved_since"]) == (5, 4, -1, -2)

    approved = done(as_, counted, "approve")
    assert balance(as_, item, warehouse) == Decimal("2")
    # Once decided, the approval's own movement is not stock moved since.
    assert approved["lines"][0]["moved_since"] is None


def test_whoever_counted_cannot_approve(shop):
    _, _, as_ = shop
    new_part(as_, stock=1)
    counted = started(as_, who="admin")
    entered(as_, counted, [on_line(counted["lines"][0], 1)], who="admin")
    done(as_, counted, "submit", who="admin")

    response = act(as_, counted, "approve", who="admin")

    assert response.status_code == 409
    assert response.json()["detail"] == "You counted in this count. Someone else must approve it."
    assert detail(as_, counted, "admin")["counted_by_you"] is True
    assert act(as_, counted, "approve", who="lager").status_code == 403


def test_registering_unknown_goods_also_counts_as_counting(shop):
    _, _, as_ = shop
    new_part(as_, stock=1)
    counted = started(as_)
    entered(as_, counted, [on_line(counted["lines"][0], 1)])
    unknown = as_("admin").post(f"/workshop/stock-counts/{counted['id']}/unknowns", json={
        "location_id": default_location(as_)["id"], "description": "Blå slang", "quantity": 1,
    })
    assert unknown.status_code == 201
    done(as_, counted, "unknowns/{}/resolve".format(unknown.json()["id"]), who="lager",
         body={"resolution": "dismissed"})
    done(as_, counted, "submit", who="lager")

    assert act(as_, counted, "approve", who="admin").status_code == 409


def test_creating_a_count_is_not_counting(shop):
    _, _, as_ = shop
    new_part(as_, stock=1)
    counted = started(as_, who="admin")
    entered(as_, counted, [on_line(counted["lines"][0], 1)], who="lager")
    done(as_, counted, "submit", who="lager")

    assert done(as_, counted, "approve", who="admin")["status"] == "approved"


# -------------------------
# Recounts
# -------------------------

def test_a_recount_starts_a_new_round_of_the_lines_sent_back(shop):
    _, _, as_ = shop
    warehouse = default_location(as_)
    doubtful = new_part(as_, stock=6)
    certain = new_part(as_, stock=2)
    counted = started(as_)
    entered(as_, counted, [
        on_line(line_of(counted, doubtful, warehouse), 1),
        on_line(line_of(counted, certain, warehouse), 2),
    ])
    done(as_, counted, "submit", who="lager")

    again = done(as_, counted, "recount", body={"line_ids": [line_of(counted, doubtful, warehouse)["id"]]})

    assert again["status"] == "counting"
    sent_back = line_of(again, doubtful, warehouse)
    assert (sent_back["round"], sent_back["recount"], sent_back["counted"], sent_back["expected"]) == (
        2, True, None, None,
    )
    assert line_of(again, certain, warehouse)["counted"] == 2
    assert act(as_, counted, "submit", who="lager").status_code == 409

    [recounted] = entered(as_, counted, [on_line(sent_back, 6)])
    assert (recounted["counted"], recounted["recount"], recounted["round"]) == (6, False, 2)
    assert [entry["round"] for entry in recounted["entries"]] == [1, 2]

    done(as_, counted, "submit", who="lager")
    done(as_, counted, "approve")
    assert balance(as_, doubtful, warehouse) == Decimal("6")


def test_only_a_count_in_review_is_sent_back(shop):
    _, _, as_ = shop
    new_part(as_, stock=1)
    counted = started(as_)

    response = act(as_, counted, "recount", body={"line_ids": [counted["lines"][0]["id"]]})

    assert response.status_code == 409


def test_a_count_goes_stale_when_its_stock_is_counted_elsewhere(shop):
    _, _, as_ = shop
    warehouse = default_location(as_)
    item = new_part(as_, stock=5)
    # A single count registered before the stock count started.
    single = reconcile(as_, item, 4, warehouse).json()
    counted = started(as_)
    entered(as_, counted, [on_line(counted["lines"][0], 4)])
    assert review(as_, single).status_code == 200
    done(as_, counted, "submit", who="lager")

    stale = act(as_, counted, "approve")

    assert stale.status_code == 409
    assert stale.json()["detail"].startswith("The stock of 1 lines was counted again")
    done(as_, counted, "recount", body={"line_ids": [counted["lines"][0]["id"]]})
    entered(as_, counted, [on_line(counted["lines"][0], 4)])
    done(as_, counted, "submit", who="lager")
    done(as_, counted, "approve")
    assert balance(as_, item, warehouse) == Decimal("4")


# -------------------------
# Reasons, notes and value
# -------------------------

def test_a_line_gets_a_reason_and_a_note(shop):
    _, _, as_ = shop
    new_part(as_, stock=3)
    counted = started(as_)
    line = counted["lines"][0]
    path = f"/workshop/stock-counts/{counted['id']}/lines/{line['id']}"

    given = as_("lager").patch(path, json={"reason": "damaged", "note": "  Trasig förpackning "})
    assert given.status_code == 200, given.text
    assert (given.json()["reason"], given.json()["note"]) == ("damaged", "Trasig förpackning")

    kept = as_("lager").patch(path, json={"note": ""}).json()
    assert (kept["reason"], kept["note"]) == ("damaged", None)
    assert as_("lager").patch(path, json={"reason": "lost"}).status_code == 422


# -------------------------
# Unknown goods
# -------------------------

def test_unknown_goods_are_linked_to_a_part_or_dismissed_before_approval(shop):
    _, users, as_ = shop
    warehouse = default_location(as_)
    known = new_part(as_, stock=1)
    later = new_part(as_, stock=0, purchase_price="15.00")
    counted = started(as_)
    entered(as_, counted, [on_line(counted["lines"][0], 1)])
    base = f"/workshop/stock-counts/{counted['id']}/unknowns"
    hose = as_("lager").post(base, json={
        "location_id": warehouse["id"], "description": "Blå slang 2 m", "code": " 7391234567890 ",
        "quantity": 3,
    }).json()
    junk = as_("lager").post(base, json={
        "location_id": warehouse["id"], "description": "Tom kartong", "quantity": 1,
    }).json()
    assert (hose["code"], hose["user_id"], hose["resolution"]) == ("7391234567890", str(users["lager"]), None)
    done(as_, counted, "submit", who="lager")
    assert detail(as_, counted)["open_unknown_count"] == 2

    refused = act(as_, counted, "approve")
    assert refused.status_code == 409
    assert refused.json()["detail"] == "2 unknown items are not linked to a part or dismissed yet"

    linked = done(as_, counted, f"unknowns/{hose['id']}/resolve",
                  body={"resolution": "linked", "part_id": later["id"], "comment": "Ny artikel"})
    done(as_, counted, f"unknowns/{junk['id']}/resolve", body={"resolution": "dismissed"})
    assert (linked["resolution"], linked["resolved_by"], linked["resolution_comment"]) == (
        "linked", str(users["admin"]), "Ny artikel",
    )
    line = line_of(detail(as_, counted, "admin"), later, warehouse)
    assert (line["found"], line["counted"], line["id"]) == (True, 3, linked["line_id"])
    # Counted by the one who found the goods, so the approver still may approve.
    assert line["entries"][0]["user_id"] == str(users["lager"])
    assert act(as_, counted, f"unknowns/{junk['id']}/resolve",
               body={"resolution": "dismissed"}).status_code == 409

    done(as_, counted, "approve")
    assert (balance(as_, known, warehouse), balance(as_, later, warehouse)) == (Decimal("1"), Decimal("3"))


@pytest.mark.parametrize("body", [
    {"resolution": "linked"},
    {"resolution": "dismissed", "part_id": str(uuid.uuid4())},
    {"resolution": "kept"},
])
def test_a_resolution_says_what_the_goods_are(shop, body):
    _, _, as_ = shop
    new_part(as_, stock=1)
    counted = started(as_)
    hose = as_("lager").post(f"/workshop/stock-counts/{counted['id']}/unknowns", json={
        "location_id": default_location(as_)["id"], "description": "Slang", "quantity": 1,
    }).json()

    assert act(as_, counted, f"unknowns/{hose['id']}/resolve", body=body).status_code == 422


# -------------------------
# Batches and serial numbers
# -------------------------

def test_a_part_with_batches_is_counted_per_batch(shop):
    _, _, as_ = shop
    warehouse = default_location(as_)
    oil = tracked_part(as_, best_before=True)
    received(as_, oil, [lot("A", 3, day(30)), lot("B", 2, day(60))])
    counted = started(as_)

    assert {line["lot_number"] for line in counted["lines"]} == {"A", "B"}
    entered(as_, counted, [
        on_line(line_of(counted, oil, warehouse, "A"), 3),
        on_line(line_of(counted, oil, warehouse, "B"), 1),
        found(oil, warehouse, 4, "C", day(90)),
    ])
    missing_date = enter(as_, counted, [found(oil, warehouse, 1, "D")])
    assert missing_date.status_code == 422
    no_lot = enter(as_, counted, [found(oil, warehouse, 1)])
    assert no_lot.json()["detail"] == "Give the batch or serial number counted"
    done(as_, counted, "submit", who="lager")
    done(as_, counted, "approve")

    assert (lot_at(as_, oil, "A", warehouse), lot_at(as_, oil, "B", warehouse),
            lot_at(as_, oil, "C", warehouse)) == (Decimal("3"), Decimal("1"), Decimal("4"))
    assert balance(as_, oil, warehouse) == Decimal("8")


def test_a_serial_number_is_one_unit_in_a_count(shop):
    _, _, as_ = shop
    warehouse = default_location(as_)
    pump = tracked_part(as_, "serial", whole_units=True)
    received(as_, pump, [lot("SN-1")])
    counted = started(as_)

    response = enter(as_, counted, [on_line(counted["lines"][0], 2)])
    assert response.status_code == 422
    assert response.json()["detail"] == "A serial number is one unit"
    assert enter(as_, counted, [found(pump, warehouse, 1, "SN-1")]).status_code == 200


def test_an_untracked_part_is_counted_without_a_lot(shop):
    _, _, as_ = shop
    warehouse = default_location(as_)
    item = new_part(as_, stock=1)
    counted = started(as_)

    response = enter(as_, counted, [found(item, warehouse, 1, "A")])

    assert response.status_code == 422
    assert response.json()["detail"] == "The part is not tracked per batch or serial number"


# -------------------------
# What a count keeps others from doing
# -------------------------

def test_a_single_count_of_stock_being_counted_is_refused(shop):
    _, _, as_ = shop
    warehouse = default_location(as_)
    item = new_part(as_, stock=2)
    started(as_)

    response = reconcile(as_, item, 1, warehouse)

    assert response.status_code == 409
    assert response.json()["detail"] == (
        'The stock is being counted in the stock count "Inventering full". Count it there.'
    )


def test_a_part_being_counted_keeps_its_tracking(shop):
    _, _, as_ = shop
    warehouse = default_location(as_)
    item = new_part(as_, stock=2)
    counted = started(as_)

    response = change_tracking(as_, item, "batch", [{**lot("A", 2), "location_id": warehouse["id"]}])

    assert response.status_code == 409
    assert response.json()["detail"].startswith("The part is being counted")
    done(as_, counted, "cancel", who="lager")
    assert change_tracking(as_, item, "batch", [
        {**lot("A", 2), "location_id": warehouse["id"]},
    ]).status_code == 200


def test_a_location_being_counted_is_not_archived(shop):
    _, _, as_ = shop
    hylla = shelf(as_, "16C")
    item = new_part(as_, stock=0)
    new_part(as_, stock=1)
    counted = started(as_)
    entered(as_, counted, [found(item, hylla, 0)])

    response = as_("admin").post(f"/workshop/locations/{hylla['id']}/archive")

    assert response.status_code == 409
    assert response.json()["detail"].startswith("The location is being counted")


# -------------------------
# Cancelling, listing, tenants
# -------------------------

def test_the_creator_or_an_approver_cancels_a_count(shop):
    _, users, as_ = shop
    new_part(as_, stock=1)
    by_admin = started(as_, who="admin")

    assert act(as_, by_admin, "cancel", who="lager").status_code == 403
    cancelled = done(as_, by_admin, "cancel", who="admin")
    assert (cancelled["status"], cancelled["cancelled_by"]) == ("cancelled", str(users["admin"]))

    by_lager = started(as_)
    assert done(as_, by_lager, "cancel", who="lager")["status"] == "cancelled"
    assert enter(as_, by_lager, [on_line(by_lager["lines"][0], 1)]).status_code == 409


def test_everyone_in_a_count_is_named_in_the_user_directory(shop, client):
    tenant_id, users, as_ = shop
    warehouse = default_location(as_)
    new_part(as_, stock=1)
    with TestingSessionLocal() as db:
        extra = {
            who: create_user(db, tenant_id, role=role.value).id
            for who, role in (
                ("counter", UserRole.WAREHOUSE), ("finder", UserRole.WAREHOUSE),
                ("approver", UserRole.CUSTOMER_ADMIN), ("canceller", UserRole.CUSTOMER_ADMIN),
            )
        }

    def as_extra(who):
        role = UserRole.WAREHOUSE if who in ("counter", "finder") else UserRole.CUSTOMER_ADMIN
        act_as(client, role, tenant_id, extra[who])
        return client

    def named():
        return {row["id"] for row in as_("viewer").get("/workshop/users").json()}

    assert named().isdisjoint({str(users["lager"]), *map(str, extra.values())})

    counted = started(as_)
    entered(as_extra, counted, [on_line(counted["lines"][0], 1)], who="counter")
    unknown = as_extra("finder").post(f"/workshop/stock-counts/{counted['id']}/unknowns", json={
        "location_id": warehouse["id"], "description": "Tom kartong", "quantity": 1,
    })
    assert unknown.status_code == 201, unknown.text
    done(as_, counted, "submit", who="lager")
    done(as_extra, counted, f"unknowns/{unknown.json()['id']}/resolve", who="approver",
         body={"resolution": "dismissed"})
    done(as_extra, counted, "approve", who="approver")
    other = started(as_)
    done(as_extra, other, "cancel", who="canceller")

    assert {str(users["lager"]), *map(str, extra.values())} <= named()


def test_counts_are_listed_newest_first_with_their_progress(shop):
    _, _, as_ = shop
    new_part(as_, stock=1)
    first = started(as_)
    done(as_, first, "cancel", who="lager")
    second = started(as_)
    entered(as_, second, [on_line(second["lines"][0], 1)])

    listed = as_("viewer").get("/workshop/stock-counts").json()
    assert [(row["id"], row["status"], row["counted_count"]) for row in listed] == [
        (second["id"], "counting", 1), (first["id"], "cancelled", 0),
    ]
    only_open = as_("viewer").get("/workshop/stock-counts", params={"status": "counting"}).json()
    assert [row["id"] for row in only_open] == [second["id"]]


def test_companies_never_see_each_others_counts(shop, client):
    _, _, as_ = shop
    new_part(as_, stock=1)
    counted = started(as_)
    _, _, other = new_shop(client)

    assert other("admin").get("/workshop/stock-counts").json() == []
    assert other("admin").get(f"/workshop/stock-counts/{counted['id']}").status_code == 404
    assert enter(other, counted, [on_line(counted["lines"][0], 1)]).status_code == 404
    assert act(other, counted, "cancel").status_code == 404


def test_a_single_count_is_not_approved_by_whoever_registered_it(shop):
    _, _, as_ = shop
    warehouse = default_location(as_)
    item = new_part(as_, stock=2)
    own = reconcile(as_, item, 1, warehouse, who="admin").json()

    response = review(as_, own)

    assert response.status_code == 409
    assert response.json()["detail"] == "You registered this count. Someone else must approve it."
    assert review(as_, own, "rejected").status_code == 200


# -------------------------
# The database
# -------------------------

def _execute(sql, **params):
    with TestingSessionLocal() as db:
        db.execute(text(sql), params)
        db.commit()


def test_count_entries_are_never_changed(shop):
    _, _, as_ = shop
    new_part(as_, stock=1)
    counted = started(as_)
    entered(as_, counted, [on_line(counted["lines"][0], 1)])

    for statement in (
        "UPDATE stock_count_entries SET quantity = 5",
        "DELETE FROM stock_count_entries",
    ):
        with pytest.raises(DBAPIError, match="can only be added to"):
            _execute(statement)


def test_the_database_keeps_a_closed_count_as_it_is(shop):
    _, _, as_ = shop
    new_part(as_, stock=1)
    counted = started(as_)
    done(as_, counted, "cancel", who="lager")

    for statement in (
        "UPDATE stock_counts SET status = 'counting', cancelled_by = NULL, cancelled_at = NULL",
        "UPDATE stock_count_lines SET note = 'x'",
        "DELETE FROM stock_count_lines",
    ):
        with pytest.raises(DBAPIError, match="is closed"):
            _execute(statement)


# -------------------------
# The migration
# -------------------------

def test_the_downgrade_keeps_approved_counts_as_single_counts(shop):
    _, users, as_ = shop
    warehouse = default_location(as_)
    item = new_part(as_, stock=5)
    counted = started(as_)
    entered(as_, counted, [on_line(counted["lines"][0], 3)])
    done(as_, counted, "submit", who="lager")
    done(as_, counted, "approve")

    with test_engine.connect() as connection:
        outer = connection.begin()
        try:
            command.downgrade(alembic_config(connection), "b6f1d3a8c2e9")
            quantity = connection.execute(text(
                "SELECT quantity FROM stock_balances WHERE part_id = :part"
            ), {"part": item["id"]}).scalar()
            adjustment = connection.execute(text(
                "SELECT m.kind, m.quantity, r.expected_quantity, r.actual_quantity, r.status, "
                "r.created_by, r.reviewed_by FROM stock_movements m "
                "JOIN reconciliations r ON r.id = m.reconciliation_id WHERE m.part_id = :part"
            ), {"part": item["id"]}).one()
            tables = connection.execute(text(
                "SELECT count(*) FROM information_schema.tables WHERE table_name LIKE 'stock_count%'"
            )).scalar()
            command.upgrade(alembic_config(connection), "head")
        finally:
            outer.rollback()

    assert quantity == Decimal("3.000")
    assert adjustment == (
        "count_adjustment", Decimal("-2.000"), Decimal("5.000"), Decimal("3.000"), "approved",
        users["lager"], users["admin"],
    )
    assert tables == 0
    assert balance(as_, item, warehouse) == Decimal("3")


def test_the_downgrade_refuses_while_a_count_is_open(shop):
    _, _, as_ = shop
    new_part(as_, stock=1)
    started(as_)

    with test_engine.connect() as connection:
        with pytest.raises(RuntimeError, match="1 stock counts are counting or in review"):
            with connection.begin():
                command.downgrade(alembic_config(connection), "b6f1d3a8c2e9")

    with TestingSessionLocal() as db:
        assert db.execute(text("SELECT count(*) FROM stock_counts")).scalar() == 1
