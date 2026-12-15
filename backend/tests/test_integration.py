"""The ERP integration (Pyramid): settings, imports of customers and parts
from CSV and XML files, exports of customers, parts and invoice bases, and
the log of runs."""

import copy
import csv
import io

import pytest
from alembic import command
from sqlalchemy import select, text

from conftest import TestingSessionLocal, alembic_config, test_engine

from app.security.permissions import UserRole
from app.workshop.integration.settings import default_config
from app.workshop.models import CustomerDB, IntegrationSettingsDB

from test_billing import audit, finished_job, ok
from test_jobs import make_machine, make_part
from test_locations import new_shop
from test_workshop import act_as, create_tenant, create_user


@pytest.fixture
def shop(client):
    return new_shop(client)


def config(**changes) -> dict:
    """The default settings as JSON, with `changes` on top."""
    value = default_config().model_dump(mode="json")
    value.update(changes)
    return value


def save(as_, who="office", start=None, **changes):
    return as_(who).put("/workshop/integration/settings", json={
        "config": config(**changes), "export_invoices_from": start,
    })


def upload(as_, entity, content: bytes, dry_run=False, name="fil.csv", who="office"):
    return as_(who).post(
        f"/workshop/integration/import/{entity}",
        files={"file": (name, content, "text/csv")}, data={"dry_run": "true" if dry_run else "false"},
    )


def customers_csv(*rows: str, header="Kundnr;Namn;Orgnr;Adress;Telefon;Epost;Timpris;Rabatt;Villkor") -> bytes:
    return ("\r\n".join([header, *rows]) + "\r\n").encode("windows-1252")


def parts_csv(*rows: str, header="Artikelnr;Benamning;Beskrivning;Enhet;Pris;Inpris") -> bytes:
    return ("\r\n".join([header, *rows]) + "\r\n").encode("windows-1252")


def customers(as_):
    return {customer["name"]: customer for customer in as_("admin").get("/workshop/customers").json()}


def parts(as_):
    return {part["article_number"]: part for part in as_("admin").get("/workshop/parts").json()}


def read_csv(content: bytes, encoding="windows-1252") -> list[dict]:
    return list(csv.DictReader(io.StringIO(content.decode(encoding)), delimiter=";"))


# -------------------------
# Settings
# -------------------------

def test_the_company_starts_with_default_settings_and_saves_its_own(shop):
    _, _, as_ = shop
    first = ok(as_("office").get("/workshop/integration/settings"))
    assert first["configured"] is False and first["export_invoices_from"] is None
    assert first["config"]["file_format"] == "csv" and first["config"]["delimiter"] == ";"
    assert {field["name"] for field in first["fields"]["customers"]} >= {"customer_number", "name", "email"}

    saved = ok(save(as_, start="2026-12-01", file_format="xml", encoding="utf-8"))

    assert saved["configured"] is True
    assert (saved["config"]["file_format"], saved["export_invoices_from"]) == ("xml", "2026-12-01")
    [entry] = audit(as_, "integration.settings_changed")
    assert entry["details"]["changed"] == ["encoding", "file_format"]
    assert entry["details"]["export_invoices_from"] == {"from": None, "to": "2026-12-01"}


def _unknown_field(value):
    value["customers"]["columns"].append({"field": "shoe_size", "column": "Skostorlek"})


def _key_missing(value):
    value["parts"]["columns"] = [item for item in value["parts"]["columns"] if item["field"] != "article_number"]


def _same_column(value):
    value["customers"]["columns"][1]["column"] = "KUNDNR"


def _bad_xml_name(value):
    value["file_format"] = "xml"
    value["customers"]["xml_record"] = "1Kund"


def _position_without_header(value):
    value["has_header"] = False


def _order_and_row_share_a_column(value):
    value["invoices"]["line_columns"][1]["column"] = "Ordernr"


@pytest.mark.parametrize("breaks", [
    _unknown_field, _key_missing, _same_column, _bad_xml_name, _position_without_header,
    _order_and_row_share_a_column,
])
def test_settings_that_cannot_work_are_refused(shop, breaks):
    _, _, as_ = shop
    value = config()
    breaks(value)

    response = as_("office").put("/workshop/integration/settings", json={"config": value})

    assert response.status_code == 422, response.text
    assert ok(as_("office").get("/workshop/integration/settings"))["configured"] is False


def test_stored_settings_that_no_longer_fit_are_not_used(shop):
    tenant_id, _, as_ = shop
    ok(save(as_))
    with TestingSessionLocal() as db:
        row = db.get(IntegrationSettingsDB, tenant_id)
        broken = copy.deepcopy(row.config)
        broken["delimiter"] = "#"
        row.config = broken
        db.commit()

    response = as_("office").get("/workshop/integration/settings")

    assert response.status_code == 409
    assert "save them again" in response.json()["detail"]


def test_settings_and_runs_are_the_companys_own(shop, client):
    _, _, as_ = shop
    ok(save(as_, file_format="xml"))
    run = ok(upload(as_, "customers", customers_csv("K1;Kund AB;;;;;;;"), dry_run=True), 201)
    with TestingSessionLocal() as db:
        other = create_tenant(db, name="Annan").id
        stranger = create_user(db, other, role=UserRole.OFFICE.value).id
    act_as(client, UserRole.OFFICE, other, stranger)

    assert ok(client.get("/workshop/integration/settings"))["config"]["file_format"] == "csv"
    assert client.get("/workshop/integration/runs").json() == []
    assert client.get(f"/workshop/integration/runs/{run['id']}").status_code == 404


# -------------------------
# Customer numbers
# -------------------------

def test_a_customer_number_belongs_to_one_customer(shop):
    _, _, as_ = shop
    ok(as_("office").post("/workshop/customers", json={"name": "Första AB", "customer_number": " K100 "}), 201)
    second = ok(as_("office").post("/workshop/customers", json={"name": "Andra AB"}), 201)

    duplicate = as_("office").post("/workshop/customers", json={"name": "Tredje AB", "customer_number": "k100"})
    changed = as_("office").patch(f"/workshop/customers/{second['id']}", json={"customer_number": "K100"})

    assert duplicate.status_code == 409 and duplicate.json()["detail"] == "Customer number already exists"
    assert changed.status_code == 409
    assert customers(as_)["Första AB"]["customer_number"] == "K100"


# -------------------------
# Importing customers
# -------------------------

def test_a_trial_import_counts_and_saves_nothing(shop):
    _, _, as_ = shop
    content = customers_csv("K100;Åkesson Gräv AB;556677-8899;Storgatan 1, Örebro;019-12 34 56;info@akesson.se;850;10;30 dagar netto")

    run = ok(upload(as_, "customers", content, dry_run=True, name="C:\\export\\kunder.csv"), 201)

    assert (run["status"], run["dry_run"], run["file_name"]) == ("succeeded", True, "kunder.csv")
    assert run["summary"] == {"rows": 1, "created": 1, "updated": 0, "linked": 0, "unchanged": 0, "errors": 0}
    assert run["changes"][0]["fields"]["name"] == {"from": None, "to": "Åkesson Gräv AB"}
    assert customers(as_) == {}
    assert audit(as_, "integration.imported") == []


def test_customers_are_created_updated_and_linked_by_number(shop):
    _, _, as_ = shop
    ok(as_("office").post("/workshop/customers", json={
        "name": "Ekholms Åkeri AB", "phone": "070-174 06 11", "address": "Industrivägen 4, Enköping",
    }), 201)
    ok(as_("office").post("/workshop/customers", json={"name": "Berg Bygg AB", "customer_number": "K200"}), 201)
    content = customers_csv(
        "K100;Ekholms Åkeri AB;556000-1111;;;faktura@ekholms.se;850,00;10;",
        "K200;Berg Bygg AB;;;;;1 095,50;;Ramavtal 2027",
        "K300;Nya Kunden AB;;Byvägen 2;;;;;",
    )

    run = ok(upload(as_, "customers", content), 201)

    assert run["summary"] == {"rows": 3, "created": 1, "updated": 1, "linked": 1, "unchanged": 0, "errors": 0}
    found = customers(as_)
    ekholm = found["Ekholms Åkeri AB"]
    # Linked by its name, and the empty cells left phone and address alone.
    assert (ekholm["customer_number"], ekholm["phone"], ekholm["address"]) == (
        "K100", "070-174 06 11", "Industrivägen 4, Enköping",
    )
    assert (ekholm["email"], ekholm["hourly_rate"], ekholm["parts_discount_percent"]) == (
        "faktura@ekholms.se", "850.00", "10.00",
    )
    assert (found["Berg Bygg AB"]["hourly_rate"], found["Berg Bygg AB"]["terms"]) == ("1095.50", "Ramavtal 2027")
    assert found["Nya Kunden AB"]["customer_number"] == "K300"
    logged = audit(as_, "customer.updated")
    assert {entry["details"]["import_run_id"] for entry in logged} == {run["id"]}
    assert {entry["details"]["name"] for entry in logged} == {"Ekholms Åkeri AB", "Berg Bygg AB"}
    [imported] = audit(as_, "integration.imported")
    assert (imported["details"]["entity"], imported["details"]["created"]) == ("customers", 1)

    again = ok(upload(as_, "customers", content), 201)
    assert again["summary"]["unchanged"] == 3 and again["changes"] == []


def test_one_bad_row_saves_nothing_and_every_error_is_listed(shop):
    _, _, as_ = shop
    content = customers_csv(
        "K1;Rätt AB;;;;;;;",
        ";Utan nummer AB;;;;;;;",
        "K3;Fel pris AB;;;;;12.50;;",
        "K4;Fel post AB;;;;inte-en-adress;;;",
        "K5;Hög rabatt AB;;;;;;101;",
        "k1;Dubblett AB;;;;;;;",
        "K7;Öre AB;;;;;10,555;;",
    )

    run = ok(upload(as_, "customers", content), 201)

    assert run["status"] == "failed" and run["summary"]["errors"] == 6
    assert [(error["row"], error["field"], error["code"]) for error in run["errors"]] == [
        (3, "customer_number", "required"),
        (4, "hourly_rate", "invalid_number"),
        (5, "email", "invalid_email"),
        (6, "parts_discount_percent", "over_100_percent"),
        (7, "customer_number", "duplicate_key"),
        (8, "hourly_rate", "too_many_decimals"),
    ]
    assert run["errors"][1]["column"] == "Timpris" and run["errors"][1]["value"] == "12.50"
    assert customers(as_) == {}
    assert ok(as_("office").get(f"/workshop/integration/runs/{run['id']}"))["errors"] == run["errors"]


@pytest.mark.parametrize("content, code", [
    (customers_csv("K1;A;;;;;;;", header="Kundnummer;Namn"), "missing_column"),
    (b"", "empty_file"),
    ("Kundnr;Namn\r\nK1;\x81".encode("latin-1"), "invalid_encoding"),
    (b'Kundnr;Namn;Orgnr;Adress;Telefon;Epost;Timpris;Rabatt;Villkor\r\n"K1;Kund', "invalid_csv"),
])
def test_a_file_that_cannot_be_read_is_refused_as_a_whole(shop, content, code):
    _, _, as_ = shop

    run = ok(upload(as_, "customers", content), 201)

    assert run["status"] == "failed"
    assert code in [error["code"] for error in run["errors"]]


def test_a_utf8_file_with_a_byte_order_mark_and_columns_by_position(shop):
    _, _, as_ = shop
    value = config(has_header=False)
    for entity in ("customers", "parts", "stock"):
        for position, item in enumerate(value[entity]["columns"], start=1):
            item["column"] = str(position)
    for position, item in enumerate(value["invoices"]["order_columns"] + value["invoices"]["line_columns"], 1):
        item["column"] = str(position)
    ok(as_("office").put("/workshop/integration/settings", json={"config": value}))
    content = "\ufeffK9;Ödmans Maskin AB\r\n".encode("utf-8")

    run = ok(upload(as_, "customers", content), 201)

    assert run["summary"]["created"] == 1, run
    assert customers(as_)["Ödmans Maskin AB"]["customer_number"] == "K9"


def test_a_file_larger_than_5_mb_is_refused(shop):
    _, _, as_ = shop

    response = upload(as_, "customers", b"x" * (5 * 1024 * 1024 + 1))

    assert response.status_code == 413


# -------------------------
# Importing parts
# -------------------------

def test_parts_are_created_and_their_prices_updated(shop):
    _, _, as_ = shop
    disc = make_part(as_, price="1450.00", number="10-4410")
    filter_part = make_part(as_, price="120.00", number="OF-1")
    ok(as_("admin").post(f"/workshop/parts/{filter_part['id']}/aliases", json={"number": "PYR-OF1"}), 201)
    content = parts_csv(
        "10-4410;Bromsskiva fram;;;1 495,00;980,00",
        "pyr-of1;;;;135,00;",
        "HY-46;Hydraulolja 46;Fat 208 l;l;48,50;31,20",
        "KIT-9;Servicesats;;sats;2 450;",
    )

    run = ok(upload(as_, "parts", content), 201)

    assert run["summary"] == {"rows": 4, "created": 2, "updated": 2, "linked": 0, "unchanged": 0, "errors": 0}
    found = parts(as_)
    assert (found["10-4410"]["unit_price"], found["10-4410"]["purchase_price"]) == ("1495.00", "980.00")
    assert found["OF-1"]["unit_price"] == "135.00" and found["OF-1"]["name"] == filter_part["name"]
    oil = found["HY-46"]
    assert (oil["unit"], oil["whole_units"], oil["unit_price"], oil["description"]) == ("l", False, "48.50", "Fat 208 l")
    assert (found["KIT-9"]["whole_units"], found["KIT-9"]["unit_price"]) == (True, "2450.00")
    # The new numbers are in the shared register: a part cannot take them.
    taken = as_("admin").post("/workshop/parts", json={"article_number": "hy-46", "name": "Annan"})
    assert taken.status_code == 409
    prices = audit(as_, "part.price_changed")
    assert sorted((entry["details"]["article_number"], entry["details"]["price"]) for entry in prices) == [
        ("10-4410", "purchase"), ("10-4410", "sales"), ("OF-1", "sales"),
    ]
    assert {entry["details"]["import_run_id"] for entry in prices} == {run["id"]}
    assert disc["id"] == found["10-4410"]["id"]


def test_a_new_part_needs_a_name_and_a_free_number(shop):
    _, _, as_ = shop
    part = make_part(as_, number="BX-1")
    ok(as_("admin").post(f"/workshop/parts/{part['id']}/barcodes", json={
        "code": "7310000000010", "symbology": "ean13",
    }), 201)
    content = parts_csv("NY-1;;;;10;", "7310000000010;Kod som artikel;;;10;", "BAD\u0007NR;Styrtecken;;;1;")

    run = ok(upload(as_, "parts", content), 201)

    assert [(error["row"], error["code"]) for error in run["errors"]] == [
        (2, "required_for_new"), (3, "number_is_barcode"), (4, "invalid_article_number"),
    ]
    assert set(parts(as_)) == {"BX-1"}


# -------------------------
# XML
# -------------------------

def test_customers_from_xml_with_a_namespace(shop):
    _, _, as_ = shop
    ok(save(as_, file_format="xml", encoding="utf-8"))
    content = """<?xml version="1.0" encoding="UTF-8"?>
<p:Kunder xmlns:p="urn:pyramid">
  <p:Kund><p:Kundnr>K1</p:Kundnr><p:Namn>Älvdalens Skog AB</p:Namn><p:Annat>ignoreras</p:Annat></p:Kund>
  <p:Kund><p:Kundnr>K2</p:Kundnr><p:Namn> Björk &amp; Son </p:Namn><p:Timpris>900</p:Timpris></p:Kund>
</p:Kunder>""".encode()

    run = ok(upload(as_, "customers", content, name="kunder.xml"), 201)

    assert run["summary"]["created"] == 2, run
    assert customers(as_)["Björk & Son"]["hourly_rate"] == "900.00"


@pytest.mark.parametrize("content, code", [
    (b'<?xml version="1.0"?><!DOCTYPE a [<!ENTITY x "xx"><!ENTITY y "&x;&x;">]><Kunder>&y;</Kunder>',
     "forbidden_xml"),
    (b"<Artiklar><Artikel/></Artiklar>", "wrong_root"),
    (b"<Kunder><Kund><Kundnr>K1</Kundnr>", "invalid_xml"),
    (b"<Kunder><Kund><Kundnr>K1</Kundnr><Kundnr>K2</Kundnr><Namn>A</Namn></Kund></Kunder>", "duplicate_element"),
])
def test_xml_that_cannot_be_read_safely_is_refused(shop, content, code):
    _, _, as_ = shop
    ok(save(as_, file_format="xml", encoding="utf-8"))

    run = ok(upload(as_, "customers", content, name="kunder.xml"), 201)

    assert run["status"] == "failed" and code in [error["code"] for error in run["errors"]]
    assert customers(as_) == {}


# -------------------------
# Exports
# -------------------------

def test_customers_and_parts_are_exported_with_the_files_kept(shop):
    _, _, as_ = shop
    ok(as_("office").post("/workshop/customers", json={
        "name": "Åkesson Gräv AB", "customer_number": "K100", "hourly_rate": "850",
    }), 201)
    make_part(as_, price="1450.5", number="10-4410")

    customers_run = ok(as_("office").post("/workshop/integration/export/customers"), 201)
    parts_run = ok(as_("office").post("/workshop/integration/export/parts"), 201)

    assert customers_run["file_name"].startswith("kunder-") and customers_run["file_name"].endswith(".csv")
    file = as_("office").get(f"/workshop/integration/runs/{customers_run['id']}/file")
    assert file.headers["content-type"] == "text/csv; charset=windows-1252"
    [row] = read_csv(file.content)
    assert (row["Kundnr"], row["Namn"], row["Timpris"], row["Rabatt"]) == ("K100", "Åkesson Gräv AB", "850,00", "0,00")
    part_rows = read_csv(as_("office").get(f"/workshop/integration/runs/{parts_run['id']}/file").content)
    assert [(row["Artikelnr"], row["Pris"]) for row in part_rows] == [("10-4410", "1450,50")]
    assert [run["entity"] for run in ok(as_("office").get("/workshop/integration/runs"))] == ["parts", "customers"]
    assert len(audit(as_, "integration.exported")) == 2


def _invoiced_order(as_, users, office="office"):
    customer, machine = make_machine(as_)
    disc = make_part(as_, stock=5, price="1450.00", number="10-4410")
    order = finished_job(as_, users, part=disc, quantity=2, machine_id=machine["id"])
    ok(as_(office).post(f"/workshop/work-orders/{order['id']}/charges", json={"kind": "travel_time", "quantity": 1}),
       201)
    ok(as_(office).post(f"/workshop/work-orders/{order['id']}/invoiced"))
    return customer, order


def test_invoice_bases_are_exported_once(shop):
    _, users, as_ = shop
    customer, order = _invoiced_order(as_, users)

    refused = as_("office").post("/workshop/integration/export/invoices")
    assert refused.status_code == 409 and "invoicing date" in refused.json()["detail"]

    ok(save(as_, start="2000-01-01"))
    pending = ok(as_("office").get("/workshop/integration/invoices/pending"))
    assert [(item["order_number"], item["problem"]) for item in pending["orders"]] == [
        (order["order_number"], "no_customer_number"),
    ]
    nothing = as_("office").post("/workshop/integration/export/invoices")
    assert nothing.status_code == 409 and nothing.json()["detail"] == "No invoiced orders are ready to export"

    ok(as_("office").patch(f"/workshop/customers/{customer['id']}", json={"customer_number": "K100"}))
    run = ok(as_("office").post("/workshop/integration/export/invoices"), 201)

    assert run["summary"]["orders"] == 1 and run["order_numbers"] == [order["order_number"]]
    lines = read_csv(as_("office").get(f"/workshop/integration/runs/{run['id']}/file").content)
    assert [(line["Radnr"], line["Artikelnr"], line["Antal"], line["Apris"], line["Belopp"]) for line in lines] == [
        ("1", "ARB", "1", "895,00", "895,00"),
        ("2", "RES", "1", "895,00", "895,00"),
        ("3", "10-4410", "2", "1450,00", "2900,00"),
    ]
    assert {(line["Ordernr"], line["Kundnr"], line["Totalt"]) for line in lines} == {
        (order["order_number"], "K100", "5862,50"),
    }
    # Who, when and what kind of row, for whoever invoices it.
    facts = ok(as_("office").get(f"/workshop/work-orders/{order['id']}"))["invoice_facts"]
    assert facts["technicians"] and facts["work_from"]
    assert [line["Radtyp"] for line in lines] == ["Arbete", "Resor", "Material"]
    assert {(line["Arbetsdatum"], line["Tekniker"], line["Momssats"]) for line in lines} == {
        (facts["work_from"], ", ".join(facts["technicians"]), "25,00"),
    }
    assert ok(as_("office").get("/workshop/integration/invoices/pending"))["orders"] == []
    again = as_("office").post("/workshop/integration/export/invoices")
    assert again.status_code == 409


def test_orders_invoiced_before_the_start_date_are_never_exported(shop):
    _, users, as_ = shop
    customer, _ = _invoiced_order(as_, users)
    ok(as_("office").patch(f"/workshop/customers/{customer['id']}", json={"customer_number": "K100"}))
    ok(save(as_, start="2999-01-01"))

    assert ok(as_("office").get("/workshop/integration/invoices/pending"))["orders"] == []
    assert as_("office").post("/workshop/integration/export/invoices").status_code == 409


def test_an_export_is_made_again_with_new_settings(shop):
    _, users, as_ = shop
    customer, order = _invoiced_order(as_, users)
    ok(as_("office").patch(f"/workshop/customers/{customer['id']}", json={"customer_number": "K100"}))
    ok(save(as_, start="2000-01-01"))
    first = ok(as_("office").post("/workshop/integration/export/invoices"), 201)
    ok(save(as_, start="2000-01-01", file_format="xml", encoding="utf-8"))

    again = ok(as_("office").post(f"/workshop/integration/runs/{first['id']}/repeat"), 201)

    assert again["repeat_of"] == first["id"] and again["order_numbers"] == [order["order_number"]]
    xml = as_("office").get(f"/workshop/integration/runs/{again['id']}/file")
    assert xml.headers["content-type"] == "application/xml; charset=utf-8"
    body = xml.content.decode()
    assert body.startswith("<?xml") and "<Ordrar><Order><Ordernr>" in body
    assert "<Rader><Rad><Radnr>1</Radnr><Radtyp>Arbete</Radtyp><Artikelnr>ARB</Artikelnr>" in body
    # The first file is kept as it was.
    assert as_("office").get(f"/workshop/integration/runs/{first['id']}/file").content.startswith(b"Ordernr;")
    not_invoices = ok(as_("office").post("/workshop/integration/export/parts"), 201)
    assert as_("office").post(f"/workshop/integration/runs/{not_invoices['id']}/repeat").status_code == 409


def test_an_import_has_no_file_to_download(shop):
    _, _, as_ = shop
    run = ok(upload(as_, "customers", customers_csv("K1;Kund AB;;;;;;;")), 201)

    assert run["has_file"] is False
    assert as_("office").get(f"/workshop/integration/runs/{run['id']}/file").status_code == 404


# -------------------------
# Migration
# -------------------------

def test_the_migration_removes_the_integration_and_comes_back(shop):
    _, _, as_ = shop
    ok(as_("office").post("/workshop/customers", json={"name": "Kund AB", "customer_number": "K1"}), 201)
    ok(save(as_))
    ok(as_("office").post("/workshop/integration/export/customers"), 201)

    with test_engine.connect() as connection:
        outer = connection.begin()
        try:
            command.downgrade(alembic_config(connection), "f2b8d4c6a1e3")
            gone = connection.execute(text("SELECT to_regclass('integration_runs')")).scalar()
            kept = connection.execute(text("SELECT count(*) FROM customers")).scalar()
            command.upgrade(alembic_config(connection), "head")
            counts = connection.execute(text(
                "SELECT (SELECT count(*) FROM integration_runs), (SELECT count(*) FROM integration_settings),"
                " (SELECT count(*) FROM customers WHERE customer_number IS NOT NULL)"
            )).one()
        finally:
            outer.rollback()

    assert gone is None and kept == 1
    assert tuple(counts) == (0, 0, 0)


def test_the_migration_stops_if_the_tables_exist(shop):
    with test_engine.connect() as connection:
        outer = connection.begin()
        try:
            command.downgrade(alembic_config(connection), "f2b8d4c6a1e3")
            connection.execute(text("CREATE TABLE integration_settings (tenant_id uuid)"))
            with pytest.raises(RuntimeError, match="integration_settings already exists"):
                command.upgrade(alembic_config(connection), "head")
        finally:
            outer.rollback()


def test_the_customer_number_key_ignores_case_and_spaces(shop):
    tenant_id, _, _ = shop
    with TestingSessionLocal() as db:
        db.add(CustomerDB(tenant_id=tenant_id, name="A", customer_number="ab-1"))
        db.commit()
        key = db.scalar(select(CustomerDB.customer_number_key).where(CustomerDB.tenant_id == tenant_id))
    assert key == "AB-1"


def test_a_text_over_several_lines_is_one_line_in_a_csv_file():
    from app.workshop.integration.files import ColumnMap, write_csv

    config = default_config()
    columns = [ColumnMap(field="work_text", column="Arbetsbeskrivning")]
    output = write_csv([{"work_text": "Bytt olja.\r\n\r\nKontrollerat läckage.\n"}], columns, config)

    assert output.content.decode("windows-1252").splitlines() == [
        "Arbetsbeskrivning", "Bytt olja. / Kontrollerat läckage.",
    ]


def test_the_person_name_of_an_address():
    from app.workshop.billing import person_name

    assert person_name("patrik@demo.se") == "Patrik"
    assert person_name("anna.berg@verkstad.se") == "Anna Berg"
    assert person_name("tekniker2@verkstad.se") == "tekniker2@verkstad.se"


def test_the_customers_reference_goes_with_the_exported_invoice_basis(shop):
    _, users, as_ = shop
    customer, machine = make_machine(as_)
    disc = make_part(as_, stock=5, price="1450.00", number="10-4410")
    order = finished_job(as_, users, part=disc, quantity=1, machine_id=machine["id"])
    ok(as_("office").patch(f"/workshop/work-orders/{order['id']}", json={"customer_reference": "  Inköp 4471 / Eva  "}))
    ok(as_("office").post(f"/workshop/work-orders/{order['id']}/invoiced"))
    ok(as_("office").patch(f"/workshop/customers/{customer['id']}", json={"customer_number": "K100"}))
    ok(save(as_, start="2000-01-01"))

    run = ok(as_("office").post("/workshop/integration/export/invoices"), 201)
    lines = read_csv(as_("office").get(f"/workshop/integration/runs/{run['id']}/file").content)
    assert {line["ErReferens"] for line in lines} == {"Inköp 4471 / Eva"}
    # Invoiced: the reference is locked with the rest of the order.
    locked = as_("office").patch(f"/workshop/work-orders/{order['id']}", json={"customer_reference": "Annan"})
    assert locked.status_code == 409
