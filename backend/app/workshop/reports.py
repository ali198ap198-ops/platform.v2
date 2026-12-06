"""Reports to read in Excel: the stock value list and the report of a
stock count. Written as CSV or Excel by tables.py."""

import uuid

from decimal import Decimal

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.security.models import UserDB
from app.tenants.db_models import TenantDB
from app.workshop import billing, tables
from app.workshop.common import now
from app.workshop.locations_service import path_names
from app.workshop.models import PartDB, StockBalanceDB, StockLocationDB
from app.workshop.stock_count_service import stock_count_service
from app.workshop.tables import CSV_MEDIA_TYPE, XLSX_MEDIA_TYPE, Column, Table, to_csv, to_xlsx


TRACKING_TEXT = {"none": "Ingen", "batch": "Batchnummer", "serial": "Serienummer"}
COUNT_KIND_TEXT = {"full": "Hel inventering", "rolling": "Rullande inventering", "flagged": "Flaggade artiklar"}
COUNT_STATUS_TEXT = {"counting": "Räknas", "review": "Granskas", "approved": "Godkänd", "cancelled": "Avbruten"}
COUNT_REASON_TEXT = {
    "damaged": "Skadad", "expired": "Utgånget datum", "shrinkage": "Svinn", "misplaced": "Fel plats",
    "registration_error": "Registreringsfel", "found": "Hittad", "other": "Annat",
}
RESOLUTION_TEXT = {"linked": "Kopplad till artikel", "dismissed": "Avfärdad"}


def _value(quantity: Decimal, price: Decimal | None) -> Decimal | None:
    return billing.money(quantity * price) if price is not None else None


def tenant_name(db: Session, tenant_id: uuid.UUID) -> str:
    return db.scalar(select(TenantDB.name).where(TenantDB.id == tenant_id)) or ""


# -------------------------
# Stock value
# -------------------------

def stock_value(db: Session, tenant_id: uuid.UUID) -> dict:
    """Every balance that is not zero (or is flagged for a count), valued
    at the part's purchase price and its sales price as they are now;
    and the same per part."""
    rows = db.execute(
        select(StockBalanceDB, PartDB)
        .join(PartDB, (PartDB.id == StockBalanceDB.part_id) & (PartDB.tenant_id == StockBalanceDB.tenant_id))
        .where(
            StockBalanceDB.tenant_id == tenant_id,
            or_(StockBalanceDB.quantity != 0, StockBalanceDB.needs_count.is_(True)),
        )
    ).all()
    locations = list(db.scalars(select(StockLocationDB).where(StockLocationDB.tenant_id == tenant_id)))
    paths = path_names(locations)
    codes = {location.id: location.code for location in locations}

    by_location = []
    per_part: dict[uuid.UUID, dict] = {}
    for balance, part in rows:
        purchase = _value(balance.quantity, part.purchase_price)
        sales = _value(balance.quantity, part.unit_price)
        by_location.append({
            "article_number": part.article_number, "name": part.name, "unit": part.unit,
            "location_code": codes.get(balance.location_id, ""), "location": paths.get(balance.location_id, ""),
            "quantity": balance.quantity, "purchase_price": part.purchase_price, "purchase_value": purchase,
            "unit_price": part.unit_price, "sales_value": sales, "needs_count": balance.needs_count,
            "tracking": part.tracking,
        })
        total = per_part.setdefault(part.id, {
            "article_number": part.article_number, "name": part.name, "unit": part.unit,
            "quantity": Decimal("0"), "purchase_price": part.purchase_price, "unit_price": part.unit_price,
            "locations": 0, "needs_count": False,
        })
        total["quantity"] += balance.quantity
        total["locations"] += 1
        total["needs_count"] = total["needs_count"] or balance.needs_count
    for total in per_part.values():
        total["purchase_value"] = _value(total["quantity"], total["purchase_price"])
        total["sales_value"] = _value(total["quantity"], total["unit_price"])

    by_location.sort(key=lambda row: (row["article_number"].upper(), row["location"]))
    parts = sorted(per_part.values(), key=lambda row: row["article_number"].upper())
    return {
        "company": tenant_name(db, tenant_id),
        "created_at": now(),
        "by_location": by_location,
        "parts": parts,
        "purchase_value": sum((row["purchase_value"] or Decimal("0") for row in parts), Decimal("0.00")),
        "sales_value": sum((row["sales_value"] or Decimal("0") for row in parts), Decimal("0.00")),
        "without_purchase_price": sum(1 for row in parts if row["purchase_price"] is None),
        "negative": sum(1 for row in by_location if row["quantity"] < 0),
    }


STOCK_VALUE_COLUMNS = [
    Column("Artikelnummer", width=16),
    Column("Benämning", width=32),
    Column("Enhet", width=7),
    Column("Plats", width=12),
    Column("Platsens väg", width=36),
    Column("Saldo", "quantity", width=10),
    Column("Inköpspris", "money", width=12),
    Column("Lagervärde inköp", "money", width=16, total=True),
    Column("Försäljningspris", "money", width=15),
    Column("Värde försäljning", "money", width=16, total=True),
    Column("Flaggad för inventering", "yes_no", width=12),
    Column("Spårning", width=14),
]

PART_VALUE_COLUMNS = [
    Column("Artikelnummer", width=16),
    Column("Benämning", width=32),
    Column("Enhet", width=7),
    Column("Saldo totalt", "quantity", width=12),
    Column("Antal platser", "quantity", width=12),
    Column("Inköpspris", "money", width=12),
    Column("Lagervärde inköp", "money", width=16, total=True),
    Column("Försäljningspris", "money", width=15),
    Column("Värde försäljning", "money", width=16, total=True),
    Column("Flaggad för inventering", "yes_no", width=12),
]


def stock_value_tables(report: dict) -> tuple[Table, Table]:
    by_location = Table("Per plats", STOCK_VALUE_COLUMNS, [
        [row["article_number"], row["name"], row["unit"], row["location_code"], row["location"],
         row["quantity"], row["purchase_price"], row["purchase_value"], row["unit_price"],
         row["sales_value"], row["needs_count"], TRACKING_TEXT.get(row["tracking"], row["tracking"])]
        for row in report["by_location"]
    ])
    parts = Table("Per artikel", PART_VALUE_COLUMNS, [
        [row["article_number"], row["name"], row["unit"], row["quantity"], row["locations"],
         row["purchase_price"], row["purchase_value"], row["unit_price"], row["sales_value"],
         row["needs_count"]]
        for row in report["parts"]
    ])
    return by_location, parts


def stock_value_info(report: dict) -> list[tuple[str, object]]:
    return [
        ("Rapport", "Lagervärdeslista"),
        ("Företag", report["company"]),
        ("Skapad", report["created_at"]),
        ("Värdering", "Saldo nu gånger artikelns nuvarande inköpspris, exklusive moms"),
        ("Lagervärde inköp", report["purchase_value"]),
        ("Värde till försäljningspris", report["sales_value"]),
        ("Artiklar utan inköpspris (ej värderade)", report["without_purchase_price"]),
        ("Saldon under noll", report["negative"]),
    ]


# -------------------------
# Stock count report
# -------------------------

COUNT_COLUMNS = [
    Column("Plats", width=12),
    Column("Artikelnummer", width=16),
    Column("Benämning", width=32),
    Column("Enhet", width=7),
    Column("Batch eller serienummer", width=18),
    Column("Bäst före", "date", width=12),
    Column("Systemsaldo", "quantity", width=12),
    Column("Räknat", "quantity", width=10),
    Column("Differens", "quantity", width=10),
    Column("Inköpspris", "money", width=12),
    Column("Värde differens", "money", width=15, total=True),
    Column("Orsak", width=16),
    Column("Notering", width=30),
    Column("Räknat av", width=28),
    Column("Senast räknad", "datetime", width=17),
]

UNKNOWN_COLUMNS = [
    Column("Plats", width=12),
    Column("Beskrivning", width=40),
    Column("Kod", width=16),
    Column("Antal", "quantity", width=10),
    Column("Registrerad av", width=28),
    Column("Registrerad", "datetime", width=17),
    Column("Beslut", width=20),
    Column("Kommentar", width=30),
]


def count_report(db: Session, tenant_id: uuid.UUID, count_id: uuid.UUID, user_id: uuid.UUID,
                 can_approve: bool) -> dict:
    """The count as the user may see it: during a blind count the counters
    see no system stock, the same as in the app."""
    count = stock_count_service.get_count(db, tenant_id, count_id, user_id, can_approve)
    return {**count, "company": tenant_name(db, tenant_id), "report_created_at": now()}


def _current_entries(line: dict) -> list[dict]:
    return [entry for entry in line["entries"] if entry["round"] == line["round"]]


def count_tables(report: dict) -> tuple[Table, Table]:
    rows = []
    for line in report["lines"]:
        entries = _current_entries(line)
        counters = sorted({entry["user_email"] for entry in entries if entry["user_email"]})
        rows.append([
            line["location_code"], line["article_number"], line["part_name"], line["unit"],
            line["lot_number"], line["lot_best_before"], line["expected"], line["counted"],
            line["difference"], line["purchase_price"], line["difference_value"],
            COUNT_REASON_TEXT.get(line["reason"], line["reason"]) if line["reason"] else None,
            line["note"], ", ".join(counters),
            max((entry["created_at"] for entry in entries), default=None),
        ])
    unknowns = [
        [
            unknown["location_code"], unknown["description"], unknown["code"], unknown["quantity"],
            unknown["user_email"], unknown["created_at"],
            RESOLUTION_TEXT.get(unknown["resolution"], "Öppen") if unknown["resolution"] else "Öppen",
            unknown["resolution_comment"],
        ]
        for unknown in report["unknowns"]
    ]
    return Table("Rader", COUNT_COLUMNS, rows), Table("Okända varor", UNKNOWN_COLUMNS, unknowns)


def count_info(report: dict, emails: dict[uuid.UUID, str]) -> list[tuple[str, object]]:
    def who(user_id) -> str:
        return emails.get(user_id, "") if user_id else ""

    info: list[tuple[str, object]] = [
        ("Rapport", "Inventeringsrapport"),
        ("Företag", report["company"]),
        ("Inventering", report["name"]),
        ("Typ", COUNT_KIND_TEXT.get(report["kind"], report["kind"])),
        ("Blind räkning", "Ja" if report["blind"] else "Nej"),
        ("Status", COUNT_STATUS_TEXT.get(report["status"], report["status"])),
        ("Startad", report["created_at"]),
        ("Startad av", who(report["created_by"])),
    ]
    for label, at, by in (
        ("Skickad till granskning", "submitted_at", "submitted_by"),
        ("Godkänd", "approved_at", "approved_by"),
        ("Avbruten", "cancelled_at", "cancelled_by"),
    ):
        if report[at] is not None:
            info += [(label, report[at]), (f"{label} av", who(report[by]))]
    info += [
        ("Rader", report["line_count"]),
        ("Räknade rader", report["counted_count"]),
        ("Okända varor utan beslut", report["open_unknown_count"]),
    ]
    if report["shows_expected"]:
        info.append(("Värde differenser (inköpspris)", report["difference_value"]))
    else:
        info.append(("Systemsaldo", "Visas inte under en blind räkning"))
    info.append(("Rapporten skapad", report["report_created_at"]))
    return info


def _emails(db: Session, user_ids: set[uuid.UUID]) -> dict[uuid.UUID, str]:
    if not user_ids:
        return {}
    return dict(db.execute(select(UserDB.id, UserDB.email).where(UserDB.id.in_(user_ids))).all())


# -------------------------
# Files
# -------------------------

def stock_value_file(db: Session, tenant_id: uuid.UUID, file_format: str) -> tuple[bytes, str, str]:
    """The stock value list as CSV (one row per part and location) or
    Excel (an info sheet, per location and per part, with totals):
    content, media type and file name."""
    report = stock_value(db, tenant_id)
    by_location, per_part = stock_value_tables(report)
    stamp = tables.local(report["created_at"]).strftime("%Y-%m-%d")
    if file_format == "csv":
        return to_csv(by_location), CSV_MEDIA_TYPE, f"lagervarde-{stamp}.csv"
    content = to_xlsx([by_location, per_part], stock_value_info(report))
    return content, XLSX_MEDIA_TYPE, f"lagervarde-{stamp}.xlsx"


def count_file(db: Session, tenant_id: uuid.UUID, count_id: uuid.UUID, user_id: uuid.UUID,
               can_approve: bool, file_format: str) -> tuple[bytes, str, str]:
    """The report of a stock count as CSV (its lines) or Excel (an info
    sheet, the lines with a total and the unknown goods)."""
    report = count_report(db, tenant_id, count_id, user_id, can_approve)
    lines, unknowns = count_tables(report)
    name = f"inventering-{file_name(report['name'])}"
    if file_format == "csv":
        return to_csv(lines), CSV_MEDIA_TYPE, f"{name}.csv"
    people = {
        user_id
        for user_id in (report["created_by"], report["submitted_by"], report["approved_by"], report["cancelled_by"])
        if user_id is not None
    }
    content = to_xlsx([lines, unknowns], count_info(report, _emails(db, people)))
    return content, XLSX_MEDIA_TYPE, f"{name}.xlsx"


def file_name(text: str) -> str:
    """A file name from a name the user gave: letters, digits and dashes."""
    kept = "".join(char if char.isalnum() else "-" for char in text.strip())
    while "--" in kept:
        kept = kept.replace("--", "-")
    return kept.strip("-") or "rapport"

