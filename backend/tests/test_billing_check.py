"""Fakturaläckage-spärren: kontoret varnas före fakturering för jobb med
många timmar utan material, rader på 0 kr, låg marginal och debiterade
timmar långt under klockan. Bara för roller som fakturerar."""

import pytest

from test_billing import finished_job, ok
from test_jobs import make_part
from test_locations import new_shop


@pytest.fixture
def shop(client):
    return new_shop(client)


def check(as_, order, who="office"):
    return as_(who).get(f"/workshop/work-orders/{order['id']}/billing-check")


def codes(as_, order):
    return [w["code"] for w in ok(check(as_, order))["warnings"]]


def test_many_hours_without_material_is_flagged(shop):
    _, users, as_ = shop
    order = finished_job(as_, users, hours_seconds=4 * 3600)
    assert "hours_without_parts" in codes(as_, order)


def test_a_normal_job_has_no_warnings(shop):
    _, users, as_ = shop
    part = as_("admin").post("/workshop/parts", json={
        "article_number": "OK-1", "name": "Filter", "initial_stock": 5, "unit_price": "200.00",
        "purchase_price": "100.00"}).json()
    order = finished_job(as_, users, part=part, quantity=1)
    assert codes(as_, order) == []


def test_low_margin_and_zero_price_are_flagged(shop):
    _, users, as_ = shop
    cheap = as_("admin").post("/workshop/parts", json={
        "article_number": "LM-1", "name": "Pump", "initial_stock": 5, "unit_price": "105.00",
        "purchase_price": "100.00"}).json()
    order = finished_job(as_, users, part=cheap, quantity=1)
    found = ok(check(as_, order))["warnings"]
    assert [w["code"] for w in found] == ["low_margin"]
    assert "inköp 100,00 kr" in found[0]["text"]
    free = make_part(as_, stock=5, price="0.00", number="ZERO-1")
    order = finished_job(as_, users, part=free, quantity=1)
    assert "zero_price" in codes(as_, order)


def test_billed_hours_far_under_the_clock_are_flagged(shop):
    _, users, as_ = shop
    order = finished_job(as_, users, hours_seconds=4 * 3600, part=make_part(as_), quantity=1)
    ok(as_("office").patch(f"/workshop/work-orders/{order['id']}", json={"billed_hours": "1.00"}))
    assert "hours_below_clock" in codes(as_, order)


def test_only_roles_that_invoice_see_the_check(shop):
    _, users, as_ = shop
    order = finished_job(as_, users)
    for who in ("tech", "lager", "viewer"):
        assert check(as_, order, who).status_code == 403, who
