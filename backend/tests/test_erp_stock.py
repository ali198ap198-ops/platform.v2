"""Affärssystemets lagersaldon (Pyramid, Winbas eller generisk CSV) läses in
för att jämföras med Fältkolls (huvudlager + servicebilar). Fältkolls egna
saldon ändras aldrig av filen, och realtidsavvikelserna visar diffen med
exakt antal och, för roller som ser priser, värde."""

import uuid

from decimal import Decimal

from sqlalchemy import func, select

from conftest import TestingSessionLocal

from app.workshop.models import StockBalanceDB

from test_billing import ok
from test_integration import save, shop  # noqa: F401 - pytest fixture
from test_jobs import make_order, make_part


def stock_csv(*rows: str, header="Artikelnr;Saldo", encoding="windows-1252") -> bytes:
    return ("\r\n".join([header, *rows]) + "\r\n").encode(encoding)


def upload_stock(as_, content: bytes, who="office"):
    return as_(who).post("/workshop/integration/import-stock",
                         files={"file": ("saldo.csv", content, "text/csv")})


def test_erp_balances_are_compared_never_applied(shop):
    _, _, as_ = shop
    part = make_part(as_, stock=5, price="100.00", number="BR-1")
    same = make_part(as_, stock=3, number="BR-2")
    # Two warehouses in the ERP for BR-1: added up to 7,5. ZZ-9 is unknown.
    run = ok(upload_stock(as_, stock_csv("BR-1;4,5", "BR-1;3", "BR-2;3", "ZZ-9;1")), 201)
    assert run["status"] == "succeeded", run
    assert run["summary"] == {"rows": 4, "articles": 3, "matched": 2, "unknown": 1, "errors": 0}

    compared = ok(as_("office").get("/workshop/integration/stock-comparison"))
    assert [(d["article_number"], Decimal(str(d["ours"])), Decimal(str(d["theirs"])), Decimal(str(d["diff"])))
            for d in compared["diffs"]] == [("BR-1", Decimal("5"), Decimal("7.5"), Decimal("-2.5"))]
    assert Decimal(str(compared["diffs"][0]["value"])) == Decimal("-250.00")
    assert compared["unknown"] == 1
    # Fältkoll's own balance is untouched.
    with TestingSessionLocal() as db:
        total = db.scalar(select(func.sum(StockBalanceDB.quantity)).where(
            StockBalanceDB.part_id == uuid.UUID(part["id"])))
    assert total == Decimal("5")
    assert same


def test_the_warehouse_sees_the_difference_without_value(shop):
    _, _, as_ = shop
    make_part(as_, stock=2, price="100.00", number="BR-1")
    ok(upload_stock(as_, stock_csv("BR-1;3")), 201)
    compared = ok(as_("lager").get("/workshop/integration/stock-comparison"))
    assert compared["diffs"][0]["value"] is None
    # Only the office reads files in.
    assert upload_stock(as_, stock_csv("BR-1;3"), who="lager").status_code == 403
    assert as_("tech").get("/workshop/integration/stock-comparison").status_code == 403


def test_live_deviations_use_the_erp_file(shop):
    _, _, as_ = shop
    make_part(as_, stock=2, price="100.00", number="BR-1")
    before = ok(as_("office").get("/assistant/briefing"))["live"]["stock"]
    assert before["erp"]["available"] is False
    ok(upload_stock(as_, stock_csv("BR-1;5")), 201)
    live = ok(as_("office").get("/assistant/briefing"))["live"]["stock"]
    assert live["erp"]["available"] is True and live["counts"]["erp_diffs"] == 1
    item = next(i for i in live["stock"]["items"] if i["kind"] == "erp_diff") if "stock" in live else \
        next(i for i in live["items"] if i["kind"] == "erp_diff")
    assert "Fältkoll 2, affärssystemet 5 (-3 st)" in item["text"] and "-300,00" in item["text"]
    tech = ok(as_("tech").get("/assistant/briefing"))["live"]["stock"]
    assert all("kr" not in i["text"] for i in tech["items"])


def test_utf8_without_bom_keeps_swedish_letters(shop):
    _, _, as_ = shop
    run = ok(as_("office").post(
        "/workshop/integration/import/customers",
        files={"file": ("k.csv", ("Kundnr;Namn;Orgnr;Adress;Telefon;Epost;Timpris;Rabatt;Villkor\r\n"
                                  "K1;Åkeri Öst AB;;Storgatan 1, Malmö;;;;;\r\n").encode("utf-8"), "text/csv")},
        data={"dry_run": "false"},
    ), 201)
    assert run["status"] == "succeeded", run
    names = [c["name"] for c in as_("admin").get("/workshop/customers").json()]
    assert "Åkeri Öst AB" in names


def test_a_broken_stock_file_is_refused_with_row_errors(shop):
    _, _, as_ = shop
    run = ok(upload_stock(as_, stock_csv("BR-1;fyra", ";2")), 201)
    assert run["status"] == "failed"
    assert {error["code"] for error in run["errors"]} >= {"required"}


def test_material_planned_on_open_orders_beyond_stock_is_flagged(shop):
    _, _, as_ = shop
    part = make_part(as_, stock=1, number="FIL-1")
    order = make_order(as_)
    ok(as_("office").put(f"/workshop/work-orders/{order['id']}/planned-parts",
                         json={"lines": [{"part_id": part["id"], "quantity": 4}]}))
    live = ok(as_("office").get("/assistant/briefing"))["live"]["stock"]
    item = next(i for i in live["items"] if i["kind"] == "booked_shortage")
    assert "4 st planerat på 1 öppna ordrar, 1 i lager (saknas 3)" in item["text"]
    assert save  # settings helper available for profile tests


def test_profiles_for_pyramid_winbas_and_generic_csv_are_valid_settings(shop):
    _, _, as_ = shop
    found = ok(as_("office").get("/workshop/integration/profiles"))
    assert [p["key"] for p in found] == ["pyramid", "winbas", "generic"]
    for profile in found:
        assert profile["note"]
        # Each one can be saved as it is.
        ok(as_("office").put("/workshop/integration/settings", json={"config": profile["config"]}))
    winbas = next(p for p in found if p["key"] == "winbas")["config"]
    assert winbas["delimiter"] == ";" and winbas["decimal_separator"] == ","
    assert {"field": "quantity", "column": "Lagersaldo"} in winbas["stock"]["columns"]
    assert as_("tech").get("/workshop/integration/profiles").status_code == 403


def test_a_winbas_file_in_windows_1252_reads_swedish_letters(shop):
    _, _, as_ = shop
    winbas = next(p for p in ok(as_("office").get("/workshop/integration/profiles")) if p["key"] == "winbas")
    ok(as_("office").put("/workshop/integration/settings", json={"config": winbas["config"]}))
    content = ("Artikelnummer;Benämning;Beskrivning;Enhet;Utpris;Inpris\r\n"
               "HY-1;Hydraulolja 46 fat;;l;42,50;30,00\r\n").encode("windows-1252")
    run = ok(as_("office").post("/workshop/integration/import/parts",
                                files={"file": ("w.csv", content, "text/csv")}, data={"dry_run": "false"}), 201)
    assert run["status"] == "succeeded", run
    assert any(p["name"] == "Hydraulolja 46 fat" for p in as_("admin").get("/workshop/parts").json())
