"""Kontroll av underlag: what was used against what the receiver has on the
invoice basis (app/workshop/addons/basis.py)."""

import uuid

from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal

import pytest

from fastapi import HTTPException
from sqlalchemy import func, select

from conftest import TestingSessionLocal

from app.security.auth import create_access_token
from app.security.permissions import UserRole
from app.workshop.addons import basis, schemas
from app.workshop.addons.models import AddonBasisDecisionDB
from app.workshop.dependencies import WorkshopActor
from app.workshop.models import StockBalanceDB, StockMovementDB

from test_billing import ok
from test_jobs import make_customer
from test_locations import new_part, new_shop, van


CONTROL = "/workshop/addons/basis-control"


def turn_on(as_, *keys):
    for key in keys:
        ok(as_("admin").put(f"/workshop/addons/switches/{key}", json={"enabled": True}))


def oil_job(as_, users, *, unit="l", complete=True, price="100.00", **order):
    """12.5 litres out of the van, 2.5 back."""
    turn_on(as_, "basis_control")
    car = van(as_, users)
    oil = new_part(as_, name="Motorolja 10W-40", unit=unit, whole_units=False, unit_price=price)
    ok(as_("admin").post("/workshop/receipts", json={"part_id": oil["id"], "quantity": 40, "location_id": car["id"]},
                         headers={"Idempotency-Key": str(uuid.uuid4())}), 201)
    job = ok(as_("admin").post("/workshop/work-orders", json={
        "description": "Service", "customer_id": make_customer(as_)["id"], "assigned_to": str(users["tech"]), **order}), 201)
    ok(as_("tech").post(f"/workshop/work-orders/{job['id']}/start"))
    ok(as_("tech").post("/workshop/withdrawals", json={"part_id": oil["id"], "work_order_id": job["id"], "quantity": 12.5}), 201)
    ok(as_("tech").post("/workshop/returns", json={"part_id": oil["id"], "work_order_id": job["id"], "quantity": 2.5}), 201)
    if complete:
        ok(as_("tech").post(f"/workshop/work-orders/{job['id']}/complete", json={"work_text": "Bytt olja."}))
    return oil, job, car


def receive(as_, job, oil, quantity="8", unit="l", **extra):
    return as_("office").post(f"{CONTROL}/{job['id']}/documents", json={
        "kind": "received", "system": "Affärssystemet", "reference": "UNDERLAG-1",
        "lines": [{"part_id": oil["id"], "quantity": quantity, "unit": unit}], **extra})


def line_of(control):
    return control["materials"][0]


def decide(as_, job, control, kind="supplement", quantity="2", who="office", **extra):
    return as_(who).post(f"{CONTROL}/{job['id']}/decisions", json={
        "part_id": line_of(control)["part_id"], "kind": kind, "quantity": quantity, "version": control["version"], **extra})


def stock_of(part):
    with TestingSessionLocal() as db:
        return (db.scalar(select(func.sum(StockBalanceDB.quantity)).where(StockBalanceDB.part_id == uuid.UUID(part["id"]))),
                db.scalar(select(func.count()).select_from(StockMovementDB).where(StockMovementDB.part_id == uuid.UUID(part["id"]))))


@pytest.fixture
def shop(client):
    return new_shop(client)


@pytest.fixture
def missing(shop):
    _, users, as_ = shop
    oil, job, _ = oil_job(as_, users)
    return as_, users, oil, job, ok(receive(as_, job, oil), 201)


def test_two_litres_are_missing_on_the_basis(missing):
    as_, _, oil, job, control = missing
    line = line_of(control)
    assert (line["taken"], line["returned"], line["used"], line["on_basis"], line["missing"]) == ("12.5", "2.5", "10", "8", "2")
    assert line["summary"] == "2 liter saknas på underlaget"
    assert line["calculation"] == "12,5 l uttaget − 2,5 l återlämnat − 8 l på underlaget = 2 l"
    assert [(row["kind"], row["quantity"]) for row in line["sources"]] == [
        ("withdrawal", "12.5"), ("return", "2.5"), ("document", "8")]
    assert all(row["id"] for row in line["sources"])
    # The same one in the list of deviations and on the order.
    listed = ok(as_("admin").get("/workshop/deviations", params={"work_order_id": job["id"]}))["items"]
    found = [each for each in listed if each["id"] == line["deviation"]["id"]]
    assert found and found[0]["status"] == line["deviation"]["status"] == "open"
    assert found[0]["description"].startswith("2 liter saknas på underlaget")


def test_an_approved_supplement_gives_ten_litres_and_leaves_the_stock(missing):
    as_, _, oil, job, control = missing
    before = stock_of(oil)
    basis_before = ok(as_("office").get(f"/workshop/work-orders/{job['id']}"))["basis"]
    done = ok(decide(as_, job, control), 201)
    line = line_of(done)
    assert (line["on_basis"], line["supplemented"], line["covered"], line["missing"]) == ("8", "2", "10", "0")
    assert done["decisions"][0]["amount"] == "200.00" and done["decisions"][0]["unit_price"] == "100.00"
    assert {row["kind"] for row in done["decisions"][0]["sources"]} == {"withdrawal", "return", "document"}
    assert stock_of(oil) == before
    assert ok(as_("office").get(f"/workshop/work-orders/{job['id']}"))["basis"] == basis_before
    # Read again, as somebody else, and in the list of deviations.
    again = ok(as_("admin").get(f"{CONTROL}/{job['id']}"))
    assert line_of(again)["missing"] == "0" and line_of(again)["deviation"]["status"] == "resolved"
    detail = ok(as_("admin").get(f"/workshop/deviations/{line['deviation']['id']}"))
    assert detail["status"] == "resolved" and detail["decided_name"]


def test_a_second_tap_and_a_second_administrator_change_nothing(missing, client):
    as_, users, oil, job, control = missing
    # The key is the signed-in user's, read from the token.
    client.headers["Authorization"] = f"Bearer {create_access_token(str(users['office']))}"
    key = {"Idempotency-Key": str(uuid.uuid4())}
    body = {"part_id": oil["id"], "kind": "supplement", "quantity": "2", "version": control["version"]}
    path = f"{CONTROL}/{job['id']}/decisions"
    first = ok(as_("office").post(path, json=body, headers=key), 201)
    assert ok(as_("office").post(path, json=body, headers=key), 201) == first
    client.headers.pop("Authorization")
    late = as_("admin").post(path, json=body)
    assert late.status_code == 409 and late.json()["detail"] == basis.CHANGED
    assert len(ok(as_("admin").get(f"{CONTROL}/{job['id']}"))["decisions"]) == 1


def test_two_administrators_at_the_same_moment(missing, shop):
    tenant_id, users, _ = shop
    _, _, oil, job, control = missing
    data = schemas.BasisDecision(part_id=oil["id"], kind="supplement", quantity="2", version=control["version"])

    def approve(who):
        with TestingSessionLocal() as db:
            try:
                basis.decide(db, WorkshopActor(tenant_id, users[who], UserRole.CUSTOMER_ADMIN.value if who == "admin"
                                               else UserRole.OFFICE.value), uuid.UUID(job["id"]), data)
                return 201
            except HTTPException as error:
                return error.status_code

    with ThreadPoolExecutor(2) as pool:
        assert sorted(pool.map(approve, ("admin", "office"))) == [201, 409]
    with TestingSessionLocal() as db:
        assert db.scalar(select(func.count()).select_from(AddonBasisDecisionDB)) == 1


def test_dismissed_with_a_reason_and_opened_again(missing):
    as_, _, _, job, control = missing
    assert decide(as_, job, control, "rejected").status_code == 422
    done = ok(decide(as_, job, control, "rejected", reason="Spill vid påfyllning"), 201)
    assert (line_of(done)["missing"], line_of(done)["deviation"]["status"]) == ("0", "dismissed")
    assert done["decisions"][0]["reason"] == "Spill vid påfyllning" and done["decisions"][0]["amount"] is None
    path = f"{CONTROL}/{job['id']}/decisions/{done['decisions'][0]['id']}/reverse"
    opened = ok(as_("admin").post(path, json={"reason": "Kunden godkände"}))
    assert (line_of(opened)["missing"], line_of(opened)["deviation"]["status"]) == ("2", "open")
    assert opened["decisions"][0]["reversed_reason"] == "Kunden godkände"
    assert as_("admin").post(path, json={"reason": "igen"}).status_code == 409


def test_an_undone_supplement_is_missing_again_and_included_closes_it(missing):
    as_, _, _, job, control = missing
    done = ok(decide(as_, job, control), 201)
    undone = ok(as_("office").post(f"{CONTROL}/{job['id']}/decisions/{done['decisions'][0]['id']}/reverse",
                                   json={"reason": "Fel rad"}))
    assert line_of(undone)["missing"] == "2"
    included = ok(decide(as_, job, undone, "included", reason="Ingår i raden Service"), 201)
    assert line_of(included)["covered"] == "10" and line_of(included)["deviation"]["status"] == "resolved"
    assert included["supplement_total"] == "0.00"


def test_no_more_than_what_is_missing(missing):
    as_, _, _, job, control = missing
    assert decide(as_, job, control, quantity="2.001").status_code == 409
    assert ok(decide(as_, job, control, quantity="0.5"), 201)["materials"][0]["missing"] == "1.5"


def test_a_changed_return_changes_what_is_missing(shop):
    _, users, as_ = shop
    oil, job, _ = oil_job(as_, users)
    control = ok(receive(as_, job, oil), 201)
    ok(as_("office").post(f"/workshop/work-orders/{job['id']}/reopen", json={"reason": "Mer olja kom tillbaka"}))
    ok(as_("tech").post("/workshop/returns", json={"part_id": oil["id"], "work_order_id": job["id"], "quantity": 0.5}), 201)
    assert decide(as_, job, control).status_code == 409
    fresh = ok(as_("office").get(f"{CONTROL}/{job['id']}"))
    assert line_of(fresh)["missing"] == "1.5"
    # Material still goes onto an open job the usual way.
    assert decide(as_, job, fresh, quantity="1.5").json()["detail"] == basis.ORDER_OPEN


def test_a_locked_invoice_gets_a_correction_of_its_own(shop):
    _, users, as_ = shop
    oil, job, _ = oil_job(as_, users)
    ok(as_("office").post(f"/workshop/work-orders/{job['id']}/approve", json={"confirmed": True}))
    ok(as_("office").post(f"/workshop/work-orders/{job['id']}/invoiced"))
    frozen = ok(as_("office").get(f"/workshop/work-orders/{job['id']}"))["basis"]
    ok(as_("admin").patch(f"/workshop/parts/{oil['id']}", json={"unit_price": "500.00"}))
    done = ok(decide(as_, job, ok(receive(as_, job, oil), 201)), 201)
    assert done["locked"] is True and done["decisions"][0]["separate"] is True
    # At the price the customer was invoiced, not today's.
    assert done["decisions"][0]["amount"] == "200.00"
    assert ok(as_("office").get(f"/workshop/work-orders/{job['id']}"))["basis"] == frozen


def test_units_are_converted_only_when_it_is_certain(shop):
    _, users, as_ = shop
    oil, job, _ = oil_job(as_, users)
    control = ok(receive(as_, job, oil, "80", "dl"), 201)
    assert line_of(control)["missing"] == "2" and line_of(control)["sources"][-1]["converted"] == "8"
    ok(as_("office").post(f"{CONTROL}/{job['id']}/documents/{control['documents'][0]['id']}/withdraw", json={"reason": "Fel enhet"}))
    barrels = ok(receive(as_, job, oil, "1", "fat", reference="UNDERLAG-2"), 201)
    line = line_of(barrels)
    assert line["missing"] is None and "fat" in line["summary"] and "omräkning" in line["summary"].lower()
    assert decide(as_, job, barrels).status_code == 409


def test_the_same_reference_is_one_document(missing):
    as_, _, oil, job, _ = missing
    again = receive(as_, job, oil)
    assert again.status_code == 409 and again.json()["detail"] == basis.KNOWN_REFERENCE


def test_without_a_document_the_basis_is_havras_own(shop):
    _, users, as_ = shop
    _, job, _ = oil_job(as_, users)
    control = ok(as_("office").get(f"{CONTROL}/{job['id']}"))
    assert control["compared_with"] == "havra" and line_of(control)["missing"] == "0" and line_of(control)["deviation"] is None


def test_the_technician_is_asked_and_answers(missing):
    as_, users, oil, job, _ = missing
    asked = ok(as_("office").post(f"{CONTROL}/{job['id']}/questions", json={"part_id": oil["id"], "question": "Gick alla 10 liter åt?"}), 201)
    question = asked["questions"][0]
    assert as_("tech2").get("/workshop/addons/questions").json() == []
    mine = ok(as_("tech").get("/workshop/addons/questions"))
    assert [each["id"] for each in mine] == [question["id"]]
    path = f"/workshop/addons/questions/{question['id']}/answer"
    assert as_("tech2").post(path, json={"answer": "used", "quantity": "10"}).status_code == 403
    assert as_("tech").post(path, json={"answer": "used"}).status_code == 422
    ok(as_("tech").post(path, json={"answer": "used", "quantity": "10", "comment": "Ja"}))
    assert as_("tech").post(path, json={"answer": "not_used"}).status_code == 409
    seen = ok(as_("office").get(f"{CONTROL}/{job['id']}"))
    # An answer books nothing by itself.
    assert seen["questions"][0]["quantity"] == "10" and line_of(seen)["missing"] == "2"


def test_only_those_who_invoice_and_only_when_it_is_on(missing):
    as_, _, _, job, control = missing
    for who in ("tech", "lager", "viewer"):
        assert as_(who).get(f"{CONTROL}/{job['id']}").status_code == 403
        assert decide(as_, job, control, who=who).status_code == 403
    assert as_("office").put("/workshop/addons/switches/basis_control", json={"enabled": False}).status_code == 403
    ok(as_("admin").put("/workshop/addons/switches/basis_control", json={"enabled": False}))
    assert as_("office").get(f"{CONTROL}/{job['id']}").status_code == 409


def test_another_company_finds_nothing(client, missing):
    _, _, oil, job, control = missing
    _, _, other = new_shop(client)
    turn_on(other, "basis_control")
    assert other("admin").get(f"{CONTROL}/{job['id']}").status_code == 404
    assert receive(other, job, oil).status_code == 404
    assert decide(other, job, control).status_code == 404


def test_a_part_without_a_price_is_not_supplemented(shop):
    _, users, as_ = shop
    oil, job, _ = oil_job(as_, users, price="0")
    answer = decide(as_, job, ok(receive(as_, job, oil), 201))
    assert answer.status_code == 409 and answer.json()["detail"] == basis.NO_PRICE
    assert Decimal(line_of(ok(as_("office").get(f"{CONTROL}/{job['id']}")))["missing"]) == 2
