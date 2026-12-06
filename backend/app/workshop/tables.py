"""Tables written as CSV or Excel files.

CSV is written the way Excel opens it in Sweden: semicolon between
fields, decimal comma, UTF-8 with a byte order mark and CRLF line ends.
Excel files (.xlsx) get one sheet per table, numbers as numbers with a
format, a bold frozen header row, a filter and a total row where a
table asks for one.

Text that starts like a formula (=, +, -, @) is written so that Excel
shows it as text and never runs it (CSV injection).
"""

import csv
import io

from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal
from typing import Literal
from zoneinfo import ZoneInfo

from openpyxl import Workbook
from openpyxl.styles import Font
from openpyxl.utils import get_column_letter

from app.core.config import settings


Kind = Literal["text", "quantity", "money", "percent", "date", "datetime", "yes_no"]

FORMULA_START = ("=", "+", "-", "@", "\t", "\r")

EXCEL_FORMATS = {
    "quantity": "0.###",
    "money": "#,##0.00",
    "percent": "0.##",
    "date": "yyyy-mm-dd",
    "datetime": "yyyy-mm-dd hh:mm",
}

CSV_MEDIA_TYPE = "text/csv; charset=utf-8"
XLSX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


@dataclass
class Column:
    title: str
    kind: Kind = "text"
    # Excel column width in characters.
    width: int = 14
    # A total row sums this column (Excel only).
    total: bool = False


@dataclass
class Table:
    # The sheet's name in Excel (at most 31 characters).
    name: str
    columns: list[Column]
    rows: list[list] = field(default_factory=list)


def local(value: datetime) -> datetime:
    """A stored time in the workshop's time zone, without the zone (Excel
    has none)."""
    return value.astimezone(ZoneInfo(settings.WORKSHOP_TIMEZONE)).replace(tzinfo=None)


def safe_text(value: str) -> str:
    """Text that would start a formula gets a leading apostrophe, which
    spreadsheet programs show as text."""
    return f"'{value}" if value.startswith(FORMULA_START) else value


def _number_text(value: Decimal | int | float, kind: Kind) -> str:
    number = Decimal(str(value))
    if kind == "money":
        text = f"{number:.2f}"
    else:
        text = format(number.normalize(), "f") if number != 0 else "0"
    return text.replace(".", ",")


def _csv_value(value, kind: Kind) -> str:
    if value is None:
        return ""
    if kind == "yes_no":
        return "Ja" if value else "Nej"
    if kind in ("quantity", "money", "percent"):
        return _number_text(value, kind)
    if kind == "datetime" and isinstance(value, datetime):
        return local(value).strftime("%Y-%m-%d %H:%M")
    if kind == "date" and isinstance(value, date):
        return value.isoformat()
    return safe_text(str(value))


def to_csv(table: Table) -> bytes:
    """One table: a header row and the rows, no total row (the file is
    data to read in)."""
    buffer = io.StringIO()
    writer = csv.writer(buffer, delimiter=";", lineterminator="\r\n", quoting=csv.QUOTE_MINIMAL)
    writer.writerow([column.title for column in table.columns])
    for row in table.rows:
        writer.writerow([_csv_value(value, column.kind) for value, column in zip(row, table.columns, strict=True)])
    return ("﻿" + buffer.getvalue()).encode("utf-8")


def _excel_value(value, kind: Kind):
    if value is None:
        return None
    if kind == "yes_no":
        return "Ja" if value else "Nej"
    if kind in ("quantity", "money", "percent"):
        return float(value) if kind == "money" else float(Decimal(str(value)))
    if kind == "datetime" and isinstance(value, datetime):
        return local(value)
    return value if kind == "date" and isinstance(value, date) else str(value)


def to_xlsx(tables: list[Table], info: list[tuple[str, object]] | None = None) -> bytes:
    """The tables as sheets, in order, and an "Info" sheet first with the
    given label and value pairs."""
    workbook = Workbook()
    workbook.remove(workbook.active)
    bold = Font(bold=True)
    if info:
        sheet = workbook.create_sheet("Info")
        for label, value in info:
            if isinstance(value, datetime):
                value = local(value)
            sheet.append([label, None])
            label_cell = sheet.cell(row=sheet.max_row, column=1)
            label_cell.font = bold
            value_cell = sheet.cell(row=sheet.max_row, column=2)
            _set(value_cell, value)
            if isinstance(value, datetime):
                value_cell.number_format = EXCEL_FORMATS["datetime"]
            elif isinstance(value, Decimal):
                value_cell.value = float(value)
                value_cell.number_format = EXCEL_FORMATS["money"]
        sheet.column_dimensions["A"].width = 28
        sheet.column_dimensions["B"].width = 60
    for table in tables:
        sheet = workbook.create_sheet(table.name[:31])
        sheet.append([column.title for column in table.columns])
        for cell in sheet[1]:
            cell.font = bold
        for row in table.rows:
            sheet.append([None] * len(table.columns))
            for index, (value, column) in enumerate(zip(row, table.columns, strict=True), start=1):
                cell = sheet.cell(row=sheet.max_row, column=index)
                _set(cell, _excel_value(value, column.kind))
                if column.kind in EXCEL_FORMATS:
                    cell.number_format = EXCEL_FORMATS[column.kind]
        last = sheet.max_row
        for index, column in enumerate(table.columns, start=1):
            sheet.column_dimensions[get_column_letter(index)].width = column.width
        sheet.freeze_panes = "A2"
        sheet.auto_filter.ref = f"A1:{get_column_letter(len(table.columns))}{last}"
        if table.rows and any(column.total for column in table.columns):
            total_row = last + 1
            sheet.cell(row=total_row, column=1, value="Summa").font = bold
            for index, column in enumerate(table.columns, start=1):
                if column.total:
                    letter = get_column_letter(index)
                    cell = sheet.cell(row=total_row, column=index, value=f"=SUBTOTAL(109,{letter}2:{letter}{last})")
                    cell.font = bold
                    cell.number_format = EXCEL_FORMATS.get(column.kind, "General")
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def _set(cell, value) -> None:
    """Text is always stored as text, never read as a formula."""
    cell.value = value
    if isinstance(value, str):
        cell.data_type = "s"
