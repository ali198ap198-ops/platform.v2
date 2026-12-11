"""Reports to read in Excel: the stock value list and the report of a
stock count. Written as CSV or Excel by tables.py."""

import uuid

from datetime import date, datetime, time, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

from fastapi import HTTPException, status
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.security.models import UserDB
from app.tenants.db_models import TenantDB
from app.workshop import billing, tables
from app.workshop.common import now
from app.workshop.locations_service import path_names
from app.core.config import settings
from app.workshop.models import (
    PartDB,
    PartWithdrawalDB,
    StockBalanceDB,
    StockLocationDB,
    StockLotDB,
    StockMovementDB,
    StockReceiptDB,
    WorkOrderDB,
)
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
# Stock movements (the ledger) for a period
# -------------------------

MOVEMENT_TEXT = {
    "opening_balance": "Ingående saldo", "receipt": "Inleverans", "withdrawal": "Uttag", "return": "Retur",
    "transfer_in": "Flytt in", "transfer_out": "Flytt ut", "count_adjustment": "Avstämning",
    "tracking_change": "Spårning ändrad", "stock_count": "Inventering",
}
MAX_PERIOD_DAYS = 366
PERIOD_TOO_LONG = f"The period can be at most {MAX_PERIOD_DAYS} days"
PERIOD_REVERSED = "The period ends before it starts"

MOVEMENT_COLUMNS = [
    Column("Tid", "datetime", width=17),
    Column("Händelse", width=16),
    Column("Artikelnummer", width=16),
    Column("Benämning", width=32),
    Column("Enhet", width=7),
    Column("Plats", width=12),
    Column("Batch/serienummer", width=18),
    Column("Antal", "quantity", width=10),
    Column("Saldo efter på platsen", "quantity", width=12),
    Column("Inköpspris nu", "money", width=12),
    Column("Värde (inköp)", "money", width=14, total=True),
    Column("Arbetsorder", width=12),
    Column("Referens", width=18),
    Column("Användare", width=26),
]


def _day_start(day: date) -> datetime:
    return datetime.combine(day, time.min, tzinfo=ZoneInfo(settings.WORKSHOP_TIMEZONE))


def movements_table(db: Session, tenant_id: uuid.UUID, date_from: date, date_to: date) -> Table:
    """Every change of stock from `date_from` to `date_to` (both included,
    the workshop's days), oldest first: the ledger as it is, so the file
    can be compared with any other system's."""
    if date_to < date_from:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, PERIOD_REVERSED)
    if (date_to - date_from).days >= MAX_PERIOD_DAYS:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, PERIOD_TOO_LONG)
    rows = db.execute(
        select(StockMovementDB, PartDB, StockLocationDB.code, StockLotDB.number, StockReceiptDB.reference,
               WorkOrderDB.order_number, UserDB.email)
        .join(PartDB, (PartDB.id == StockMovementDB.part_id) & (PartDB.tenant_id == StockMovementDB.tenant_id))
        .join(StockLocationDB, (StockLocationDB.id == StockMovementDB.location_id)
              & (StockLocationDB.tenant_id == StockMovementDB.tenant_id))
        .outerjoin(StockLotDB, (StockLotDB.id == StockMovementDB.lot_id) & (StockLotDB.tenant_id == StockMovementDB.tenant_id))
        .outerjoin(StockReceiptDB, (StockReceiptDB.id == StockMovementDB.receipt_id)
                   & (StockReceiptDB.tenant_id == StockMovementDB.tenant_id))
        .outerjoin(PartWithdrawalDB, (PartWithdrawalDB.id == StockMovementDB.withdrawal_id)
                   & (PartWithdrawalDB.tenant_id == StockMovementDB.tenant_id))
        .outerjoin(WorkOrderDB, (WorkOrderDB.id == PartWithdrawalDB.work_order_id)
                   & (WorkOrderDB.tenant_id == StockMovementDB.tenant_id))
        .outerjoin(UserDB, UserDB.id == StockMovementDB.user_id)
        .where(
            StockMovementDB.tenant_id == tenant_id,
            StockMovementDB.created_at >= _day_start(date_from),
            StockMovementDB.created_at < _day_start(date_to + timedelta(days=1)),
        )
        .order_by(StockMovementDB.sequence)
    ).all()
    return Table("Lagerhändelser", MOVEMENT_COLUMNS, [
        [movement.created_at, MOVEMENT_TEXT.get(movement.kind, movement.kind), part.article_number, part.name,
         part.unit, code, lot, movement.quantity, movement.balance_after, part.purchase_price,
         _value(movement.quantity, part.purchase_price), order_number, reference, email]
        for movement, part, code, lot, reference, order_number, email in rows
    ])


def movements_file(db: Session, tenant_id: uuid.UUID, date_from: date, date_to: date,
                   file_format: str) -> tuple[bytes, str, str]:
    table = movements_table(db, tenant_id, date_from, date_to)
    name = f"lagerhandelser-{date_from.isoformat()}-{date_to.isoformat()}"
    if file_format == "csv":
        return to_csv(table), CSV_MEDIA_TYPE, f"{name}.csv"
    info = [("Företag", tenant_name(db, tenant_id)), ("Från och med", date_from), ("Till och med", date_to),
            ("Rader", len(table.rows))]
    return to_xlsx([table], info), XLSX_MEDIA_TYPE, f"{name}.xlsx"


# -------------------------
# Slow movers: stock nobody has taken for a long time
# -------------------------

SLOW_COLUMNS = [
    Column("Artikelnummer", width=16),
    Column("Benämning", width=32),
    Column("Enhet", width=7),
    Column("Saldo", "quantity", width=10),
    Column("Senaste uttag", "date", width=14),
    Column("Senaste inleverans", "date", width=14),
    Column("Inköpspris", "money", width=12),
    Column("Lagervärde inköp", "money", width=16, total=True),
]


def slow_movers_table(db: Session, tenant_id: uuid.UUID, months: int) -> Table:
    """Parts in stock that nobody has taken out for `months` months (or
    ever), largest stock value first: candidates to return, sell off or
    stop keeping."""
    since = now() - timedelta(days=round(months * 30.44))
    stock = (
        select(StockBalanceDB.part_id, func.sum(StockBalanceDB.quantity).label("quantity"))
        .where(StockBalanceDB.tenant_id == tenant_id)
        .group_by(StockBalanceDB.part_id)
        .subquery()
    )
    last = (
        select(
            StockMovementDB.part_id,
            func.max(StockMovementDB.created_at).filter(StockMovementDB.kind == "withdrawal").label("taken"),
            func.max(StockMovementDB.created_at).filter(StockMovementDB.kind == "receipt").label("received"),
        )
        .where(StockMovementDB.tenant_id == tenant_id)
        .group_by(StockMovementDB.part_id)
        .subquery()
    )
    rows = db.execute(
        select(PartDB, stock.c.quantity, last.c.taken, last.c.received)
        .join(stock, stock.c.part_id == PartDB.id)
        .outerjoin(last, last.c.part_id == PartDB.id)
        .where(PartDB.tenant_id == tenant_id, stock.c.quantity > 0,
               or_(last.c.taken.is_(None), last.c.taken < since))
    ).all()
    def day(value: datetime | None) -> date | None:
        return tables.local(value).date() if value else None

    result = [
        [part.article_number, part.name, part.unit, quantity, day(taken), day(received), part.purchase_price,
         _value(quantity, part.purchase_price)]
        for part, quantity, taken, received in rows
    ]
    result.sort(key=lambda row: (-(row[7] or Decimal("0")), row[0].upper()))
    return Table("Utan uttag", SLOW_COLUMNS, result)


def slow_movers_file(db: Session, tenant_id: uuid.UUID, months: int, file_format: str) -> tuple[bytes, str, str]:
    table = slow_movers_table(db, tenant_id, months)
    name = f"utan-uttag-{months}-man-{tables.local(now()).strftime('%Y-%m-%d')}"
    if file_format == "csv":
        return to_csv(table), CSV_MEDIA_TYPE, f"{name}.csv"
    info = [("Företag", tenant_name(db, tenant_id)), ("Inget uttag på", f"{months} månader"),
            ("Artiklar", len(table.rows))]
    return to_xlsx([table], info), XLSX_MEDIA_TYPE, f"{name}.xlsx"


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

