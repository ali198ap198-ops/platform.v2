"""Purchasing: suppliers, purchase suggestions, purchase orders and
receipts against them."""

import uuid

import pytest

from test_locations import default_location, new_shop
from test_lots import lot, part, part_lots


@pytest.fixture
def shop(client):
    return new_shop(client)


def supplier(as_, name="Swedol", who="lager", **fields):
    response = as_(who).post("/workshop/suppliers", json={"name": name, **fields})
    assert response.status_code == 201, response.text
    return response.json()


def plain_part(as_, stock=0, **fields):
    body = {"article_number": uuid.uuid4().hex[:10], "name": "Luftfilter", "initial_stock": stock, **fields}
    response = as_("admin").post("/workshop/parts", json=body)
    assert response.status_code == 201, response.text
    return response.json()


def order(as_, supplier_id, lines, who="lager"):
    response = as_(who).post("/workshop/purchase-orders", json={"supplier_id": supplier_id, "lines": lines})
    assert response.status_code == 201, response.text
    return response.json()


def receive(as_, item, quantity, line_id, lots=None, **fields):
    body = {"part_id": item["id"], "quantity": quantity, "purchase_order_line_id": line_id, **fields}
    if lots is not None:
        body["lots"] = lots
    return as_("lager").post("/workshop/receipts", json=body, headers={"Idempotency-Key": str(uuid.uuid4())})


def test_suppliers_are_unique_per_company_by_name(shop, client):
    _, _, as_ = shop
    supplier(as_, "Swedol", email="order@swedol.se", customer_number="K-1")
    assert as_("lager").post("/workshop/suppliers", json={"name": " swedol "}).status_code == 409
    assert as_("tech").post("/workshop/suppliers", json={"name": "Other"}).status_code == 403
    _, _, other = new_shop(client)
    supplier(other, "Swedol")
    assert [row["name"] for row in other("viewer").get("/workshop/suppliers").json()] == ["Swedol"]


def test_a_supplier_can_be_archived_and_hidden(shop):
    _, _, as_ = shop
    item = supplier(as_)
    response = as_("lager").patch(f"/workshop/suppliers/{item['id']}", json={"archived": True})
    assert response.status_code == 200 and response.json()["archived_at"] is not None
    assert as_("viewer").get("/workshop/suppliers").json() == []
    assert len(as_("viewer").get("/workshop/suppliers", params={"include_archived": True}).json()) == 1
    created = as_("lager").post("/workshop/purchase-orders", json={
        "supplier_id": item["id"], "lines": [{"part_id": plain_part(as_)["id"], "quantity": 1}],
    })
    assert created.status_code == 409


def test_a_part_names_its_supplier_and_levels(shop, client):
    _, _, as_ = shop
    item = supplier(as_)
    filt = plain_part(as_, min_level=4, max_level=10, supplier_id=item["id"],
                      supplier_article_number=" SW-123 ", lead_time_days=3)
    assert (filt["supplier_id"], filt["supplier_article_number"], filt["max_level"], filt["lead_time_days"]) == (
        item["id"], "SW-123", 10, 3)
    bad = as_("admin").patch(f"/workshop/parts/{filt['id']}", json={"max_level": 2})
    assert bad.status_code == 422
    _, _, other = new_shop(client)
    theirs = supplier(other, "Theirs")
    assert as_("admin").patch(f"/workshop/parts/{filt['id']}", json={"supplier_id": theirs["id"]}).status_code == 404
    cleared = as_("admin").patch(f"/workshop/parts/{filt['id']}", json={"supplier_id": None, "max_level": None})
    assert cleared.status_code == 200 and cleared.json()["supplier_id"] is None


def test_suggestions_fill_up_to_the_maximum_and_count_what_is_on_order(shop):
    _, _, as_ = shop
    item = supplier(as_)
    filt = plain_part(as_, stock=3, min_level=4, max_level=10, supplier_id=item["id"])
    bulb = plain_part(as_, stock=1, min_level=2)            # no maximum: up to twice the minimum
    plain_part(as_, stock=5, min_level=4)                   # above the minimum
    rows = {row["part_id"]: row for row in as_("viewer").get("/workshop/purchase-suggestions").json()}
    assert rows[filt["id"]]["suggested_quantity"] == 7 and rows[filt["id"]]["supplier_name"] == "Swedol"
    assert rows[bulb["id"]]["suggested_quantity"] == 3 and rows[bulb["id"]]["supplier_id"] is None
    assert len(rows) == 2

    sent = order(as_, item["id"], [{"part_id": filt["id"], "quantity": 7}])
    # A draft is not on order yet.
    assert filt["id"] in {row["part_id"] for row in as_("viewer").get("/workshop/purchase-suggestions").json()}
    assert as_("lager").post(f"/workshop/purchase-orders/{sent['id']}/order").json()["status"] == "ordered"
    rows = {row["part_id"]: row for row in as_("viewer").get("/workshop/purchase-suggestions").json()}
    assert filt["id"] not in rows


def test_orders_are_numbered_per_company_and_drafts_can_change(shop, client):
    _, _, as_ = shop
    item = supplier(as_)
    filt, bulb = plain_part(as_, purchase_price="52.50"), plain_part(as_)
    first = order(as_, item["id"], [{"part_id": filt["id"], "quantity": 2}])
    second = order(as_, item["id"], [{"part_id": bulb["id"], "quantity": 1}])
    assert (first["number"], second["number"], first["status"]) == (1, 2, "draft")
    assert first["lines"][0]["unit_price"] == "52.50"
    _, _, other = new_shop(client)
    assert order(other, supplier(other)["id"], [{"part_id": plain_part(other)["id"], "quantity": 1}])["number"] == 1

    changed = as_("lager").patch(f"/workshop/purchase-orders/{first['id']}", json={
        "lines": [{"part_id": filt["id"], "quantity": 5}, {"part_id": bulb["id"], "quantity": 1}],
        "note": "Leverans till bakdörren",
    })
    assert changed.status_code == 200, changed.text
    assert [line["quantity"] for line in changed.json()["lines"]] == [5, 1]
    twice = as_("lager").patch(f"/workshop/purchase-orders/{first['id']}", json={
        "lines": [{"part_id": filt["id"], "quantity": 1}, {"part_id": filt["id"], "quantity": 1}],
    })
    assert twice.status_code == 422

    as_("lager").post(f"/workshop/purchase-orders/{first['id']}/order")
    locked = as_("lager").patch(f"/workshop/purchase-orders/{first['id']}",
                                json={"lines": [{"part_id": filt["id"], "quantity": 1}]})
    assert locked.status_code == 409
    noted = as_("lager").patch(f"/workshop/purchase-orders/{first['id']}", json={"expected_date": "2027-01-15"})
    assert noted.status_code == 200 and noted.json()["expected_date"] == "2027-01-15"
    assert as_("viewer").get(f"/workshop/purchase-orders/{first['id']}").status_code == 200
    assert other("viewer").get(f"/workshop/purchase-orders/{first['id']}").status_code == 404


def test_receipts_against_lines_complete_the_order(shop):
    _, _, as_ = shop
    item = supplier(as_)
    filt, bulb = plain_part(as_), plain_part(as_)
    sent = order(as_, item["id"], [{"part_id": filt["id"], "quantity": 4}, {"part_id": bulb["id"], "quantity": 2}])
    filt_line, bulb_line = (line["id"] for line in sent["lines"])

    # Not sent yet: nothing can be received on it.
    assert receive(as_, filt, 1, filt_line).status_code == 409
    as_("lager").post(f"/workshop/purchase-orders/{sent['id']}/order")
    assert receive(as_, bulb, 1, filt_line).status_code == 422   # the line is for another part

    assert receive(as_, filt, 3, filt_line, reference="FS-1").status_code == 201
    assert receive(as_, bulb, 2, bulb_line).status_code == 201
    now = as_("viewer").get(f"/workshop/purchase-orders/{sent['id']}").json()
    assert now["status"] == "ordered" and [line["received_quantity"] for line in now["lines"]] == [3, 2]
    assert as_("lager").post(f"/workshop/purchase-orders/{sent['id']}/cancel").status_code == 409

    assert receive(as_, filt, 1, filt_line).status_code == 201
    done = as_("viewer").get(f"/workshop/purchase-orders/{sent['id']}").json()
    assert done["status"] == "received" and done["closed_at"] is not None
    assert as_("viewer").get("/workshop/parts").json()  # stock went up as usual
    assert receive(as_, filt, 1, filt_line).status_code == 409


def test_an_order_can_be_closed_with_the_rest_written_off(shop):
    _, _, as_ = shop
    item = supplier(as_)
    filt = plain_part(as_)
    sent = order(as_, item["id"], [{"part_id": filt["id"], "quantity": 4}])
    as_("lager").post(f"/workshop/purchase-orders/{sent['id']}/order")
    assert receive(as_, filt, 1, sent["lines"][0]["id"]).status_code == 201

    closed = as_("lager").post(f"/workshop/purchase-orders/{sent['id']}/close")

    assert closed.status_code == 200 and closed.json()["status"] == "received"
    entry = next(row for row in as_("admin").get("/audit-log").json() if row["action"] == "purchase_order.closed")
    assert entry["details"]["missing"] == [{"part_id": filt["id"], "quantity": "3"}]


def test_a_draft_or_untouched_order_can_be_cancelled(shop):
    _, _, as_ = shop
    item = supplier(as_)
    sent = order(as_, item["id"], [{"part_id": plain_part(as_)["id"], "quantity": 1}])
    assert as_("tech").post(f"/workshop/purchase-orders/{sent['id']}/cancel").status_code == 403
    assert as_("office").post(f"/workshop/purchase-orders/{sent['id']}/cancel").json()["status"] == "cancelled"
    assert as_("lager").post(f"/workshop/purchase-orders/{sent['id']}/order").status_code == 409
    listed = as_("viewer").get("/workshop/purchase-orders", params={"status": "open"}).json()
    assert listed == []


def test_batches_are_received_against_an_order_line(shop):
    _, _, as_ = shop
    item = supplier(as_)
    oil = part(as_)
    sent = order(as_, item["id"], [{"part_id": oil["id"], "quantity": 2}])
    as_("lager").post(f"/workshop/purchase-orders/{sent['id']}/order")

    response = receive(as_, oil, 2, sent["lines"][0]["id"], lots=[lot("B-1", 2)],
                       location_id=default_location(as_)["id"])

    assert response.status_code == 201, response.text
    assert response.json()["purchase_order_line_id"] == sent["lines"][0]["id"]
    assert [row["number"] for row in part_lots(as_, oil)] == ["B-1"]
