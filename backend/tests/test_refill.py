"""Service van levels and refill, planned parts of a job, and the pick
list."""

import uuid

import pytest

from test_locations import default_location, new_part, new_shop, shelf, van


@pytest.fixture
def shop(client):
    return new_shop(client)


def set_level(as_, location, part, min_level, max_level, who="lager"):
    return as_(who).put(f"/workshop/locations/{location['id']}/levels/{part['id']}",
                        json={"min_level": min_level, "max_level": max_level})


def transfer(as_, part, source, target, quantity, who="lager"):
    response = as_(who).post("/workshop/transfers", json={
        "part_id": part["id"], "from_location_id": source["id"], "to_location_id": target["id"], "quantity": quantity,
    }, headers={"Idempotency-Key": str(uuid.uuid4())})
    assert response.status_code in (200, 201), response.text
    return response.json()


def test_a_van_below_its_minimum_is_refilled_up_to_its_maximum(shop):
    _, users, as_ = shop
    a1 = shelf(as_, "A1")
    car = van(as_, users)
    filter_ = new_part(as_, stock=20, default_location=a1, name="Oljefilter")
    bulbs = new_part(as_, stock=20, default_location=a1, name="Glödlampa")

    assert set_level(as_, car, filter_, 2, 6).status_code == 200
    rows = set_level(as_, car, bulbs, 1, 4).json()
    # Nothing in the van: both are refilled to the maximum from A1.
    assert {row["name"]: (row["stock"], row["refill"], row["source_location_id"], row["source_stock"]) for row in rows} == {
        "Oljefilter": (0, 6, a1["id"], 20), "Glödlampa": (0, 4, a1["id"], 20),
    }

    transfer(as_, filter_, a1, car, 6)
    transfer(as_, bulbs, a1, car, 1)
    rows = {row["name"]: row for row in as_("tech").get(f"/workshop/locations/{car['id']}/levels").json()}
    # At the minimum is enough; below it fills up.
    assert (rows["Oljefilter"]["stock"], rows["Oljefilter"]["refill"]) == (6, 0)
    assert (rows["Glödlampa"]["stock"], rows["Glödlampa"]["refill"]) == (1, 0)
    order = as_("office").post("/workshop/work-orders", json={"assigned_to": str(users["tech"])}).json()
    as_("tech").post("/workshop/withdrawals", json={
        "part_id": bulbs["id"], "work_order_id": order["id"], "quantity": 1, "location_id": car["id"],
    })
    rows = {row["name"]: row for row in as_("tech").get(f"/workshop/locations/{car['id']}/levels").json()}
    assert rows["Glödlampa"]["refill"] == 4
    # Refills first in the list.
    assert [row["name"] for row in as_("tech").get(f"/workshop/locations/{car['id']}/levels").json()][0] == "Glödlampa"


def test_levels_are_checked_and_can_be_removed(shop):
    _, users, as_ = shop
    car = van(as_, users)
    part = new_part(as_, stock=5)
    assert set_level(as_, car, part, 5, 2).status_code == 422
    assert set_level(as_, car, part, 0, 0).status_code == 422
    assert set_level(as_, car, part, 1.5, 3).status_code == 422
    assert set_level(as_, car, part, 1, 3, who="tech").status_code == 403
    assert set_level(as_, car, part, 1, 3, who="office").status_code == 403
    assert set_level(as_, car, part, 1, 3).status_code == 200
    assert set_level(as_, car, part, None, None).json() == []


def test_levels_are_the_companys_own(shop, client):
    _, users, as_ = shop
    car = van(as_, users)
    part = new_part(as_, stock=5)
    set_level(as_, car, part, 1, 3)
    _, _, other = new_shop(client)
    assert other("viewer").get(f"/workshop/locations/{car['id']}/levels").status_code == 404
    assert set_level(other, car, part, 1, 3).status_code == 404


def test_the_pick_list_shows_what_planned_jobs_still_need(shop):
    _, users, as_ = shop
    a1 = shelf(as_, "A1")
    car = van(as_, users)
    disc = new_part(as_, stock=10, default_location=a1, name="Bromsskiva")
    pads = new_part(as_, stock=10, default_location=a1, name="Bromsbelägg")
    order = as_("office").post("/workshop/work-orders", json={
        "assigned_to": str(users["tech"]), "planned_date": "2026-12-14", "description": "Bromsar",
    }).json()
    other_day = as_("office").post("/workshop/work-orders", json={"planned_date": "2026-12-15"}).json()

    response = as_("office").put(f"/workshop/work-orders/{order['id']}/planned-parts", json={"lines": [
        {"part_id": disc["id"], "quantity": 2}, {"part_id": pads["id"], "quantity": 1},
    ]})
    assert response.status_code == 200, response.text
    as_("office").put(f"/workshop/work-orders/{other_day['id']}/planned-parts",
                      json={"lines": [{"part_id": disc["id"], "quantity": 1}]})
    transfer(as_, disc, a1, car, 1)
    as_("tech").post("/workshop/withdrawals", json={
        "part_id": disc["id"], "work_order_id": order["id"], "quantity": 1, "location_id": car["id"],
    })

    jobs = as_("lager").get("/workshop/pick-list", params={"date": "2026-12-14"}).json()

    assert [job["work_order_id"] for job in jobs] == [order["id"]]
    job = jobs[0]
    assert (job["van_location_id"], job["description"]) == (car["id"], "Bromsar")
    lines = {line["name"]: line for line in job["lines"]}
    assert (lines["Bromsskiva"]["planned"], lines["Bromsskiva"]["on_job"], lines["Bromsskiva"]["to_pick"]) == (2, 1, 1)
    assert (lines["Bromsbelägg"]["to_pick"], lines["Bromsbelägg"]["van_stock"], lines["Bromsbelägg"]["source_stock"]) == (1, 0, 10)
    assert lines["Bromsbelägg"]["source_location_id"] == a1["id"]
    assert as_("lager").get("/workshop/pick-list", params={"date": "2026-12-16"}).json() == []
    # Once it is in the van, nothing is left to pick.
    transfer(as_, pads, a1, car, 1)
    job = as_("lager").get("/workshop/pick-list", params={"date": "2026-12-14"}).json()[0]
    assert {line["name"]: line["to_pick"] for line in job["lines"]} == {"Bromsskiva": 1, "Bromsbelägg": 0}


def test_planned_parts_are_replaced_and_checked(shop, client):
    _, users, as_ = shop
    part = new_part(as_, stock=3)
    order = as_("office").post("/workshop/work-orders", json={}).json()
    path = f"/workshop/work-orders/{order['id']}/planned-parts"
    assert as_("office").put(path, json={"lines": [{"part_id": part["id"], "quantity": 1.5}]}).status_code == 422
    assert as_("office").put(path, json={"lines": [
        {"part_id": part["id"], "quantity": 1}, {"part_id": part["id"], "quantity": 2},
    ]}).status_code == 422
    assert as_("tech").put(path, json={"lines": []}).status_code == 403
    assert len(as_("office").put(path, json={"lines": [{"part_id": part["id"], "quantity": 2}]}).json()) == 1
    assert as_("office").put(path, json={"lines": []}).json() == []
    assert default_location(as_)
    _, _, other = new_shop(client)
    assert other("viewer").get(path).status_code == 404
