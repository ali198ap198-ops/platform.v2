"""10-sekundersuttaget: material till en arbetsorder, till garanti/reklamation
eller till verkstadens eget bruk. De två senare bokas på en stående order
per företag som aldrig klarmarkeras och därför aldrig hamnar i
faktureringskön."""

from decimal import Decimal

from test_assistant import rules_mode, shops  # noqa: F401 - pytest fixtures


def _take(client, part_id, **body):
    return client.post("/workshop/withdrawals", json={"part_id": part_id, "quantity": "2", **body})


def test_internal_and_warranty_go_to_one_standing_order_each(shops):
    as_, seed = shops["a"]
    tech = as_("tech")
    first = _take(tech, seed["part"]["id"], purpose="internal")
    again = _take(tech, seed["part"]["id"], purpose="internal")
    warranty = _take(tech, seed["part"]["id"], purpose="warranty")
    assert first.status_code == again.status_code == warranty.status_code == 201, first.text
    assert first.json()["work_order_id"] == again.json()["work_order_id"]
    assert warranty.json()["work_order_id"] != first.json()["work_order_id"]
    assert Decimal(first.json()["quantity"]) == Decimal("2")
    orders = {o["order_number"]: o for o in as_("office").get("/workshop/work-orders").json()}
    assert orders["INTERN"]["description"].startswith("Intern verkstad")
    assert orders["GARANTI"]["description"].startswith("Garanti")


def test_a_work_order_withdrawal_still_needs_its_order(shops):
    as_, seed = shops["a"]
    response = _take(as_("tech"), seed["part"]["id"])
    assert response.status_code == 422


def test_standing_orders_are_never_completed_or_billed(shops):
    as_, seed = shops["a"]
    order_id = _take(as_("admin"), seed["part"]["id"], purpose="internal").json()["work_order_id"]
    done = as_("admin").post(f"/workshop/work-orders/{order_id}/complete", json={})
    assert done.status_code == 409
    # The billing queue only holds completed orders.
    orders = {o["order_number"]: o for o in as_("office").get("/workshop/work-orders").json()}
    assert orders["INTERN"]["status"] not in ("completed", "invoiced")


def test_standing_orders_belong_to_each_company(shops):
    as_a, seed_a = shops["a"]
    as_b, seed_b = shops["b"]
    a = _take(as_a("tech"), seed_a["part"]["id"], purpose="internal").json()["work_order_id"]
    b = _take(as_b("tech"), seed_b["part"]["id"], purpose="internal").json()["work_order_id"]
    assert a != b
    # Company B cannot book on company A's part.
    assert _take(as_b("tech"), seed_a["part"]["id"], purpose="internal").status_code == 404
