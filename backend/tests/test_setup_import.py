"""Lägg upp lagret: the company's own lists (Excel or CSV from Winbas,
Pyramid or its own) read in with suggested columns, a check that saves
nothing, and a save that saves everything or nothing."""

import io
import json
import uuid

from decimal import Decimal

import pytest

from openpyxl import Workbook
from sqlalchemy import func, select

from conftest import TestingSessionLocal

from app.workshop.models import PartDB, StockBalanceDB, StockMovementDB
from app.workshop.setup_import import _number_text, describe, guess_entity, suggest

from test_billing import audit, ok
from test_jobs import make_machine, make_part
from test_locations import new_shop


@pytest.fixture
def shop(client):
    return new_shop(client)


def csv_file(*lines: str, encoding="windows-1252") -> bytes:
    return ("\r\n".join(lines) + "\r\n").encode(encoding)


def xlsx_file(rows: list[list]) -> bytes:
    book = Workbook()
    sheet = book.active
    for row in rows:
        sheet.append(row)
    buffer = io.BytesIO()
    book.save(buffer)
    return buffer.getvalue()


def post(as_, step, content, who="admin", name="lista.csv", **data):
    if "mapping" in data:
        data["mapping"] = json.dumps(data["mapping"])
    return as_(who).post(f"/workshop/setup-import/{step}", files={"file": (name, content, "application/octet-stream")},
                         data=data)


def test_a_winbas_report_with_a_title_is_read_from_its_column_row():
    # Winbas "Produktutskrift" to Excel/text: a title, a date line, then
    # the columns the help names (Nummer, Lagersaldo, Orderantal, Pris 1 ...).
    text = (
        "Produktutskrift;;;\nWinbas AB;Utskriven 2026-12-20;Sida 1\n\n"
        "Nummer;Benämning;Grupp;Enhet;Lagersaldo;Orderantal;Beställningspunkt;Max lagerantal;Inpris;Pris 1;"
        "Leverantör;Leverantörens artikelnummer;Lagerplacering\n"
        "1001;Hydraulfilter;10;st;12;2;4;20;145,50;289,00;55;HF-123;A1-03\n"
    )
    read = describe(text.encode("windows-1252"))
    assert (read["rows"], read["entity"], read["source"]) == (1, "parts", "winbas")
    assert read["suggestions"]["parts"] == {
        "article_number": "Nummer", "name": "Benämning", "description": None, "unit": "Enhet",
        "unit_price": "Pris 1", "purchase_price": "Inpris", "quantity": "Lagersaldo",
        "min_level": "Beställningspunkt",
    }


def test_pyramid_articles_and_customers_are_recognised():
    articles = "Artikelkod;Benämning;Varugrupp;Enhet;Saldo;Disp. saldo;Kalkylpris;Pris exkl;Momskod\nHF-1;Filter;F;st;12;10;145,5;289;1\n"
    read = describe(articles.encode())
    assert (read["entity"], read["source"]) == ("parts", "pyramid")
    parts = read["suggestions"]["parts"]
    assert (parts["article_number"], parts["quantity"], parts["purchase_price"], parts["unit_price"]) == (
        "Artikelkod", "Saldo", "Kalkylpris", "Pris exkl")
    customers = ("Kundkod;Namn;Organisationsnummer;Adress;Postadress;Telefon;E-post\n"
                 "10045;Ekholms Åkeri AB;556677-8899;Box 12;123 45 Ekholm;08-123 45 67;ekonomi@ekholm.se\n")
    read = describe(customers.encode())
    assert (read["entity"], read["source"]) == ("customers", "pyramid")
    found = read["suggestions"]["customers"]
    assert (found["customer_number"], found["org_number"], found["address"], found["email"]) == (
        "Kundkod", "Organisationsnummer", "Adress", "E-post")
    # "Postadress" holding "123 45 Ort" is the town line, saved with the address.
    assert found["city"] == "Postadress" and read["guessed"]["customers"] == ["city"]


def test_columns_without_useful_titles_are_guessed_from_their_values():
    text = ("Företag;A;B;C;D\n"
            "Ekholms Åkeri;ekonomi@ekholm.se;556677-8899;070-123 45 67;123 45\n"
            "Lindqvist Bygg;info@lindqvist.se;559988-7766;08-555 12 34;234 56\n")
    read = describe(text.encode())
    assert read["entity"] == "customers" and read["source"] is None
    found = read["suggestions"]["customers"]
    assert (found["name"], found["email"], found["org_number"], found["phone"], found["postal_code"]) == (
        "Företag", "A", "B", "C", "D")
    machines = describe("Ägare;Fabrikat;X;Y\nEkholms Åkeri;Volvo;ABC 123;2019\nLindqvist;Scania;XYZ12A;2021\n".encode())
    assert machines["entity"] == "machines"
    assert (machines["suggestions"]["machines"]["registration_number"],
            machines["suggestions"]["machines"]["year"]) == ("X", "Y")


def test_titles_that_only_look_alike_are_left_alone():
    found = suggest("parts", ["Artikelnr", "Leverantörens artikelnummer", "Orderantal", "Lagersaldo",
                              "Prisändringsdatum", "Utpris"])
    assert (found["article_number"], found["quantity"], found["unit_price"]) == ("Artikelnr", "Lagersaldo", "Utpris")
    customers = suggest("customers", ["Nummer", "Namn", "Telefonnummer", "E-postadress", "Kontaktnamn"])
    assert (customers["customer_number"], customers["name"], customers["phone"], customers["email"],
            customers["address"]) == ("Nummer", "Namn", "Telefonnummer", "E-postadress", None)
    assert guess_entity(["Nummer", "Namn", "Adress", "Postnummer", "Ort"]) == "customers"


def test_suggestions_understand_winbas_pyramid_and_own_lists():
    winbas = ["Artikelnummer", "Benämning", "Enhet", "Utpris", "Inpris", "Lagersaldo", "Beställningspunkt"]
    assert suggest("parts", winbas) == {
        "article_number": "Artikelnummer", "name": "Benämning", "description": None, "unit": "Enhet",
        "unit_price": "Utpris", "purchase_price": "Inpris", "quantity": "Lagersaldo",
        "min_level": "Beställningspunkt",
    }
    assert guess_entity(winbas) == "parts"
    own = ["Kund", "Fabrikat", "Modell", "Reg.nr", "Årsmodell", "Serienummer"]
    assert guess_entity(own) == "machines"
    assert suggest("machines", own)["registration_number"] == "Reg.nr"
    assert suggest("machines", own)["year"] == "Årsmodell"
    assert suggest("machines", own)["customer_name"] == "Kund"
    pyramid = ["Kundnr", "Namn", "Orgnr", "Adress", "Postnr", "Ort", "Telefon", "E-post"]
    assert guess_entity(pyramid) == "customers"
    assert suggest("customers", pyramid)["email"] == "E-post"
    assert suggest("customers", pyramid)["city"] == "Ort"


@pytest.mark.parametrize("text,number", [
    ("1 234,50 kr", "1234.50"), ("1234.5", "1234.5"), ("1,234.50", "1234.50"), ("1.234,50", "1234.50"),
    ("12 %", "12"), ("3 st", "3"), ("-2", "-2"),
])
def test_numbers_are_read_however_they_are_written(text, number):
    assert _number_text(text) == number


def test_the_warehouse_reads_an_excel_stock_list_with_opening_balances(shop):
    tenant_id, _, as_ = shop
    existing = make_part(as_, stock=5, price="100.00", number="BR-1")
    content = xlsx_file([
        ["Lagerlista december"],
        ["Artikelnummer", "Benämning", "Enhet", "Utpris", "Inpris", "Lagersaldo", "Beställningspunkt"],
        ["BR-1", "Bromsskiva fram", "st", 120, 80, 9, 2],
        ["OL-10", "Motorolja 10W-40", "l", "89,50", "55", 12.5, 10],
        ["FI-7", "Oljefilter", None, 145, None, 6, None],
    ])
    read = ok(post(as_, "read", content, who="lager", name="lager.xlsx"))
    assert read["kind"] == "xlsx" and read["rows"] == 3 and read["entity"] == "parts"
    assert read["headers"][0] == "Artikelnummer"
    assert read["sample"][1] == ["OL-10", "Motorolja 10W-40", "l", "89,50", "55", "12.5", "10"]
    mapping = read["suggestions"]["parts"]

    check = ok(post(as_, "check", content, who="lager", entity="parts", mapping=mapping))
    assert (check["created"], check["updated"], check["errors"], check["saved"]) == (2, 1, 0, False)
    assert check["opening_balances"] == 2 and check["balances_kept"] == 1
    with TestingSessionLocal() as db:
        assert db.scalar(select(func.count()).select_from(PartDB).where(PartDB.tenant_id == tenant_id)) == 1

    saved = ok(post(as_, "save", content, who="lager", entity="parts", mapping=mapping))
    assert saved["saved"] is True and saved["created"] == 2
    parts = {part["article_number"]: part for part in as_("admin").get("/workshop/parts").json()}
    assert Decimal(str(parts["OL-10"]["unit_price"])) == Decimal("89.50")
    assert parts["OL-10"]["whole_units"] is False
    assert Decimal(str(parts["BR-1"]["unit_price"])) == Decimal("120.00")
    assert parts["FI-7"]["unit"] == "st"
    with TestingSessionLocal() as db:
        balances = dict(db.execute(
            select(PartDB.article_number, func.sum(StockBalanceDB.quantity))
            .join(StockBalanceDB, StockBalanceDB.part_id == PartDB.id)
            .where(PartDB.tenant_id == tenant_id).group_by(PartDB.article_number)
        ).all())
        kinds = set(db.scalars(select(StockMovementDB.kind).where(
            StockMovementDB.part_id == uuid.UUID(parts["OL-10"]["id"]))))
        minimum = db.scalar(select(PartDB.min_level).where(PartDB.id == uuid.UUID(existing["id"])))
    # The existing article keeps its balance; the new ones get theirs.
    assert balances == {"BR-1": Decimal("5"), "OL-10": Decimal("12.5"), "FI-7": Decimal("6")}
    assert kinds == {"opening_balance"}
    assert minimum == Decimal("2")
    [entry] = audit(as_, "setup_import.saved")
    assert entry["details"]["entity"] == "parts" and entry["details"]["opening_balances"] == 2

    # The same file again changes nothing.
    again = ok(post(as_, "check", content, who="lager", entity="parts", mapping=mapping))
    assert (again["created"], again["updated"], again["unchanged"]) == (0, 0, 3)


def test_one_bad_row_and_nothing_is_saved(shop):
    tenant_id, _, as_ = shop
    content = csv_file("Artnr;Benämning;Pris;Saldo", "A-1;Filter;12,50;3", "A-2;Rem;tolv;1", "A-1;Igen;1;1",
                       "A-3;Skruv;1;2,5")
    mapping = {"article_number": "Artnr", "name": "Benämning", "unit_price": "Pris", "quantity": "Saldo"}
    saved = ok(post(as_, "save", content, entity="parts", mapping=mapping))
    assert saved["saved"] is False and saved["errors"] == 3
    assert [(p["row"], p["code"]) for p in saved["problems"]] == [
        (3, "invalid_number"), (4, "duplicate_key"), (5, "not_whole"),
    ]
    with TestingSessionLocal() as db:
        assert db.scalar(select(func.count()).select_from(PartDB).where(PartDB.tenant_id == tenant_id)) == 0


def test_customers_without_numbers_and_with_split_addresses(shop):
    _, _, as_ = shop
    make_machine(as_)  # Ekholms Åkeri AB, without a customer number
    content = csv_file(
        "Kundnr,Namn,Gatuadress,Postnr,Ort,E-post,Rabatt",
        "10045,Ekholms Åkeri AB,Industrivägen 4,745 37,Enköping,info@ekholm.example,10 %",
        ",Bygg & Mark i Uppsala,Kungsgatan 2,753 21,Uppsala,,",
    )
    read = ok(post(as_, "read", content, who="office"))
    assert read["entity"] == "customers"
    check = ok(post(as_, "check", content, who="office", entity="customers", mapping=read["suggestions"]["customers"]))
    assert (check["created"], check["updated"], check["errors"]) == (1, 1, 0), check
    ok(post(as_, "save", content, who="office", entity="customers", mapping=read["suggestions"]["customers"]))
    customers = {c["name"]: c for c in as_("office").get("/workshop/customers").json()}
    assert len(customers) == 2
    ekholm = customers["Ekholms Åkeri AB"]
    assert ekholm["customer_number"] == "10045" and ekholm["email"] == "info@ekholm.example"
    assert ekholm["address"] == "Industrivägen 4, 745 37 Enköping"
    assert Decimal(str(ekholm["parts_discount_percent"])) == Decimal("10.00")
    assert customers["Bygg & Mark i Uppsala"]["address"] == "Kungsgatan 2, 753 21 Uppsala"


def test_machines_find_or_create_their_owners(shop):
    _, _, as_ = shop
    customer, machine = make_machine(as_)  # MK-1042 Volvo L60H, Ekholms Åkeri AB
    content = csv_file(
        "Kund;Fabrikat;Modell;Regnr;Årsmodell;Serienr",
        "Ekholms Åkeri AB;Volvo;L60H;ABC123;2018;",
        "Ekholms Åkeri AB;Case;CX130;;2021;SN-1",
        "Lindqvist Gräv;JCB;3CX;XYZ789;2015;",
        "Lindqvist Gräv;Volvo;EC220;;2019,5;",
    )
    mapping = suggest("machines", ["Kund", "Fabrikat", "Modell", "Regnr", "Årsmodell", "Serienr"])
    check = ok(post(as_, "check", content, who="office", entity="machines", mapping=mapping))
    assert [(p["row"], p["code"]) for p in check["problems"]] == [(5, "invalid_year")]

    content = content.replace(b"2019,5", b"2019")
    check = ok(post(as_, "check", content, who="office", entity="machines", mapping=mapping))
    assert (check["created"], check["updated"], check["errors"]) == (3, 1, 0), check
    assert check["new_customers"] == ["Lindqvist Gräv"]
    ok(post(as_, "save", content, who="office", entity="machines", mapping=mapping))

    machines = as_("office").get("/workshop/machines").json()
    by_model = {m["model"]: m for m in machines}
    assert set(by_model) == {"Volvo L60H", "Case CX130", "JCB 3CX", "Volvo EC220"}
    assert by_model["Volvo L60H"]["machine_number"] == "MK-1042"
    assert by_model["Volvo L60H"]["registration_number"] == "ABC123"
    assert by_model["Case CX130"]["machine_number"] == "MK-1043"
    assert by_model["Case CX130"]["notes"] == "Serienr: SN-1"
    assert by_model["Case CX130"]["customer_id"] == customer["id"]
    assert by_model["JCB 3CX"]["customer_id"] == by_model["Volvo EC220"]["customer_id"] != customer["id"]
    assert machine


def test_who_may_read_in_what(shop):
    _, _, as_ = shop
    content = csv_file("Kundnr;Namn", "1;Kund AB")
    mapping = {"customer_number": "Kundnr", "name": "Namn"}
    # The warehouse reads in articles, not customers; technicians nothing.
    assert post(as_, "check", content, who="lager", entity="customers", mapping=mapping).status_code == 403
    assert ok(post(as_, "read", content, who="lager"))["entity"] == "parts"
    assert post(as_, "read", content, who="tech").status_code == 403
    assert ok(as_("office").get("/workshop/setup-import/fields"))["allowed"] == ["customers", "machines"]


def test_files_that_cannot_be_read(shop):
    _, _, as_ = shop
    assert post(as_, "read", b"\xd0\xcf\x11\xe0rest", name="gammal.xls").json()["detail"].startswith("Old Excel")
    assert post(as_, "read", b"PK\x03\x04trasig", name="trasig.xlsx").status_code == 422
    content = csv_file("Artnr;Namn", "A;B")
    bad = post(as_, "check", content, entity="parts", mapping={"article_number": "Finns inte"})
    assert bad.status_code == 422 and "not in the file" in bad.json()["detail"]
    missing = post(as_, "check", content, entity="parts", mapping={"name": "Namn"})
    assert missing.status_code == 422
