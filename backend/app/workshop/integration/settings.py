"""The company's settings for the files to and from the ERP: the format
and which column or element holds which field.

Stored as JSON in integration_settings.config and checked here every time
they are read or saved, so a stored mapping that no longer fits the code
is refused rather than used.
"""

import re

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field as PydanticField, StringConstraints, model_validator

from app.workshop.integration.fields import FIELDS, Field


Encoding = Literal["utf-8", "windows-1252", "iso-8859-1"]
Delimiter = Literal[";", ",", "tab", "|"]
DateFormat = Literal["YYYY-MM-DD", "YYYYMMDD"]

DELIMITERS = {";": ";", ",": ",", "tab": "\t", "|": "|"}
DATE_FORMATS = {"YYYY-MM-DD": "%Y-%m-%d", "YYYYMMDD": "%Y%m%d"}

# An XML name: a letter or underscore, then letters, digits, "_", "-" or
# "."; no prefix (namespaces are not used) and nothing starting with "xml".
_XML_NAME = re.compile(r"^[^\W\d][\w.-]*$")
XmlName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
Column = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
ArticleCode = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
UnitName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=10)]


def _xml_name(value: str) -> str:
    if not _XML_NAME.match(value) or value.lower().startswith("xml"):
        raise ValueError(f"{value!r} is not a valid XML element name")
    return value


class ColumnMap(BaseModel):
    """One field in one column (CSV, by header or by position from 1) or
    element (XML)."""

    model_config = ConfigDict(extra="forbid")

    field: str
    column: Column


class EntityMapping(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # In the order of the columns in an exported CSV file.
    columns: list[ColumnMap] = PydanticField(min_length=1, max_length=40)
    xml_root: XmlName
    xml_record: XmlName


class InvoiceMapping(BaseModel):
    model_config = ConfigDict(extra="forbid")

    order_columns: list[ColumnMap] = PydanticField(min_length=1, max_length=40)
    line_columns: list[ColumnMap] = PydanticField(min_length=1, max_length=40)
    xml_root: XmlName
    xml_order: XmlName
    xml_lines: XmlName
    xml_line: XmlName
    # The ERP's article numbers for the rows that are not parts.
    labor_article: ArticleCode
    travel_article: ArticleCode
    callout_article: ArticleCode
    mileage_article: ArticleCode


class IntegrationConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    file_format: Literal["csv", "xml"] = "csv"
    # How files are written, and read when they have no byte order mark.
    encoding: Encoding = "windows-1252"
    delimiter: Delimiter = ";"
    decimal_separator: Literal[",", "."] = ","
    date_format: DateFormat = "YYYY-MM-DD"
    # CSV: the first row names the columns. Without it, columns are named
    # by their position, from 1.
    has_header: bool = True
    # New parts in these units are kept in decimals (2,5 l); others in
    # whole units.
    decimal_units: list[UnitName] = PydanticField(default_factory=lambda: ["l", "m", "kg"], max_length=20)
    customers: EntityMapping
    parts: EntityMapping
    invoices: InvoiceMapping
    # The ERP's stock balances, for comparison only. Settings saved before
    # it existed get the default.
    stock: EntityMapping = PydanticField(default_factory=lambda: default_stock_mapping())

    @model_validator(mode="after")
    def check_mappings(self):
        _check(self, "customers", self.customers.columns)
        _check(self, "parts", self.parts.columns)
        _check(self, "stock", self.stock.columns)
        _check(self, "invoice_orders", self.invoices.order_columns)
        _check(self, "invoice_lines", self.invoices.line_columns)
        if self.file_format == "csv":
            # A CSV file is flat: the order's columns and the rows' columns
            # are one line, so no two of them may share a column.
            columns = [item.column.upper() for item in self.invoices.order_columns + self.invoices.line_columns]
            if len(set(columns)) != len(columns):
                raise ValueError("invoices: an order field and a row field have the same column")
        for name in (self.customers.xml_root, self.customers.xml_record, self.parts.xml_root,
                     self.parts.xml_record, self.stock.xml_root, self.stock.xml_record, self.invoices.xml_root, self.invoices.xml_order,
                     self.invoices.xml_lines, self.invoices.xml_line):
            _xml_name(name)
        self.decimal_units = sorted({unit.lower() for unit in self.decimal_units})
        return self


def _check(config: IntegrationConfig, entity: str, columns: list[ColumnMap]) -> None:
    known: dict[str, Field] = {field.name: field for field in FIELDS[entity]}
    seen_fields: set[str] = set()
    seen_columns: set[str] = set()
    for item in columns:
        if item.field not in known:
            raise ValueError(f"{entity}: unknown field {item.field!r}")
        if item.field in seen_fields:
            raise ValueError(f"{entity}: the field {item.field!r} is mapped twice")
        seen_fields.add(item.field)
        column = item.column.upper()
        if column in seen_columns:
            raise ValueError(f"{entity}: two fields have the column {item.column!r}")
        seen_columns.add(column)
        if config.has_header:
            if any(char in item.column for char in ('"', "\r", "\n", DELIMITERS[config.delimiter])):
                raise ValueError(f"{entity}: the column {item.column!r} holds a quote, line break or delimiter")
        elif not (item.column.isdigit() and 1 <= int(item.column) <= 200):
            raise ValueError(f"{entity}: without a header row a column is its position, 1 to 200")
        if config.file_format == "xml":
            _xml_name(item.column)
    for field in known.values():
        if (field.key or field.required) and field.name not in seen_fields:
            raise ValueError(f"{entity}: the field {field.name!r} must be mapped")


def _columns(pairs: list[tuple[str, str]]) -> list[ColumnMap]:
    return [ColumnMap(field=field, column=column) for field, column in pairs]


def default_stock_mapping() -> EntityMapping:
    return EntityMapping(columns=_columns([("article_number", "Artikelnr"), ("quantity", "Saldo")]),
                         xml_root="Saldon", xml_record="Saldo")


def default_config() -> IntegrationConfig:
    """A starting point with Swedish column names. Pyramid's own names are
    set by the company once its import format is known."""
    return IntegrationConfig(
        customers=EntityMapping(
            columns=_columns([
                ("customer_number", "Kundnr"), ("name", "Namn"), ("org_number", "Orgnr"),
                ("address", "Adress"), ("phone", "Telefon"), ("email", "Epost"),
                ("hourly_rate", "Timpris"), ("parts_discount_percent", "Rabatt"), ("terms", "Villkor"),
            ]),
            xml_root="Kunder", xml_record="Kund",
        ),
        parts=EntityMapping(
            columns=_columns([
                ("article_number", "Artikelnr"), ("name", "Benamning"), ("description", "Beskrivning"),
                ("unit", "Enhet"), ("unit_price", "Pris"), ("purchase_price", "Inpris"),
            ]),
            xml_root="Artiklar", xml_record="Artikel",
        ),
        invoices=InvoiceMapping(
            order_columns=_columns([
                ("order_number", "Ordernr"), ("invoice_date", "Fakturadatum"), ("customer_number", "Kundnr"),
                ("customer_name", "Kundnamn"), ("org_number", "Orgnr"), ("address", "Adress"),
                ("terms", "Villkor"), ("customer_reference", "ErReferens"), ("work_from_date", "Arbetsdatum"), ("completed_date", "Klardatum"),
                ("technicians", "Tekniker"), ("machine", "Maskin"), ("registration_number", "Regnr"),
                ("order_text", "Bestallning"), ("work_text", "Arbetsbeskrivning"), ("net_amount", "Netto"),
                ("vat_percent", "Momssats"), ("vat_amount", "Moms"), ("total_amount", "Totalt"),
            ]),
            line_columns=_columns([
                ("line_number", "Radnr"), ("line_type", "Radtyp"), ("article_number", "Artikelnr"),
                ("description", "Benamning"),
                ("quantity", "Antal"), ("unit", "Enhet"), ("unit_price", "Apris"),
                ("discount_percent", "Rabatt"), ("amount", "Belopp"),
            ]),
            xml_root="Ordrar", xml_order="Order", xml_lines="Rader", xml_line="Rad",
            labor_article="ARB", travel_article="RES", callout_article="FRAM", mileage_article="MIL",
        ),
    )


# Ready-made starting points for the settings. None of them is the ERP's
# confirmed format: the office checks the column names against a file from
# its own system and saves. They differ in encoding and in the column names
# each system's exports commonly use.
PROFILE_NOTE = ("En startpunkt, inte ett bekräftat format: jämför kolumnnamnen med en exportfil från ert "
                "system innan ni sparar.")


def _renamed(config: IntegrationConfig, names: dict[str, dict[str, str]], **changes) -> IntegrationConfig:
    value = config.model_dump()
    value.update(changes)
    for entity, renames in names.items():
        for item in value[entity]["columns"]:
            item["column"] = renames.get(item["field"], item["column"])
    return IntegrationConfig.model_validate(value)


def profiles() -> list[dict]:
    base = default_config()
    winbas = _renamed(base, {
        "customers": {"customer_number": "Kundnummer", "name": "Kundnamn", "org_number": "Organisationsnummer",
                      "email": "E-post"},
        "parts": {"article_number": "Artikelnummer", "name": "Benämning", "unit_price": "Utpris",
                  "purchase_price": "Inpris"},
        "stock": {"article_number": "Artikelnummer", "quantity": "Lagersaldo"},
    })
    generic = _renamed(base, {
        "parts": {"name": "Benämning"},
    }, encoding="utf-8")
    return [
        {"key": "pyramid", "label": "Pyramid", "note": PROFILE_NOTE, "config": base},
        {"key": "winbas", "label": "Winbas", "note": PROFILE_NOTE, "config": winbas},
        {"key": "generic", "label": "Generisk CSV (UTF-8, semikolon, decimalkomma)",
         "note": "Fungerar med Excel: spara som CSV UTF-8 med semikolon.", "config": generic},
    ]
