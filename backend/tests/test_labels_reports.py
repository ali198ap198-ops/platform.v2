"""Labels (PDF) and the warehouse reports: stock movements for a period
and parts nobody has taken for a long time."""

from datetime import timedelta

import pymupdf
import pytest

from conftest import TestingSessionLocal

from app.security.permissions import UserRole
from app.workshop import tables
from app.workshop.common import now

from test_billing import ok
from test_documents import read_csv, read_xlsx
from test_locations import default_location, new_part, new_shop, shelf
from test_workshop import act_as, create_tenant, create_user


@pytest.fixture
def shop(client):
    return new_shop(client)


def pdf_text(response) -> str:
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/pdf"
    with pymupdf.open(stream=response.content, filetype="pdf") as pdf:
        return "\n".join(page.get_text() for page in pdf)


def pdf_pages(response) -> int:
    with pymupdf.open(stream=response.content, filetype="pdf") as pdf:
        return pdf.page_count


def test_part_labels_carry_the_number_name_and_a_barcode(shop):
    _, _, as_ = shop
    filter_ = new_part(as_, stock=1, name="Oljefilter")
    ok(as_("lager").post(f"/workshop/parts/{filter_['id']}/barcodes",
                         json={"code": "7350012406103", "symbology": "ean13"}), 201)
    bulb = new_part(as_, stock=1, name="Glödlampa H7")

    response = as_("viewer").get("/workshop/reports/labels/parts.pdf",
                                 params={"part_id": [filter_["id"], bulb["id"]], "copies": 2})

    text = pdf_text(response)
    assert text.count("Oljefilter") == 2 and text.count("Glödlampa H7") == 2
    # The part's own barcode, else the article number.
    assert "7350012406103" in text
    assert text.count(bulb["article_number"]) >= 2
    assert "attachment" in response.headers["content-disposition"]


def test_a_full_sheet_holds_24_labels(shop):
    _, _, as_ = shop
    part = new_part(as_, stock=1)
    response = as_("viewer").get("/workshop/reports/labels/parts.pdf", params={"part_id": part["id"], "copies": 25})
    assert pdf_pages(response) == 2


def test_shelf_labels_print_the_code_that_counting_scans(shop):
    _, _, as_ = shop
    a1 = shelf(as_, "A1")
    text = pdf_text(as_("viewer").get("/workshop/reports/labels/locations.pdf", params={"location_id": a1["id"]}))
    assert "A1" in text


def test_labels_are_only_for_the_companys_own_parts(shop, client):
    _, _, as_ = shop
    part = new_part(as_, stock=1)
    with TestingSessionLocal() as db:
        other = create_tenant(db, name="Annan").id
        stranger = create_user(db, other, role=UserRole.VIEWER.value).id
    act_as(client, UserRole.VIEWER, other, stranger)
    assert client.get("/workshop/reports/labels/parts.pdf", params={"part_id": part["id"]}).status_code == 404
    assert client.get("/workshop/reports/labels/parts.pdf").status_code == 422


def test_the_movements_report_lists_the_ledger_for_the_period(shop):
    _, _, as_ = shop
    a1 = shelf(as_, "A1")
    part = new_part(as_, stock=0, default_location=a1, name="Bromsskiva", purchase_price="870.00")
    ok(as_("lager").post("/workshop/receipts", json={
        "part_id": part["id"], "quantity": 4, "location_id": a1["id"], "reference": "FS-1001",
    }, headers={"Idempotency-Key": "3c1b3ef4-2b1e-4b7e-9c55-6d1c0b2a7e01"}), 201)
    today = tables.local(now()).date()

    rows = read_csv(as_("viewer").get("/workshop/reports/movements.csv",
                                      params={"from": (today - timedelta(days=1)).isoformat(), "to": today.isoformat()}))

    receipt = [row for row in rows if row["Händelse"] == "Inleverans" and row["Benämning"] == "Bromsskiva"]
    assert len(receipt) == 1
    assert (receipt[0]["Antal"], receipt[0]["Saldo efter på platsen"], receipt[0]["Plats"]) == ("4", "4", "A1")
    assert (receipt[0]["Referens"], receipt[0]["Värde (inköp)"]) == ("FS-1001", "3480,00")

    workbook = read_xlsx(as_("viewer").get("/workshop/reports/movements.xlsx",
                                           params={"from": today.isoformat(), "to": today.isoformat()}))
    assert workbook.sheetnames == ["Info", "Lagerhändelser"]
    # Nothing tomorrow; a period is at most a year and not backwards.
    tomorrow = (today + timedelta(days=1)).isoformat()
    assert read_csv(as_("viewer").get("/workshop/reports/movements.csv", params={"from": tomorrow, "to": tomorrow})) == []
    assert as_("viewer").get("/workshop/reports/movements.csv",
                             params={"from": "2025-01-01", "to": "2026-06-01"}).status_code == 422
    assert as_("viewer").get("/workshop/reports/movements.csv",
                             params={"from": tomorrow, "to": today.isoformat()}).status_code == 422


def test_slow_movers_are_parts_in_stock_nobody_took(shop):
    _, users, as_ = shop
    location = default_location(as_)
    idle = new_part(as_, stock=5, default_location=location, name="Kamremssats", purchase_price="1480.00")
    used = new_part(as_, stock=5, default_location=location, name="Oljefilter", purchase_price="120.00")
    empty = new_part(as_, stock=0, default_location=location, name="Tom")
    order = ok(as_("office").post("/workshop/work-orders", json={"assigned_to": str(users["tech"])}), 201)
    ok(as_("tech").post("/workshop/withdrawals", json={
        "part_id": used["id"], "work_order_id": order["id"], "quantity": 1, "location_id": location["id"],
    }), 201)

    rows = read_csv(as_("viewer").get("/workshop/reports/slow-movers.csv", params={"months": 12}))

    names = [row["Benämning"] for row in rows]
    assert "Kamremssats" in names
    assert "Oljefilter" not in names and "Tom" not in names
    row = rows[names.index("Kamremssats")]
    assert (row["Saldo"], row["Senaste uttag"], row["Lagervärde inköp"]) == ("5", "", "7400,00")
    assert idle["id"] and empty["id"]
