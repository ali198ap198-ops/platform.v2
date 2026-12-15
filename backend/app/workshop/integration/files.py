"""Reading and writing the ERP's files: CSV and XML, as the company's
settings describe them.

Reading gives one SourceRow per record, with the text of every mapped
field (None when empty), and the problems with the file itself. Reading
never trusts the file: XML is parsed with defusedxml (no DTDs, entities or
external references), and the size and number of records are limited.
"""

import csv
import io

from dataclasses import dataclass, field as dataclass_field
from xml.etree.ElementTree import Element, SubElement, tostring

from defusedxml import DefusedXmlException
from defusedxml.ElementTree import ParseError, fromstring

from app.workshop.integration.fields import Field
from app.workshop.integration.settings import DELIMITERS, ColumnMap, IntegrationConfig
from app.workshop.integration.values import write


MAX_FILE_BYTES = 5 * 1024 * 1024
MAX_RECORDS = 20_000

CSV_MEDIA_TYPE = "text/csv"
XML_MEDIA_TYPE = "application/xml"


@dataclass(frozen=True)
class Problem:
    """Something wrong with a file or one of its records. `row` is the
    line of a CSV file or the number of the record in an XML file; `code`
    is one of the codes listed in PROJECT_GUIDE.md."""

    code: str
    row: int | None = None
    field: str | None = None
    column: str | None = None
    value: str | None = None

    def as_dict(self) -> dict:
        return {key: value for key, value in self.__dict__.items() if value is not None}


@dataclass
class SourceRow:
    number: int
    values: dict[str, str | None]


@dataclass
class ReadResult:
    rows: list[SourceRow] = dataclass_field(default_factory=list)
    problems: list[Problem] = dataclass_field(default_factory=list)


@dataclass(frozen=True)
class OutputFile:
    content: bytes
    media_type: str
    extension: str


# -------------------------
# Reading
# -------------------------

def _decode(content: bytes, encoding: str) -> str:
    if content.startswith(b"\xef\xbb\xbf"):
        return content[3:].decode("utf-8")
    if content.startswith((b"\xff\xfe", b"\xfe\xff")):
        raise UnicodeError("UTF-16 is not supported")
    # Text that is valid UTF-8 is read as UTF-8 whatever the setting says:
    # a Windows-1252 file with å, ä or ö is never valid UTF-8, but UTF-8 read
    # as Windows-1252 silently turns "Åkeri" into "Ã…keri".
    try:
        return content.decode("utf-8")
    except UnicodeDecodeError:
        return content.decode(encoding)


def _cell(text: str | None) -> str | None:
    text = (text or "").strip()
    return text or None


def read_csv(content: bytes, columns: list[ColumnMap], config: IntegrationConfig) -> ReadResult:
    result = ReadResult()
    try:
        text = _decode(content, config.encoding)
    except UnicodeError:
        result.problems.append(Problem("invalid_encoding", value=config.encoding))
        return result
    if "\x00" in text:
        result.problems.append(Problem("invalid_csv"))
        return result

    reader = csv.reader(io.StringIO(text, newline=""), delimiter=DELIMITERS[config.delimiter], strict=True)
    positions: dict[str, int] | None = None
    if not config.has_header:
        positions = {item.field: int(item.column) - 1 for item in columns}
    line = 0
    try:
        for cells in reader:
            start, line = line + 1, reader.line_num
            if not any(cell.strip() for cell in cells):
                continue
            if positions is None:
                positions = _header(cells, columns, start, result)
                if positions is None:
                    return result
                continue
            if len(result.rows) == MAX_RECORDS:
                result.problems.append(Problem("too_many_rows", value=str(MAX_RECORDS)))
                return result
            result.rows.append(SourceRow(start, {
                name: _cell(cells[index]) if index < len(cells) else None for name, index in positions.items()
            }))
    except csv.Error:
        result.problems.append(Problem("invalid_csv", row=line + 1))
        return result
    if positions is None:
        result.problems.append(Problem("empty_file"))
    return result


def _header(cells: list[str], columns: list[ColumnMap], row: int, result: ReadResult) -> dict[str, int] | None:
    names: dict[str, int] = {}
    for index, cell in enumerate(cells):
        name = cell.strip().lstrip("﻿").upper()
        if not name:
            continue
        if name in names:
            result.problems.append(Problem("duplicate_column", row=row, column=cell.strip()))
        names.setdefault(name, index)
    positions = {}
    for item in columns:
        index = names.get(item.column.upper())
        if index is None:
            result.problems.append(Problem("missing_column", row=row, field=item.field, column=item.column))
        else:
            positions[item.field] = index
    return None if result.problems else positions


def _local(tag) -> str:
    """An element's name without its namespace."""
    return tag.rsplit("}", 1)[-1] if isinstance(tag, str) else ""


def read_xml(content: bytes, columns: list[ColumnMap], root_name: str, record_name: str) -> ReadResult:
    result = ReadResult()
    try:
        root = fromstring(content)
    except DefusedXmlException:
        result.problems.append(Problem("forbidden_xml"))
        return result
    except ParseError as error:
        line = error.position[0] if getattr(error, "position", None) else None
        result.problems.append(Problem("invalid_xml", row=line))
        return result
    if _local(root.tag).upper() != root_name.upper():
        result.problems.append(Problem("wrong_root", column=root_name, value=_local(root.tag)))
        return result
    by_element = {item.column.upper(): item.field for item in columns}
    number = 0
    for record in root:
        if _local(record.tag).upper() != record_name.upper():
            continue
        number += 1
        if number > MAX_RECORDS:
            result.problems.append(Problem("too_many_rows", value=str(MAX_RECORDS)))
            return result
        values: dict[str, str | None] = {item.field: None for item in columns}
        seen: set[str] = set()
        for child in record:
            field = by_element.get(_local(child.tag).upper())
            if field is None:
                continue
            if field in seen:
                result.problems.append(Problem("duplicate_element", row=number, field=field,
                                               column=_local(child.tag)))
            seen.add(field)
            values[field] = _cell("".join(child.itertext()))
        result.rows.append(SourceRow(number, values))
    if number == 0:
        result.problems.append(Problem("empty_file"))
    return result


# -------------------------
# Writing
# -------------------------

def _encode(text: str, config: IntegrationConfig) -> bytes:
    # A character the encoding lacks becomes "?"; Swedish letters are in
    # every encoding offered.
    return text.encode(config.encoding, errors="replace")


def _one_line(text: str) -> str:
    """A cell on one line: many import programs read a line break inside
    quotes as the end of the row, so the lines of a text are joined with
    " / "."""
    if "\n" not in text and "\r" not in text:
        return text
    return " / ".join(part.strip() for part in text.splitlines() if part.strip())


def _line(values: dict[str, str], columns: list[ColumnMap], config: IntegrationConfig) -> list[str]:
    if config.has_header:
        return [_one_line(values.get(item.field, "")) for item in columns]
    cells = [""] * max(int(item.column) for item in columns)
    for item in columns:
        cells[int(item.column) - 1] = _one_line(values.get(item.field, ""))
    return cells


def write_csv(lines: list[dict[str, str]], columns: list[ColumnMap], config: IntegrationConfig) -> OutputFile:
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer, delimiter=DELIMITERS[config.delimiter], lineterminator="\r\n")
    if config.has_header:
        writer.writerow([item.column for item in columns])
    for values in lines:
        writer.writerow(_line(values, columns, config))
    return OutputFile(_encode(buffer.getvalue(), config), f"{CSV_MEDIA_TYPE}; charset={config.encoding}", "csv")


def formatted(record: dict, fields: dict[str, Field], columns: list[ColumnMap],
              config: IntegrationConfig) -> dict[str, str]:
    """The record's mapped fields as text."""
    return {item.field: write(fields[item.field], record.get(item.field), config) for item in columns}


def xml_record(parent: Element, name: str, values: dict[str, str], columns: list[ColumnMap]) -> Element:
    element = SubElement(parent, name)
    for item in columns:
        SubElement(element, item.column).text = values.get(item.field, "")
    return element


def xml_file(root: Element, config: IntegrationConfig) -> OutputFile:
    content = tostring(root, encoding=config.encoding, xml_declaration=True)
    return OutputFile(content, f"{XML_MEDIA_TYPE}; charset={config.encoding}", "xml")
