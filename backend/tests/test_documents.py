"""PDFs (the service report and the invoice basis) and the CSV and Excel
reports (stock value, stock count)."""

import csv
import io

from decimal import Decimal

import pymupdf
import pytest
from PIL import Image
from openpyxl import load_workbook
from pydantic import ValidationError

from conftest import TestingSessionLocal

from app.core.config import Settings, settings
from app.security.permissions import UserRole
from app.workshop import documents, tables

from test_billing import audit, finished_job, ok, set_prices
from test_jobs import make_machine, make_part
from test_locations import default_location, new_shop, new_part, shelf, van
from test_part_register import image_bytes
from test_stock_counts import count_all, detail as count_detail, done as count_done, started
from test_workshop import act_as, create_tenant, create_user


@pytest.fixture
def shop(client):
    return new_shop(client)


@pytest.fixture
def storage(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "STORAGE_DIR", tmp_path)
    return tmp_path


@pytest.fixture
def builtin_font(tmp_path, monkeypatch):
    """PDFs without the TrueType fonts, as on a machine that lacks them."""
    monkeypatch.setattr(settings, "PDF_FONT_DIR", tmp_path / "no-fonts")
    documents.fonts.cache_clear()
    yield
    documents.fonts.cache_clear()


def pdf_text(response) -> str:
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/pdf"
    with pymupdf.open(stream=response.content, filetype="pdf") as pdf:
        return "\n".join(page.get_text() for page in pdf)


def pdf_images(response) -> int:
    with pymupdf.open(stream=response.content, filetype="pdf") as pdf:
        return sum(len(page.get_images()) for page in pdf)


def plain(text: str) -> str:
    """PDF text with no-break spaces and line breaks as plain spaces."""
    return " ".join(text.replace(" ", " ").split())


def job_with_everything(as_, users, storage):
    """A completed job on a machine: a part, travel, a call-out and a
    photo of the finished work."""
    customer, machine = make_machine(as_)
    disc = make_part(as_, stock=5, price="1450.00", number="10-4410")
    order = finished_job(as_, users, part=disc, quantity=2, machine_id=machine["id"])
    path = f"/workshop/work-orders/{order['id']}"
    ok(as_("office").post(f"{path}/charges", json={"kind": "travel_time", "quantity": 1.5, "note": "Enköping t/r"}), 201)
    ok(as_("office").post(f"{path}/charges", json={"kind": "callout", "quantity": 1}), 201)
    ok(as_("office").post(
        f"{path}/photos", files={"file": ("klart.jpg", image_bytes("JPEG", size=(1600, 1200)), "image/jpeg")},
        data={"kind": "finished", "caption": "Nya skivor monterade"},
    ), 201)
    return customer, machine, disc, order


# -------------------------
# Service report
# -------------------------

def test_the_service_report_tells_the_customer_what_was_done_without_prices(shop, storage):
    _, users, as_ = shop
    customer, machine, disc, order = job_with_everything(as_, users, storage)

    response = as_("viewer").get(f"/workshop/work-orders/{order['id']}/service-report.pdf")
    text = plain(pdf_text(response))

    assert response.headers["cache-control"] == "no-store"
    assert f'filename="servicerapport-{order["order_number"]}.pdf"' in response.headers["content-disposition"]
    for expected in (
        "Servicerapport", f"Arbetsorder {order['order_number']}", customer["name"], customer["phone"],
        machine["machine_number"], "Volvo L60H", "Bytt skivor.", "Bromsskiva", "10-4410", "2 st",
        "Restid", "Enköping t/r", "1,5 h", "Framkörning", "Färdigt arbete: Nya skivor monterade",
        "debiterad tid 1 h", "Kundens underskrift", "Sida 1 av",
    ):
        assert expected in text, expected
    # The technician who worked is named; no price is on it.
    with TestingSessionLocal() as db:
        from app.security.models import UserDB
        email = db.get(UserDB, users["tech"]).email
    assert email in text
    assert " kr" not in text
    assert pdf_images(response) == 1


def test_the_service_report_of_an_open_job_says_it_is_not_done(shop):
    _, _, as_ = shop
    order = ok(as_("office").post("/workshop/work-orders", json={"description": "Läcker olja"}), 201)

    text = plain(pdf_text(as_("tech").get(f"/workshop/work-orders/{order['id']}/service-report.pdf")))

    assert "Arbetet är inte klart" in text
    assert "Läcker olja" in text
    assert "Ingen kund angiven" in text and "Ingen maskin angiven" in text
    assert "Inget material." in text


def test_a_photo_whose_file_is_gone_is_named_instead(shop, storage):
    _, users, as_ = shop
    _, _, _, order = job_with_everything(as_, users, storage)
    for photo in (storage / "work-order-photos").rglob("*.webp"):
        photo.unlink()

    response = as_("admin").get(f"/workshop/work-orders/{order['id']}/service-report.pdf")

    assert "bilden saknas på servern" in plain(pdf_text(response))
    assert pdf_images(response) == 0


# -------------------------
# Invoice basis
# -------------------------

def test_the_invoice_basis_has_every_row_and_the_vat_specification(shop, storage):
    _, users, as_ = shop
    ok(set_prices(as_("office"), callout_fee="450"))
    customer, _, _, order = job_with_everything(as_, users, storage)
    ok(as_("office").patch(f"/workshop/customers/{customer['id']}", json={
        "org_number": "556677-8899", "parts_discount_percent": "10", "terms": "30 dagar netto",
        "customer_number": "K100",
    }))
    detail = ok(as_("admin").get(f"/workshop/work-orders/{order['id']}"))
    basis, facts = detail["basis"], detail["invoice_facts"]

    response = as_("viewer").get(f"/workshop/work-orders/{order['id']}/invoice-basis.pdf")
    text = plain(pdf_text(response))

    assert "Preliminärt" in text
    for expected in (
        "Fakturaunderlag", customer["name"], "Org.nr 556677-8899", "Kundnr K100",
        "VILLKOR", "30 dagar netto", "UTFÖRT", facts["work_from"], "TEKNIKER",
        "Arbete", "Restid, Enköping t/r", "Framkörning", "Bromsskiva fram (10-4410)", "10 %",
        "Momsspecifikation", "25 %", "Att betala",
        documents.money(Decimal(basis["net_amount"])).replace(" ", " "),
        documents.money(Decimal(basis["vat_amount"])).replace(" ", " "),
        documents.money(Decimal(basis["total_amount"])).replace(" ", " "),
    ):
        assert expected in text, expected
    # Travel and material each under their own category, in that order.
    assert text.index("Resor") < text.index("Restid, Enköping t/r") < text.index("Material")
    assert text.index("Material") < text.index("Bromsskiva fram (10-4410)")


def test_an_invoiced_basis_shows_the_customer_as_invoiced(shop, storage):
    _, users, as_ = shop
    ok(set_prices(as_("office"), callout_fee="450"))
    customer, _, _, order = job_with_everything(as_, users, storage)
    ok(as_("office").patch(f"/workshop/customers/{customer['id']}", json={"terms": "30 dagar netto"}))
    ok(as_("office").post(f"/workshop/work-orders/{order['id']}/invoiced"))
    total = audit(as_, "work_order.invoiced")[0]["details"]["total_amount"]

    # Later changes of the customer and the prices do not reach it.
    ok(as_("office").patch(f"/workshop/customers/{customer['id']}", json={"name": "Nytt Namn AB", "terms": "Kontant"}))
    ok(set_prices(as_("office"), hourly_rate="2000", callout_fee="999"))
    text = plain(pdf_text(as_("admin").get(f"/workshop/work-orders/{order['id']}/invoice-basis.pdf")))

    assert "Preliminärt" not in text
    assert "fakturerad" in text
    assert customer["name"] in text and "Nytt Namn AB" not in text
    assert "30 dagar netto" in text and "Kontant" not in text
    assert documents.money(Decimal(total)).replace(" ", " ") in text


def test_an_unpriced_row_is_marked_on_the_preliminary_basis(shop, storage):
    _, users, as_ = shop
    _, _, _, order = job_with_everything(as_, users, storage)

    text = plain(pdf_text(as_("admin").get(f"/workshop/work-orders/{order['id']}/invoice-basis.pdf")))

    assert "pris saknas" in text
    assert "1 rad(er) saknar pris och ingår inte i summan." in text


def test_other_companies_get_no_pdf(shop, storage, client):
    _, users, as_ = shop
    _, _, _, order = job_with_everything(as_, users, storage)
    with TestingSessionLocal() as db:
        other = create_tenant(db, name="Annan").id
        stranger = create_user(db, other, role=UserRole.CUSTOMER_ADMIN.value).id
    act_as(client, UserRole.CUSTOMER_ADMIN, other, stranger)

    for document in ("service-report.pdf", "invoice-basis.pdf"):
        assert client.get(f"/workshop/work-orders/{order['id']}/{document}").status_code == 404


def test_without_the_truetype_fonts_unknown_characters_become_question_marks(shop, builtin_font):
    _, _, as_ = shop
    customer = ok(as_("admin").post("/workshop/customers", json={"name": "Łódź Åkeri"}), 201)
    machine = ok(as_("admin").post("/workshop/machines", json={
        "machine_number": "MK-7", "model": "Scania", "customer_id": customer["id"],
    }), 201)
    order = ok(as_("office").post("/workshop/work-orders", json={"machine_id": machine["id"]}), 201)

    text = plain(pdf_text(as_("admin").get(f"/workshop/work-orders/{order['id']}/service-report.pdf")))

    assert documents.fonts()[2] is False
    assert "?ód? Åkeri" in text


def test_with_the_truetype_fonts_every_character_is_kept(shop):
    if not all((settings.PDF_FONT_DIR / name).is_file() for name in ("DejaVuSans.ttf", "DejaVuSans-Bold.ttf")):
        pytest.skip("DejaVu fonts are not installed on this machine")
    documents.fonts.cache_clear()
    _, _, as_ = shop
    customer = ok(as_("admin").post("/workshop/customers", json={"name": "Łódź Åkeri"}), 201)
    machine = ok(as_("admin").post("/workshop/machines", json={
        "machine_number": "MK-8", "model": "Scania", "customer_id": customer["id"],
    }), 201)
    order = ok(as_("office").post("/workshop/work-orders", json={"machine_id": machine["id"]}), 201)

    text = plain(pdf_text(as_("admin").get(f"/workshop/work-orders/{order['id']}/service-report.pdf")))

    assert "Łódź Åkeri" in text


def test_production_needs_the_pdf_fonts(monkeypatch, tmp_path):
    for name, value in {
        "ENVIRONMENT": "production", "JWT_SECRET_KEY": "x" * 48,
        "DATABASE_URL": "postgresql+psycopg://faltkoll:pw@db/faltkoll", "COOKIE_SECURE": "true",
        "CORS_ORIGINS": "https://app.havra.se", "API_DOCS": "false", "PDF_FONT_DIR": str(tmp_path),
    }.items():
        monkeypatch.setenv(name, value)
    with pytest.raises(ValidationError, match="PDF_FONT_DIR"):
        Settings(_env_file=None)
    for name in ("DejaVuSans.ttf", "DejaVuSans-Bold.ttf"):
        (tmp_path / name).write_bytes(b"font")
    assert Settings(_env_file=None).PDF_FONT_DIR == tmp_path


# -------------------------
# Stock value
# -------------------------

def read_csv(response) -> list[dict]:
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "text/csv; charset=utf-8"
    assert response.content.startswith("﻿".encode())
    return list(csv.DictReader(io.StringIO(response.content.decode("utf-8-sig")), delimiter=";"))


def read_xlsx(response):
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == tables.XLSX_MEDIA_TYPE
    return load_workbook(io.BytesIO(response.content))


def test_the_stock_value_list_values_every_balance_at_the_purchase_price(shop):
    _, users, as_ = shop
    a1 = shelf(as_, "A1")
    oil = new_part(as_, stock=0, default_location=a1, name="Motorolja lös", unit="l", whole_units=False,
                   unit_price="79.00", purchase_price="41.50")
    ok(as_("lager").post("/workshop/receipts", json={"part_id": oil["id"], "quantity": "12.5", "location_id": a1["id"]},
                         headers={"Idempotency-Key": "4d6c6b0e-5a7e-4b55-8d0a-1f1b6cf1a001"}), 201)
    car = van(as_, users)
    # Taken from the van with nothing there: the van goes below zero.
    order = ok(as_("office").post("/workshop/work-orders", json={"assigned_to": str(users["tech"])}), 201)
    ok(as_("tech").post("/workshop/withdrawals", json={
        "part_id": oil["id"], "work_order_id": order["id"], "quantity": 2, "location_id": car["id"],
    }), 201)
    unpriced = new_part(as_, stock=3, default_location=a1, name="=HYPERLINK(\"http://x\")")

    rows = read_csv(as_("viewer").get("/workshop/reports/stock-value.csv"))

    by_place = {(row["Benämning"], row["Plats"]): row for row in rows}
    shelf_row = by_place[("Motorolja lös", "A1")]
    assert (shelf_row["Saldo"], shelf_row["Inköpspris"], shelf_row["Lagervärde inköp"]) == ("12,5", "41,50", "518,75")
    assert (shelf_row["Värde försäljning"], shelf_row["Enhet"], shelf_row["Flaggad för inventering"]) == (
        "987,50", "l", "Nej",
    )
    van_row = by_place[("Motorolja lös", car["code"])]
    assert (van_row["Saldo"], van_row["Lagervärde inköp"], van_row["Flaggad för inventering"]) == ("-2", "-83,00", "Ja")
    # A name that looks like a formula is text in the file; a part
    # without a purchase price has no value.
    formula_row = by_place[("'=HYPERLINK(\"http://x\")", "A1")]
    assert (formula_row["Inköpspris"], formula_row["Lagervärde inköp"]) == ("", "")
    assert unpriced["id"]

    workbook = read_xlsx(as_("viewer").get("/workshop/reports/stock-value.xlsx"))
    assert workbook.sheetnames == ["Info", "Per plats", "Per artikel"]
    info = {row[0]: row[1] for row in workbook["Info"].iter_rows(values_only=True)}
    assert info["Lagervärde inköp"] == pytest.approx(518.75 - 83.00)
    assert info["Artiklar utan inköpspris (ej värderade)"] == 1
    assert info["Saldon under noll"] == 1
    per_part = list(workbook["Per artikel"].iter_rows(values_only=True))
    oil_row = next(row for row in per_part if row[1] == "Motorolja lös")
    assert (oil_row[3], oil_row[4], oil_row[6]) == (10.5, 2, pytest.approx(435.75))
    sheet = workbook["Per plats"]
    assert sheet.freeze_panes == "A2"
    total = [row for row in sheet.iter_rows() if row[0].value == "Summa"][0]
    assert total[7].value.startswith("=SUBTOTAL(109,H2:H")
    formula_cell = next(row[1] for row in sheet.iter_rows(min_row=2) if str(row[1].value).startswith("=HYPER"))
    assert formula_cell.data_type == "s"


def test_the_stock_value_list_is_the_companys_own(shop, client):
    _, _, as_ = shop
    new_part(as_, stock=4, default_location=default_location(as_), purchase_price="10.00")
    with TestingSessionLocal() as db:
        other = create_tenant(db, name="Annan").id
        stranger = create_user(db, other, role=UserRole.VIEWER.value).id
    act_as(client, UserRole.VIEWER, other, stranger)

    assert read_csv(client.get("/workshop/reports/stock-value.csv")) == []
    assert client.get("/workshop/reports/stock-value.pdf").status_code == 422


# -------------------------
# Stock count report
# -------------------------

def test_the_count_report_has_every_line_and_hides_stock_during_a_blind_count(shop):
    _, _, as_ = shop
    a1 = shelf(as_, "A1")
    item = new_part(as_, stock=10, default_location=a1, purchase_price="25.00", name="Oljefilter")
    counted = started(as_, place=a1, blind=True)
    line = count_detail(as_, counted, "admin")["lines"][0]
    count_all(as_, counted, {line["id"]: 8})

    # The counter sees no system stock during a blind count.
    rows = read_csv(as_("lager").get(f"/workshop/stock-counts/{counted['id']}/report.csv"))
    assert [(row["Artikelnummer"], row["Räknat"], row["Systemsaldo"]) for row in rows] == [
        (item["article_number"], "8", ""),
    ]
    workbook = read_xlsx(as_("lager").get(f"/workshop/stock-counts/{counted['id']}/report.xlsx"))
    info = {row[0]: row[1] for row in workbook["Info"].iter_rows(values_only=True)}
    assert info["Systemsaldo"] == "Visas inte under en blind räkning"

    count_done(as_, counted, "submit", who="lager")
    count_done(as_, counted, "approve")
    rows = read_csv(as_("viewer").get(f"/workshop/stock-counts/{counted['id']}/report.csv"))
    assert [(row["Systemsaldo"], row["Räknat"], row["Differens"], row["Värde differens"]) for row in rows] == [
        ("10", "8", "-2", "-50,00"),
    ]
    assert rows[0]["Räknat av"].endswith("@") is False and "@" in rows[0]["Räknat av"]
    response = as_("viewer").get(f"/workshop/stock-counts/{counted['id']}/report.xlsx")
    assert "filename*=UTF-8''inventering-Inventering-full.xlsx" in response.headers["content-disposition"]
    workbook = read_xlsx(response)
    assert workbook.sheetnames == ["Info", "Rader", "Okända varor"]
    info = {row[0]: row[1] for row in workbook["Info"].iter_rows(values_only=True)}
    assert (info["Status"], info["Blind räkning"], info["Värde differenser (inköpspris)"]) == ("Godkänd", "Ja", -50.0)
    assert "@" in info["Godkänd av"]


def test_another_companys_count_report_is_not_found(shop, client):
    _, _, as_ = shop
    a1 = shelf(as_, "A1")
    new_part(as_, stock=3, default_location=a1)
    counted = started(as_, place=a1)
    with TestingSessionLocal() as db:
        other = create_tenant(db, name="Annan").id
        stranger = create_user(db, other, role=UserRole.CUSTOMER_ADMIN.value).id
    act_as(client, UserRole.CUSTOMER_ADMIN, other, stranger)

    assert client.get(f"/workshop/stock-counts/{counted['id']}/report.csv").status_code == 404


# -------------------------
# The writers
# -------------------------

def test_csv_writes_numbers_the_swedish_way_and_never_a_formula():
    table = tables.Table("T", [
        tables.Column("Text"), tables.Column("Antal", "quantity"), tables.Column("Belopp", "money"),
        tables.Column("Ja", "yes_no"),
    ], [["@SUM(A1)", Decimal("1200.500"), Decimal("-3.5"), True], ["Vanlig; text", Decimal("0"), None, False]])

    rows = list(csv.reader(io.StringIO(tables.to_csv(table).decode("utf-8-sig")), delimiter=";"))

    assert rows == [
        ["Text", "Antal", "Belopp", "Ja"],
        ["'@SUM(A1)", "1200,5", "-3,50", "Ja"],
        ["Vanlig; text", "0", "", "Nej"],
    ]


# -------------------------
# The seller and nothing internal on customer documents
# -------------------------

def test_missing_company_details_are_easy_to_find_placeholders(shop, storage):
    _, users, as_ = shop
    _, _, _, order = job_with_everything(as_, users, storage)
    for kind in ("invoice-basis", "service-report"):
        text = plain(pdf_text(as_("admin").get(f"/workshop/work-orders/{order['id']}/{kind}.pdf")))
        for placeholder in ("[FYLL I: ORG.NR]", "[FYLL I: MOMSREG.NR]", "[FYLL I: F-SKATT]", "[FYLL I: BANKGIRO]",
                            "[FYLL I: ADRESS]", "[FYLL I: TELEFON]", "[FYLL I: E-POST]"):
            assert placeholder in text, (kind, placeholder)


def test_the_seller_is_printed_as_the_office_saved_it(shop, storage):
    _, users, as_ = shop
    _, _, _, order = job_with_everything(as_, users, storage)
    details = {"legal_name": "Testverkstan AB", "org_number": "559999-0001", "vat_number": "SE559999000101",
               "f_skatt": True, "address": "Verkstadsgatan 1, 123 45 Ort", "phone": "010-000 00 00",
               "email": "faktura@example.se", "bankgiro": "000-0000", "payment_terms": "30 dagar netto"}
    saved = ok(as_("office").put("/workshop/company-details", json=details))
    assert saved == {**details, "logo_version": None}
    assert as_("tech").put("/workshop/company-details", json=details).status_code == 403
    text = plain(pdf_text(as_("admin").get(f"/workshop/work-orders/{order['id']}/invoice-basis.pdf")))
    for expected in ("Testverkstan AB", "Org.nr 559999-0001", "Momsreg.nr SE559999000101", "Godkänd för F-skatt",
                     "Bankgiro 000-0000", "BETALNINGSVILLKOR 30 dagar netto"):
        assert expected in text, expected
    assert "[FYLL I" not in text
    assert audit(as_, "company_details.changed")


def test_the_company_page_saves_details_and_prices_with_one_click(shop):
    _, _, as_ = shop
    details = {"legal_name": "Ettklick AB", "org_number": "559999-0002", "f_skatt": True}
    prices = {"hourly_rate": "950.00", "travel_rate": None, "callout_fee": "450.00", "mileage_rate": "7.00",
              "vat_percent": "25.00"}
    body = {"details": details, "prices": prices}
    assert as_("tech").put("/workshop/company", json=body).status_code == 403
    assert as_("lager").put("/workshop/company", json=body).status_code == 403
    saved = ok(as_("office").put("/workshop/company", json=body))
    assert saved["details"]["legal_name"] == "Ettklick AB"
    assert saved["details"]["vat_number"] is None
    assert saved["prices"]["hourly_rate"] == "950.00"
    assert saved["prices"]["configured"] is True
    assert ok(as_("tech").get("/workshop/prices"))["callout_fee"] == "450.00"
    assert audit(as_, "company_details.changed")
    assert audit(as_, "prices.changed")


def test_a_bad_price_saves_nothing_of_the_company_page(shop):
    _, _, as_ = shop
    body = {"details": {"legal_name": "Halvsparat AB"},
            "prices": {"hourly_rate": "-5", "vat_percent": "25"}}
    assert as_("office").put("/workshop/company", json=body).status_code == 422
    assert ok(as_("office").get("/workshop/company-details"))["legal_name"] is None


def test_the_logo_is_stored_as_png_and_printed_on_both_documents(shop, storage):
    _, users, as_ = shop
    _, _, _, order = job_with_everything(as_, users, storage)
    path = f"/workshop/work-orders/{order['id']}"
    without = {kind: pdf_images(as_("admin").get(f"{path}/{kind}.pdf")) for kind in ("invoice-basis", "service-report")}
    assert as_("office").get("/workshop/company-logo").status_code == 404

    upload = {"file": ("logga.jpg", image_bytes("JPEG", size=(1800, 600)), "image/jpeg")}
    assert as_("tech").put("/workshop/company-logo", files=upload).status_code == 403
    saved = ok(as_("office").put("/workshop/company-logo", files=upload))
    assert saved["logo_version"]

    logo = as_("tech").get("/workshop/company-logo")
    assert logo.status_code == 200
    assert logo.headers["content-type"] == "image/png"
    with Image.open(io.BytesIO(logo.content)) as image:
        assert image.format == "PNG"
        assert max(image.size) == 600
    for kind, before in without.items():
        response = as_("admin").get(f"{path}/{kind}.pdf")
        with pymupdf.open(stream=response.content, filetype="pdf") as pdf:
            pages = pdf.page_count
        # The logo is at the top of every page.
        assert pdf_images(response) == before + pages, kind

    assert as_("office").put(
        "/workshop/company-logo", files={"file": ("x.txt", b"not an image", "text/plain")},
    ).status_code == 422
    removed = ok(as_("office").delete("/workshop/company-logo"))
    assert removed["logo_version"] is None
    assert as_("office").get("/workshop/company-logo").status_code == 404
    changes = [entry["details"]["logo"] for entry in audit(as_, "company_logo.changed")]
    assert sorted(changes) == ["added", "removed"]


def test_another_companys_logo_is_never_shown(shop, client):
    _, _, as_ = shop
    ok(as_("office").put("/workshop/company-logo", files={"file": ("l.png", image_bytes("PNG"), "image/png")}))
    with TestingSessionLocal() as db:
        other = create_tenant(db, name="Annan").id
        stranger = create_user(db, other, role=UserRole.OFFICE.value).id
    act_as(client, UserRole.OFFICE, other, stranger)
    assert client.get("/workshop/company-logo").status_code == 404


def test_customer_documents_never_show_purchase_prices_or_margins(shop, storage):
    _, users, as_ = shop
    customer, machine = make_machine(as_)
    part = as_("admin").post("/workshop/parts", json={
        "article_number": "LK-1", "name": "Läckagesats", "initial_stock": 3,
        "unit_price": "1999.00", "purchase_price": "1234.57",
    })
    assert part.status_code == 201, part.text
    order = finished_job(as_, users, part=part.json(), quantity=1, machine_id=machine["id"])
    for kind in ("invoice-basis", "service-report"):
        text = plain(pdf_text(as_("admin").get(f"/workshop/work-orders/{order['id']}/{kind}.pdf")))
        for leak in ("1 234,57", "1234,57", "1234.57", "Inköpspris", "Inpris", "Marginal", "marginal"):
            assert leak not in text, (kind, leak)
    assert customer


def test_the_customers_reference_is_set_by_the_office_and_printed(shop, storage):
    _, users, as_ = shop
    customer, _, _, order = job_with_everything(as_, users, storage)
    # Only the office sets it; blank means none.
    assert as_("tech").patch(f"/workshop/work-orders/{order['id']}",
                                   json={"customer_reference": "X"}).status_code == 403
    too_long = as_("office").patch(f"/workshop/work-orders/{order['id']}", json={"customer_reference": "x" * 101})
    assert too_long.status_code == 422
    ok(as_("office").patch(f"/workshop/work-orders/{order['id']}", json={"customer_reference": " Eva Ek, best 4471 "}))
    detail = ok(as_("admin").get(f"/workshop/work-orders/{order['id']}"))
    assert detail["work_order"]["customer_reference"] == "Eva Ek, best 4471"
    assert detail["invoice_facts"]["customer_reference"] == "Eva Ek, best 4471"

    text = plain(pdf_text(as_("office").get(f"/workshop/work-orders/{order['id']}/invoice-basis.pdf")))
    assert "Er referens: Eva Ek, best 4471" in text

    ok(as_("office").patch(f"/workshop/work-orders/{order['id']}", json={"customer_reference": "  "}))
    assert ok(as_("admin").get(f"/workshop/work-orders/{order['id']}"))["work_order"]["customer_reference"] is None
    text = plain(pdf_text(as_("office").get(f"/workshop/work-orders/{order['id']}/invoice-basis.pdf")))
    assert "Er referens" not in text


def test_a_new_order_can_carry_the_customers_reference(shop):
    _, _, as_ = shop
    created = ok(as_("office").post("/workshop/work-orders", json={"description": "Service", "customer_reference": " PO-88 "}), 201)
    assert created["customer_reference"] == "PO-88"
