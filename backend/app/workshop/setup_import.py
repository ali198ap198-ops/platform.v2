"""Lägg upp lagret: a company's own lists read into Fältkoll in one go.

Parts (with opening balances), customers and machines from whatever file
the company has: an Excel workbook (.xlsx) or a CSV file with any common
delimiter and encoding, from Winbas, Pyramid or a list of its own. Nothing
is stored between the steps:

1. read: the file's columns, a few rows and a suggested column per field,
   from the names Swedish workshop systems commonly use.
2. check: what saving would do with the chosen columns (new, changed,
   unchanged, errors), without saving.
3. save: the same, saved. One bad row and nothing is saved.

Empty cells never clear a value. Opening balances are set only for new
articles, at the main store; an article that already exists keeps its
balance (a stock count changes it). Machines are linked to their owner by
customer number or name, and an owner that does not exist yet is created.
"""

import csv
import io
import re
import unicodedata
import uuid
import zipfile

from collections import Counter, defaultdict
from dataclasses import dataclass
from decimal import Decimal
from datetime import date, datetime

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session

from app.audit.service import AuditAction, record
from app.workshop import ledger
from app.workshop.common import CONCURRENCY_SQLSTATES, conflict, sqlstate
from app.workshop.integration.fields import Field
from app.workshop.integration.files import MAX_FILE_BYTES, Problem
from app.workshop.integration.service import (
    _apply_parts,
    _keys,
    _logged,
    _plan_parts,
)
from app.workshop.integration.settings import default_config
from app.workshop.integration.values import ValueProblem, read
from app.workshop.locations_service import ensure_default_location
from app.workshop.models import CustomerDB, MachineDB, PartDB


MAX_ROWS = 20_000
MAX_COLUMNS = 100
# An .xlsx file is a zip: refuse one that unpacks to more than this.
MAX_UNPACKED_BYTES = 60 * 1024 * 1024
SAMPLE_ROWS = 5
# Problems and examples returned; the counts cover them all.
MAX_PROBLEMS = 50
MAX_EXAMPLES = 25

ENTITIES = ("parts", "customers", "machines")

FILE_TOO_LARGE = "The file is larger than 5 MB"
OLD_EXCEL = "Old Excel files (.xls) cannot be read; save the file as .xlsx or CSV"
UNREADABLE = "The file is neither an Excel workbook (.xlsx) nor a text file with columns"
NO_COLUMNS = "The file has no row with column names"
UNKNOWN_COLUMN = "The column {column!r} is not in the file"
COLUMN_TWICE = "The column {column!r} is chosen for two fields"
UNKNOWN_FIELD = "Unknown field {field!r}"
MISSING_FIELD = "Choose a column for {field!r}"
MISSING_ONE_OF = "Choose a column for one of {fields}"
CHANGED_DURING_IMPORT = "The data changed during the import; nothing was saved. Try again"


# -------------------------
# Fields
# -------------------------

@dataclass(frozen=True)
class SetupField:
    field: Field
    # Header names that suggest the field, compared without case, spaces,
    # punctuation or Swedish letters (Benämning = benamning), best first.
    names: tuple[str, ...]
    required: bool = False


def _f(name, kind="text", max_length=None, names=(), required=False) -> SetupField:
    return SetupField(Field(name, kind, max_length), tuple(names), required)


# The names come from the systems' own column titles where they are
# published (Winbas help: Produktnummer/Nummer, Benämning, Lagersaldo,
# Lagerplacering, Beställningspunkt, Max lagerantal, Inpris, Pris 1;
# Pyramid: Artikelkod, Benämning, Varugrupp, Kalkylpris, Pris exkl,
# Saldo, Momskod) and from lists people keep themselves, best first.
PART_FIELDS = (
    _f("article_number", max_length=100, required=True, names=(
        "artikelnr", "artikelnummer", "artnr", "artikelkod", "produktnummer", "produktnr", "prodnr",
        "artikelid", "artikel", "art", "reservdelsnr", "reservdelsnummer", "detaljnr", "detaljnummer",
        "varunr", "varunummer", "itemno", "itemnumber", "partno", "partnumber", "articlenumber", "sku",
        "nummer", "nr", "kod", "id")),
    _f("name", max_length=255, names=(
        "benamning", "artikelnamn", "artikelbenamning", "produktnamn", "produktbenamning", "varunamn",
        "varubenamning", "benamning1", "namn", "name", "itemname", "beskrivning")),
    _f("description", max_length=2000, names=(
        "beskrivning", "langtext", "benamning2", "extratext", "langbeskrivning", "text", "description", "info")),
    _f("unit", max_length=10, names=(
        "enhet", "enh", "eh", "enhetskod", "forsaljningsenhet", "lagerenhet", "unit", "forpackning")),
    _f("unit_price", "money", names=(
        "utpris", "forsaljningspris", "pris1", "prislista1", "utpris1", "grundpris", "prisexkl",
        "prisexklmoms", "prisexmoms", "utprisexmoms", "listpris", "bruttopris", "pris", "apris",
        "kundpris", "nettopris", "price", "salesprice")),
    _f("purchase_price", "money", names=(
        "inpris", "inkopspris", "kalkylpris", "kostpris", "senasteinpris", "fastinpris", "standardinpris",
        "snittinpris", "snittpris", "genomsnittsinpris", "anskaffningspris", "sjalvkostnad", "cost",
        "purchaseprice")),
    _f("quantity", "quantity", names=(
        "lagersaldo", "saldo", "ilager", "antalilager", "fysisktsaldo", "saldototalt", "totaltsaldo",
        "lagerantal", "lager", "antal", "disponibelt", "disponibeltantal", "qty", "quantity", "stock", "onhand")),
    _f("min_level", "quantity", names=(
        "bestallningspunkt", "bestpunkt", "bestpkt", "minsaldo", "minlager", "minantal", "minimilager",
        "sakerhetslager", "min", "minimum", "reorderpoint")),
)

CUSTOMER_FIELDS = (
    _f("customer_number", max_length=50, names=(
        "kundnr", "kundnummer", "kundkod", "kundid", "customerno", "customernumber", "customerid",
        "nummer", "nr", "kod", "id")),
    _f("name", max_length=255, required=True, names=(
        "kundnamn", "namn", "namn1", "foretag", "foretagsnamn", "bolagsnamn", "firma", "fakturanamn",
        "kund", "name", "company", "soknamn")),
    _f("org_number", max_length=20, names=(
        "orgnr", "organisationsnummer", "organisationsnr", "orgnummer", "personnrorgnr", "orgnrpersonnr",
        "personorgnr", "orgno", "personnummer")),
    _f("address", max_length=255, names=(
        "adress", "gatuadress", "postadress", "utdelningsadress", "fakturaadress", "besoksadress",
        "adress1", "gatuadress1", "postadress1", "address", "street")),
    _f("postal_code", max_length=10, names=(
        "postnr", "postnummer", "postnr1", "postnummer1", "fakturapostnr", "zip", "zipcode", "postcode")),
    _f("city", max_length=100, names=("ort", "postort", "ort1", "fakturaort", "stad", "city", "town")),
    _f("phone", max_length=50, names=(
        "telefon", "tel", "telefonnr", "telefonnummer", "telnr", "telefon1", "tel1", "vaxel", "mobil",
        "mobilnr", "mobilnummer", "mobiltelefon", "phone")),
    _f("email", "email", max_length=255, names=(
        "epost", "email", "epostadress", "emailadress", "mailadress", "mail", "epost1", "fakturaepost",
        "epostfaktura", "fakturamail", "emailfaktura")),
    _f("hourly_rate", "money", names=("timpris", "timdebitering", "debiteringspris", "timkostnad")),
    _f("parts_discount_percent", "percent", names=(
        "rabatt", "rabattprocent", "rabattsats", "materialrabatt", "delrabatt", "artikelrabatt")),
    _f("terms", max_length=2000, names=("betalningsvillkor", "villkor", "betvillkor", "betvillk")),
)

MACHINE_FIELDS = (
    _f("machine_number", max_length=50, names=(
        "maskinnr", "maskinnummer", "mknr", "mk", "internnr", "internnummer", "maskinid", "fordonsnr",
        "fordonsnummer", "objektnr", "objektnummer", "objektkod", "inventarienr", "inventarienummer",
        "nummer", "nr", "id")),
    _f("make", max_length=100, names=("fabrikat", "marke", "tillverkare", "make", "brand", "manufacturer")),
    _f("model", max_length=255, names=(
        "modell", "maskinmodell", "modellbeteckning", "maskintyp", "maskin", "typ", "model", "benamning",
        "beskrivning")),
    _f("registration_number", max_length=30, names=(
        "regnr", "registreringsnummer", "registreringsnr", "regnummer", "reg", "registrering")),
    _f("serial_number", max_length=100, names=(
        "serienr", "serienummer", "tillverkningsnr", "tillverkningsnummer", "tillvnr", "chassinr",
        "chassinummer", "vin", "serial", "serialnumber")),
    _f("year", "quantity", names=(
        "arsmodell", "modellar", "tillverkningsar", "tillvar", "ar", "year")),
    _f("notes", max_length=2000, names=("anteckning", "anteckningar", "notering", "noteringar", "kommentar",
                                        "notes")),
    _f("customer_number", max_length=50, names=("kundnr", "kundnummer", "kundkod", "agarnr", "kundid")),
    _f("customer_name", max_length=255, names=("kundnamn", "kund", "agare", "agarnamn", "namn", "foretag")),
)

SETUP_FIELDS = {"parts": PART_FIELDS, "customers": CUSTOMER_FIELDS, "machines": MACHINE_FIELDS}

# A column whose title holds one of these is not the field even when the
# title starts or ends with one of its names: "Leverantörens artikelnummer"
# is not ours, "Orderantal" is no balance, "Prisändringsdatum" no price.
_NOT = {
    "article_number": ("lev", "alternativ", "ean", "kund", "streck"),
    "name": ("lev", "kund", "lagerplats", "grupp", "kontakt", "anvandar"),
    "description": ("lev",),
    "unit_price": ("datum", "valuta", "faktor", "andr", "kalkyl", "kost"),
    "purchase_price": ("datum", "valuta", "faktor", "andr"),
    "quantity": ("order", "bestallt", "reserv", "tillverk", "max", "min", "punkt", "varde", "pris",
                 "forpack", "datum"),
    "min_level": ("max",),
    "customer_number": ("lev", "org", "person", "tel", "post", "fax", "mobil"),
    "name_customers": ("lev", "kontakt", "anvandar", "fil"),
    "org_number": (),
    "address": ("epost", "mail", "webb", "hemsida", "www", "ip"),
    "phone": ("fax",),
    "registration_number": (),
}

# Names that are only trusted when they are the whole title: "Nummer" is
# the article in Winbas, but "Telefonnummer" is not.
_WHOLE_ONLY = {"nummer", "nr", "kod", "id", "namn", "name", "pris", "antal", "lager", "art", "artikel",
               "text", "typ", "ar", "min", "reg", "mk", "kund", "maskin", "mail", "tel", "info", "ort",
               "stad", "enh", "eh", "vin", "minimum", "year", "make", "model", "brand", "unit", "cost",
               "stock", "price", "foretag", "firma", "modell"}

# Titles that tell which system wrote the file.
_SOURCES = {
    "winbas": {"produktnummer", "produktnr", "lagerplacering", "produktgrupp", "maxlagerantal", "pris1",
               "prislista1", "orderantal", "bestalltantal", "soknamn", "leverantorensartikelnummer",
               "kundnummer"},
    "pyramid": {"artikelkod", "varugrupp", "kalkylpris", "grundpris", "prisexkl", "kundkod", "momskod",
                "leverantorskod", "objektkod", "artikeltyp"},
}


def _plain(text: str) -> str:
    """A header as compared: lower case, Swedish letters as a and o, only
    letters and digits."""
    text = unicodedata.normalize("NFKD", text.lower())
    text = "".join(char for char in text if not unicodedata.combining(char))
    return re.sub(r"[^a-z0-9]", "", text)


def _score(entity: str, item: SetupField, title: str) -> int:
    """How well a column title (plain) names the field: 0 is not at all.
    The whole title beats a title that starts or ends with a name; earlier
    names beat later ones."""
    if not title:
        return 0
    bare = title.rstrip("0123456789") or title
    banned = _NOT.get(f"{item.field.name}_{entity}", _NOT.get(item.field.name, ()))
    best = 0
    for rank, name in enumerate(item.names):
        if title == name:
            return 1000 - rank
        if bare == name and name not in _WHOLE_ONLY:
            best = max(best, 800 - rank)
        elif (len(name) >= 5 and name not in _WHOLE_ONLY and (title.startswith(name) or title.endswith(name))
              and not any(word in title.replace(name, "", 1) for word in banned)):
            best = max(best, 500 - rank)
    return best


def _assign(entity: str, headers: list[str]) -> dict[str, str | None]:
    """The best column per field by title, each column for one field."""
    pairs = []
    for header in headers:
        title = _plain(header)
        for order, item in enumerate(SETUP_FIELDS[entity]):
            score = _score(entity, item, title)
            if score:
                pairs.append((score, -order, item.field.name, header))
    result: dict[str, str | None] = {item.field.name: None for item in SETUP_FIELDS[entity]}
    taken: set[str] = set()
    for _, _, name, header in sorted(pairs, reverse=True):
        if result[name] is None and header not in taken:
            result[name] = header
            taken.add(header)
    return result


def suggest(entity: str, headers: list[str]) -> dict[str, str | None]:
    """The column that most likely holds each field by its title, or None.
    A column is suggested for one field at most."""
    return _assign(entity, headers)


# What a column holds when its title says nothing: the shape of its values.
_EMAIL = re.compile(r"^[^\s@,;]+@[^\s@,;]+\.[a-z]{2,}$", re.IGNORECASE)
_ORG_NUMBER = re.compile(r"^(16|19|20)?\d{6}-?\d{4}$")
_POSTAL_CODE = re.compile(r"^(SE-?)?\d{3} ?\d{2}$", re.IGNORECASE)
_PHONE = re.compile(r"^(\+\d{1,3}|00\d{1,3}|0)[\d\s\-()/]{5,18}$")
# "Postadress" in many systems: postal code and town ("123 45 Ort").
_POSTAL_TOWN = re.compile(r"^(SE-?)?\d{3} ?\d{2}\s+\D", re.IGNORECASE)
_REGISTRATION = re.compile(r"^[A-ZÅÄÖ]{3} ?\d{2}[A-Z0-9]$", re.IGNORECASE)
_UNITS = {"st", "st.", "styck", "pcs", "m", "meter", "mm", "cm", "kg", "g", "l", "liter", "lit", "h", "tim",
          "timme", "par", "set", "sats", "forp", "förp", "förp.", "pkt", "paket", "rle", "rulle", "fl", "flaska",
          "dunk", "hink", "ask", "kartong", "m2", "m3", "pall", "ea"}

_SHAPES = (
    ("customers", "email", lambda text: bool(_EMAIL.match(text))),
    ("customers", "org_number", lambda text: bool(_ORG_NUMBER.match(text))),
    ("customers", "postal_code", lambda text: bool(_POSTAL_CODE.match(text))),
    ("customers", "city", lambda text: bool(_POSTAL_TOWN.match(text))),
    ("customers", "phone", lambda text: bool(_PHONE.match(text)) and sum(c.isdigit() for c in text) >= 7),
    ("machines", "registration_number", lambda text: bool(_REGISTRATION.match(text))),
    ("machines", "year", lambda text: text.isdigit() and 1950 <= int(text) <= date.today().year + 1),
    ("parts", "unit", lambda text: text.strip().lower() in _UNITS),
)


def _column_values(table: "Table", header: str, limit: int = 200) -> list[str]:
    index = table.headers.index(header)
    values = []
    for _, cells in table.rows:
        if cells[index]:
            values.append(cells[index].strip())
            if len(values) >= limit:
                break
    return values


def _by_content(table: "Table", entity: str, mapping: dict[str, str | None]) -> list[str]:
    """Fields still without a column whose values clearly match a free
    column (at least 4 of 5 filled cells): e-mail, org. number, postal
    code, "postal code and town" (as the town; saved with the address),
    phone, registration number, year, unit. Filled into mapping;
    returns the fields guessed."""
    taken = {column for column in mapping.values() if column}
    guessed = []
    for shape_entity, name, fits in _SHAPES:
        if shape_entity != entity:
            continue
        if mapping.get(name, "missing") is not None:
            continue
        for header in table.headers:
            if header in taken:
                continue
            values = _column_values(table, header)
            if len(values) >= 1 and sum(1 for value in values if fits(value)) >= max(1, 0.8 * len(values)):
                mapping[name] = header
                taken.add(header)
                guessed.append(name)
                break
    return guessed


def recognise(table: "Table") -> dict:
    """Everything the file's titles and values tell: which list it is,
    which system wrote it, the column per field and the fields guessed
    from their values."""
    plain = {_plain(header) for header in table.headers}
    hits = {source: len(plain & names) for source, names in _SOURCES.items()}
    source = max(hits, key=hits.get) if max(hits.values()) and len(set(hits.values())) > 1 else None
    suggestions, guessed = {}, {}
    for entity in ENTITIES:
        suggestions[entity] = _assign(entity, table.headers)
        guessed[entity] = _by_content(table, entity, suggestions[entity])
    return {"entity": _entity(suggestions), "source": source, "suggestions": suggestions, "guessed": guessed}


# Titles that fit any list: they count half when telling the lists apart.
_GENERIC = {"nummer", "nr", "kod", "id", "namn", "name", "benamning", "beskrivning", "kund"}


def _entity(suggestions: dict[str, dict[str, str | None]]) -> str:
    """The list whose fields the columns fit best; articles on a tie."""
    def weight(entity: str) -> float:
        return sum(0.5 if _plain(column) in _GENERIC else 1.0
                   for column in suggestions[entity].values() if column)

    scores = {entity: weight(entity) for entity in ENTITIES}
    if not suggestions["parts"]["article_number"]:
        scores["parts"] = 0
    best = max(scores.values())
    return next(entity for entity in ENTITIES if scores[entity] == best) if best else "parts"


def guess_entity(headers: list[str]) -> str:
    """Which list the file most likely is, by the fields its columns
    suggest: machines when it names models or registrations, customers
    when it names customers and no articles, otherwise parts."""
    return _entity({entity: suggest(entity, headers) for entity in ENTITIES})


def _title_hits(cells: list[str | None]) -> int:
    """How many cells of a row read as column titles of any list."""
    hits = 0
    for cell in cells:
        title = _plain(cell or "")
        if title and any(_score(entity, item, title) for entity in ENTITIES for item in SETUP_FIELDS[entity]):
            hits += 1
    return hits


# -------------------------
# Reading the file
# -------------------------

@dataclass
class Table:
    kind: str
    headers: list[str]
    # Each row's line in the file and its cells (None when empty), as long
    # as the headers.
    rows: list[tuple[int, list[str | None]]]
    sheet: str | None = None


def _text(value) -> str | None:
    """A spreadsheet cell as text: numbers with a decimal point, dates as
    YYYY-MM-DD."""
    if value is None:
        return None
    if isinstance(value, bool):
        return "1" if value else "0"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        if value.is_integer():
            return str(int(value))
        return format(Decimal(repr(value)), "f")
    if isinstance(value, datetime):
        return value.date().isoformat()
    if isinstance(value, date):
        return value.isoformat()
    text = str(value).strip()
    return text or None


def _decode(content: bytes) -> str:
    if content.startswith(b"\xef\xbb\xbf"):
        return content[3:].decode("utf-8")
    for bom, encoding in ((b"\xff\xfe", "utf-16-le"), (b"\xfe\xff", "utf-16-be")):
        if content.startswith(bom):
            return content[2:].decode(encoding)
    try:
        return content.decode("utf-8")
    except UnicodeDecodeError:
        # Excel's "CSV" on Windows, Winbas and Pyramid: Windows-1252.
        return content.decode("windows-1252", errors="replace")


def _delimiter(text: str) -> str:
    """The delimiter that splits the first lines most evenly."""
    lines = [line for line in text.splitlines()[:20] if line.strip()]
    best, score = ";", -1
    for candidate in (";", "\t", ",", "|"):
        counts = [line.count(candidate) for line in lines]
        if not counts or counts[0] == 0:
            continue
        common = Counter(counts).most_common(1)[0]
        value = common[1] * 100 + common[0]
        if value > score:
            best, score = candidate, value
    return best


def _table(kind: str, raw: list[tuple[int, list[str | None]]], sheet: str | None = None) -> Table:
    """The header row is the one among the first 30 with the most known
    column titles, else the first with two or more cells (or the only
    column); the rows after it are the records."""
    start = None
    # A report export (Winbas, Pyramid) can start with a title, a date and
    # a page number: the row with the most known column titles wins.
    hits = [_title_hits(cells[:MAX_COLUMNS]) for _, cells in raw[:30]]
    best = max(hits, default=0)
    if best >= 2:
        start = hits.index(best)
    widest = max((sum(1 for cell in cells if cell) for _, cells in raw[:30]), default=0)
    for index, (_, cells) in enumerate(raw[:30] if start is None else ()):
        filled = sum(1 for cell in cells if cell)
        if filled >= min(2, widest) and filled > 0:
            start = index
            break
    if start is None:
        raise HTTPException(status_code=422, detail=NO_COLUMNS)
    header_cells = list(raw[start][1][:MAX_COLUMNS])
    # Columns after the last name are empty (a spreadsheet pads its rows)
    # unless a record has something there.
    last = max((index for _, cells in raw[start:] for index, cell in enumerate(cells[:MAX_COLUMNS]) if cell),
               default=-1)
    header_cells = header_cells[:last + 1] + [None] * (last + 1 - len(header_cells))
    headers, seen = [], Counter()
    for number, cell in enumerate(header_cells, start=1):
        name = (cell or "").strip().lstrip("\ufeff") or f"Kolumn {number}"
        seen[name.upper()] += 1
        if seen[name.upper()] > 1:
            name = f"{name} ({seen[name.upper()]})"
        headers.append(name)
    width = len(headers)
    rows = []
    for line, cells in raw[start + 1:]:
        cells = list(cells[:width]) + [None] * (width - len(cells[:width]))
        if any(cells):
            rows.append((line, cells))
    if len(rows) > MAX_ROWS:
        raise HTTPException(status_code=422, detail=f"The file has more than {MAX_ROWS} rows; split it")
    return Table(kind, headers, rows, sheet)


def _read_xlsx(content: bytes) -> Table:
    from openpyxl import load_workbook

    try:
        with zipfile.ZipFile(io.BytesIO(content)) as archive:
            if sum(info.file_size for info in archive.infolist()) > MAX_UNPACKED_BYTES:
                raise HTTPException(status_code=413, detail=FILE_TOO_LARGE)
        workbook = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(status_code=422, detail=UNREADABLE) from error
    try:
        # The first sheet with anything on it.
        for sheet in workbook.worksheets:
            raw = []
            for line, values in enumerate(sheet.iter_rows(values_only=True, max_col=MAX_COLUMNS), start=1):
                if line > MAX_ROWS + 31:
                    raise HTTPException(status_code=422, detail=f"The file has more than {MAX_ROWS} rows; split it")
                raw.append((line, [_text(value) for value in values]))
            if any(any(cells) for _, cells in raw):
                return _table("xlsx", raw, sheet.title)
    finally:
        workbook.close()
    raise HTTPException(status_code=422, detail=NO_COLUMNS)


def _read_text(content: bytes) -> Table:
    text = _decode(content)
    if "\x00" in text:
        raise HTTPException(status_code=422, detail=UNREADABLE)
    reader = csv.reader(io.StringIO(text, newline=""), delimiter=_delimiter(text))
    raw = []
    try:
        for cells in reader:
            if len(raw) > MAX_ROWS + 31:
                raise HTTPException(status_code=422, detail=f"The file has more than {MAX_ROWS} rows; split it")
            raw.append((reader.line_num, [cell.strip() or None for cell in cells]))
    except csv.Error as error:
        raise HTTPException(status_code=422, detail=UNREADABLE) from error
    if not raw:
        raise HTTPException(status_code=422, detail=NO_COLUMNS)
    return _table("csv", raw)


def read_table(content: bytes) -> Table:
    if len(content) > MAX_FILE_BYTES:
        raise HTTPException(status_code=status.HTTP_413_CONTENT_TOO_LARGE, detail=FILE_TOO_LARGE)
    if not content.strip():
        raise HTTPException(status_code=422, detail=NO_COLUMNS)
    if content.startswith(b"PK\x03\x04"):
        return _read_xlsx(content)
    if content.startswith(b"\xd0\xcf\x11\xe0"):
        raise HTTPException(status_code=422, detail=OLD_EXCEL)
    return _read_text(content)


def describe(content: bytes) -> dict:
    """Step 1: the file's columns, the first rows and the suggestions."""
    table = read_table(content)
    return {
        "kind": table.kind,
        "sheet": table.sheet,
        "headers": table.headers,
        "sample": [cells for _, cells in table.rows[:SAMPLE_ROWS]],
        "rows": len(table.rows),
        **recognise(table),
    }


# -------------------------
# Values
# -------------------------

_CONFIG = default_config().model_copy(update={"decimal_separator": "."})
_SPACES = (" ", "\u00a0", "\u202f", "'")
_SUFFIX = re.compile(r"\s*(kr|sek|:-|%|st|pcs)\.?$", re.IGNORECASE)


def _number_text(text: str) -> str:
    """A number as written by people or programs, with a decimal point:
    "1 234,50 kr", "1234.5", "1,234.50", "12 %"."""
    cleaned = _SUFFIX.sub("", text.strip())
    for space in _SPACES:
        cleaned = cleaned.replace(space, "")
    if "," in cleaned and "." in cleaned:
        # The last of the two is the decimal separator.
        if cleaned.rfind(",") > cleaned.rfind("."):
            cleaned = cleaned.replace(".", "").replace(",", ".")
        else:
            cleaned = cleaned.replace(",", "")
    elif cleaned.count(",") == 1:
        cleaned = cleaned.replace(",", ".")
    return cleaned


def _value(field: Field, text: str):
    if field.kind in ("text", "email"):
        return read(field, text, _CONFIG)
    return read(field, _number_text(text), _CONFIG)


def _rows(table: Table, entity: str, mapping: dict[str, str],
          problems: list[Problem]) -> list[tuple[int, dict]]:
    """Every row's values by field; problems for values that cannot be read."""
    fields = {item.field.name: item.field for item in SETUP_FIELDS[entity]}
    positions = {name: table.headers.index(column) for name, column in mapping.items()}
    result = []
    for line, cells in table.rows:
        values = {}
        for name, index in positions.items():
            text = cells[index]
            if text is None:
                continue
            try:
                values[name] = _value(fields[name], text)
            except ValueProblem as problem:
                problems.append(Problem(problem.code, row=line, field=name, column=mapping[name],
                                        value=text[:100]))
        result.append((line, values))
    return result


def check_mapping(table: Table, entity: str, mapping: dict[str, str | None]) -> dict[str, str]:
    """The chosen columns, checked against the file: each field at most
    one column, each column at most one field, the required fields set."""
    fields = {item.field.name: item for item in SETUP_FIELDS[entity]}
    chosen: dict[str, str] = {}
    used: set[str] = set()
    for name, column in mapping.items():
        if name not in fields:
            raise HTTPException(status_code=422, detail=UNKNOWN_FIELD.format(field=name))
        if not column:
            continue
        if column not in table.headers:
            raise HTTPException(status_code=422, detail=UNKNOWN_COLUMN.format(column=column))
        if column in used:
            raise HTTPException(status_code=422, detail=COLUMN_TWICE.format(column=column))
        used.add(column)
        chosen[name] = column
    for name, item in fields.items():
        if item.required and name not in chosen:
            raise HTTPException(status_code=422, detail=MISSING_FIELD.format(field=name))
    if entity == "machines":
        if not {"model", "make"} & set(chosen):
            raise HTTPException(status_code=422, detail=MISSING_ONE_OF.format(fields="'model', 'make'"))
        if not {"customer_number", "customer_name"} & set(chosen):
            raise HTTPException(status_code=422,
                                detail=MISSING_ONE_OF.format(fields="'customer_number', 'customer_name'"))
    return chosen


# -------------------------
# Plans
# -------------------------

def _change(current, new) -> dict | None:
    if current == new:
        return None
    return {"from": _logged(current), "to": _logged(new)}


def _address(values: dict) -> None:
    """Street, postal code and town in the one address field:
    "Storgatan 1, 123 45 Ort"."""
    town = " ".join(part for part in (values.pop("postal_code", None), values.pop("city", None)) if part)
    if town:
        street = values.get("address")
        values["address"] = f"{street}, {town}" if street and town not in street else (street or town)
        values["address"] = values["address"][:255]


def _customer_index(db: Session, customers: list[CustomerDB], extra: list[str]):
    keys = _keys(db, [customer.name for customer in customers] + extra)
    by_number = {customer.customer_number_key: customer for customer in customers if customer.customer_number}
    by_name: dict[str, list[CustomerDB]] = defaultdict(list)
    for customer in customers:
        by_name[keys[customer.name]].append(customer)
    return keys, by_number, by_name


def _plan_customers(db: Session, tenant_id: uuid.UUID, rows: list[tuple[int, dict]],
                    problems: list[Problem], lock: bool) -> list[dict]:
    """Found by customer number, else by name (one customer of that name
    without another number); otherwise new."""
    query = select(CustomerDB).where(CustomerDB.tenant_id == tenant_id).order_by(CustomerDB.id)
    customers = list(db.scalars(query.with_for_update() if lock else query))
    for _, values in rows:
        _address(values)
    extra = [values[name] for _, values in rows for name in ("customer_number", "name") if name in values]
    keys, by_number, by_name = _customer_index(db, customers, extra)
    plan, seen, claimed = [], set(), set()
    for row, values in rows:
        if "name" not in values:
            problems.append(Problem("required", row=row, field="name"))
            continue
        number = values.get("customer_number")
        key = ("number", keys[number]) if number else ("name", keys[values["name"]])
        if key in seen:
            problems.append(Problem("duplicate_key", row=row, field="customer_number" if number else "name",
                                    value=number or values["name"]))
            continue
        seen.add(key)
        customer = by_number.get(keys[number]) if number else None
        action = "updated"
        if customer is None:
            candidates = [item for item in by_name.get(keys[values["name"]], [])
                          if item.id not in claimed and (not number or not item.customer_number)]
            if len(candidates) == 1:
                customer = candidates[0]
                action = "linked" if number else "updated"
        if customer is None:
            plan.append({"row": row, "action": "created", "key": number or "", "name": values["name"],
                         "fields": {name: {"from": None, "to": _logged(value)} for name, value in values.items()},
                         "_customer": None, "_values": values})
            continue
        claimed.add(customer.id)
        fields = {}
        for name, value in values.items():
            change = _change(getattr(customer, name), value)
            if change:
                fields[name] = change
        plan.append({"row": row, "action": action if fields else "unchanged", "key": number or "",
                     "name": values["name"], "fields": fields, "_customer": customer, "_values": values})
    return plan


def _apply_customers(db: Session, tenant_id: uuid.UUID, plan: list[dict]) -> None:
    for change in plan:
        if change["action"] == "created":
            db.add(CustomerDB(tenant_id=tenant_id, **change["_values"]))
        elif change["action"] in ("updated", "linked"):
            for name in change["fields"]:
                setattr(change["_customer"], name, change["_values"][name])
    db.flush()


def _machine_values(values: dict) -> None:
    """Make and model as one model ("Volvo L60H"); the serial number in
    the notes."""
    make, model = values.pop("make", None), values.get("model")
    if make and (not model or not model.lower().startswith(make.lower())):
        values["model"] = f"{make} {model}".strip() if model else make
    values["model"] = values["model"][:255] if values.get("model") else values.get("model")
    serial = values.pop("serial_number", None)
    if serial:
        note = f"Serienr: {serial}"
        values["notes"] = f"{values['notes']}\n{note}" if values.get("notes") else note


def _next_numbers(existing: list[str]):
    """New MK numbers after the highest one in use: MK-1001, MK-1002 …"""
    highest = 1000
    for number in existing:
        match = re.fullmatch(r"MK-?(\d{1,9})", number.strip(), re.IGNORECASE)
        if match:
            highest = max(highest, int(match.group(1)))
    while True:
        highest += 1
        yield f"MK-{highest}"


def _plan_machines(db: Session, tenant_id: uuid.UUID, rows: list[tuple[int, dict]],
                   problems: list[Problem], lock: bool) -> tuple[list[dict], list[dict]]:
    """Found by machine number, else by registration number, else by owner
    and model; otherwise new, with the next free MK number when the file
    has none. Owners found by customer number or name, else created."""
    query = select(CustomerDB).where(CustomerDB.tenant_id == tenant_id).order_by(CustomerDB.id)
    customers = list(db.scalars(query.with_for_update() if lock else query))
    machine_query = select(MachineDB).where(MachineDB.tenant_id == tenant_id).order_by(MachineDB.id)
    machines = list(db.scalars(machine_query.with_for_update() if lock else machine_query))
    for _, values in rows:
        _machine_values(values)
    extra = [values[name] for _, values in rows for name in ("customer_number", "customer_name") if name in values]
    keys, by_number, by_name = _customer_index(db, customers, extra)
    machine_number = {machine.machine_number.upper(): machine for machine in machines}
    registration = {_plain(machine.registration_number): machine for machine in machines
                    if machine.registration_number}
    by_owner_model = {(machine.customer_id, machine.model.strip().upper()): machine for machine in machines}
    numbers = _next_numbers([machine.machine_number for machine in machines])

    new_owners: dict[tuple, dict] = {}
    plan, seen = [], set()
    for row, values in rows:
        if not values.get("model"):
            problems.append(Problem("required", row=row, field="model"))
            continue
        year = values.get("year")
        if year is not None:
            if year != year.to_integral_value() or not 1900 <= year <= 2100:
                problems.append(Problem("invalid_year", row=row, field="year", value=str(year)))
                continue
            values["year"] = int(year)
        # The owner.
        number, name = values.pop("customer_number", None), values.pop("customer_name", None)
        if not number and not name:
            problems.append(Problem("required", row=row, field="customer_name"))
            continue
        owner = by_number.get(keys[number]) if number else None
        if owner is None and name:
            candidates = by_name.get(keys[name], [])
            if number:
                candidates = [item for item in candidates if not item.customer_number]
            owner = candidates[0] if len(candidates) == 1 else None
        if owner is None:
            if not name:
                problems.append(Problem("unknown_customer", row=row, field="customer_number", value=number))
                continue
            owner_key = ("number", keys[number]) if number else ("name", keys[name])
            new_owner = new_owners.setdefault(owner_key, {"name": name, "customer_number": number, "rows": []})
            new_owner["rows"].append(row)
        # The machine.
        given = values.get("machine_number")
        if given and given.upper() in seen:
            problems.append(Problem("duplicate_key", row=row, field="machine_number", value=given))
            continue
        machine = machine_number.get(given.upper()) if given else None
        reg = values.get("registration_number")
        if machine is None and not given and reg:
            machine = registration.get(_plain(reg))
        if machine is None and not given and owner is not None:
            machine = by_owner_model.get((owner.id, values["model"].strip().upper()))
        if machine is not None and machine.id in seen:
            problems.append(Problem("duplicate_key", row=row, field="machine_number",
                                    value=given or reg or values["model"]))
            continue
        if machine is not None:
            seen.add(machine.id)
            if owner is not None and owner.id != machine.customer_id:
                values["customer_id"] = owner.id
            fields = {}
            for field, value in values.items():
                change = _change(getattr(machine, field), value)
                if change:
                    fields[field] = change
            if owner is None:
                fields["customer_id"] = {"from": None, "to": name}
            plan.append({"row": row, "action": "updated" if fields else "unchanged",
                         "key": machine.machine_number, "name": values["model"], "fields": fields,
                         "_machine": machine, "_values": values, "_owner": owner,
                         "_new_owner": None if owner else owner_key})
            continue
        if given:
            seen.add(given.upper())
        else:
            values["machine_number"] = next(numbers)
            while values["machine_number"].upper() in machine_number or values["machine_number"].upper() in seen:
                values["machine_number"] = next(numbers)
            seen.add(values["machine_number"].upper())
        plan.append({"row": row, "action": "created", "key": values["machine_number"], "name": values["model"],
                     "fields": {field: {"from": None, "to": _logged(value)} for field, value in values.items()},
                     "owner": owner.name if owner else name,
                     "_machine": None, "_values": values, "_owner": owner,
                     "_new_owner": None if owner else owner_key})
    owners = [{"name": item["name"], "customer_number": item["customer_number"], "rows": item["rows"],
               "_key": key} for key, item in new_owners.items()]
    return plan, owners


def _apply_machines(db: Session, tenant_id: uuid.UUID, plan: list[dict], owners: list[dict]) -> None:
    created = {}
    for owner in owners:
        customer = CustomerDB(tenant_id=tenant_id, name=owner["name"], customer_number=owner["customer_number"])
        db.add(customer)
        created[owner["_key"]] = customer
    db.flush()
    for change in plan:
        owner = change["_owner"] or created.get(change["_new_owner"])
        values = dict(change["_values"])
        values.pop("customer_id", None)
        if change["action"] == "created":
            db.add(MachineDB(tenant_id=tenant_id, customer_id=owner.id, **values))
        elif change["action"] == "updated":
            machine = change["_machine"]
            for field, value in values.items():
                setattr(machine, field, value)
            machine.customer_id = owner.id
    db.flush()


def _plan_setup_parts(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID, rows: list[tuple[int, dict]],
                      problems: list[Problem], lock: bool) -> tuple[list[dict], dict]:
    """The ERP import's plan for the articles, plus opening balances and
    order points. Returns the plan and what happens to balances."""
    quantities, minimums = {}, {}
    for row, values in rows:
        if "quantity" in values:
            quantities[row] = values.pop("quantity")
        if "min_level" in values:
            minimums[row] = values.pop("min_level")
        if "article_number" not in values:
            problems.append(Problem("required", row=row, field="article_number"))
    plan = _plan_parts(db, tenant_id, rows, problems, _CONFIG, lock=lock)
    balances = {"opening": 0, "kept": 0}
    for change in plan:
        row = change["row"]
        quantity, minimum = quantities.get(row), minimums.get(row)
        part = change["_part"]
        if change["action"] == "created":
            whole = change["fields"]["whole_units"]["to"]
        else:
            whole = part.whole_units
        for name, value in (("quantity", quantity), ("min_level", minimum)):
            if value is None:
                continue
            if value < 0:
                problems.append(Problem("negative", row=row, field=name, value=_logged(value)))
            elif whole and value != value.to_integral_value():
                problems.append(Problem("not_whole", row=row, field=name, value=_logged(value)))
        if minimum is not None and minimum >= 0:
            current = part.min_level if part is not None else None
            maximum = part.max_level if part is not None else None
            if maximum is not None and minimum > maximum:
                problems.append(Problem("over_max_level", row=row, field="min_level", value=_logged(minimum)))
            elif current != minimum:
                change["fields"]["min_level"] = {"from": _logged(current), "to": _logged(minimum)}
                change["_min_level"] = minimum
                if change["action"] == "unchanged":
                    change["action"] = "updated"
        if quantity:
            if change["action"] == "created":
                if quantity > 0:
                    change["fields"]["quantity"] = {"from": None, "to": _logged(quantity)}
                    change["_quantity"] = quantity
                    balances["opening"] += 1
            else:
                balances["kept"] += 1
    return plan, balances


def _apply_setup_parts(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID, plan: list[dict]) -> None:
    for change in plan:
        if change["action"] == "updated" and "_min_level" in change:
            # min_level is not one of the ERP's fields: set here.
            change["_part"].min_level = change["_min_level"]
            change["fields"].pop("min_level", None)
    changed_fields = {id(change): dict(change["fields"]) for change in plan}
    for change in plan:
        change["fields"] = {name: value for name, value in change["fields"].items()
                            if name not in ("quantity", "min_level")}
    _apply_parts(db, tenant_id, user_id, None, plan, _CONFIG)
    for change in plan:
        change["fields"] = changed_fields[id(change)]
    created = [change for change in plan if change["action"] == "created"]
    if not created:
        return
    numbers = [change["_values"]["article_number"] for change in created]
    parts = {part.article_number: part for part in db.scalars(
        select(PartDB).where(PartDB.tenant_id == tenant_id, PartDB.article_number.in_(numbers))
    )}
    location = None
    for change in created:
        part = parts[change["_values"]["article_number"]]
        if "_min_level" in change:
            part.min_level = change["_min_level"]
        if "_quantity" in change:
            location = location or ensure_default_location(db, tenant_id)
            ledger.post(db, tenant_id=tenant_id, part_id=part.id, location_id=location.id,
                        kind="opening_balance", quantity=change["_quantity"], user_id=user_id)
    db.flush()


# -------------------------
# Check and save
# -------------------------

def run(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID, entity: str, content: bytes,
        mapping: dict[str, str | None], save: bool, file_name: str | None = None) -> dict:
    """Steps 2 and 3: what the file does with these columns; saved only
    when `save` and nothing is wrong."""
    table = read_table(content)
    chosen = check_mapping(table, entity, mapping)
    problems: list[Problem] = []
    rows = _rows(table, entity, chosen, problems)
    extra: dict = {}
    owners: list[dict] = []
    try:
        if entity == "parts":
            plan, extra = _plan_setup_parts(db, tenant_id, user_id, rows, problems, lock=save)
        elif entity == "customers":
            plan = _plan_customers(db, tenant_id, rows, problems, lock=save)
        else:
            plan, owners = _plan_machines(db, tenant_id, rows, problems, lock=save)
            extra = {"new_customers": len(owners)}
        counts = Counter(change["action"] for change in plan)
        problems.sort(key=lambda item: (item.row or 0, item.field or ""))
        result = {
            "entity": entity,
            "rows": len(table.rows),
            "created": counts["created"],
            "updated": counts["updated"] + counts["linked"],
            "unchanged": counts["unchanged"],
            "errors": len(problems),
            "problems": [problem.as_dict() for problem in problems[:MAX_PROBLEMS]],
            "examples": [
                {key: value for key, value in change.items() if not key.startswith("_")}
                for change in plan if change["action"] != "unchanged"
            ][:MAX_EXAMPLES],
            "new_customers": [owner["name"] for owner in owners][:MAX_EXAMPLES],
            "opening_balances": extra.get("opening", 0),
            "balances_kept": extra.get("kept", 0),
            "saved": False,
        }
        if not save or problems:
            db.rollback()
            return result
        if entity == "parts":
            _apply_setup_parts(db, tenant_id, user_id, plan)
        elif entity == "customers":
            _apply_customers(db, tenant_id, plan)
        else:
            _apply_machines(db, tenant_id, plan, owners)
        record(db, AuditAction.SETUP_IMPORTED, tenant_id=tenant_id, actor_id=user_id,
               entity_type="setup_import", entity_id=None,
               details={"entity": entity, "file_name": (file_name or "")[:255], "rows": result["rows"],
                        "created": result["created"], "updated": result["updated"],
                        "new_customers": len(owners), "opening_balances": result["opening_balances"]})
        db.commit()
        result["saved"] = True
        return result
    except (IntegrityError, OperationalError) as error:
        db.rollback()
        if isinstance(error, OperationalError) and sqlstate(error) not in CONCURRENCY_SQLSTATES:
            raise
        raise conflict(CHANGED_DURING_IMPORT) from error
    except Exception:
        db.rollback()
        raise


def field_names() -> dict[str, list[dict]]:
    return {entity: [{"name": item.field.name, "required": item.required} for item in fields]
            for entity, fields in SETUP_FIELDS.items()}

