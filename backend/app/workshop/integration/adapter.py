"""The adapter between Fältkoll and the ERP.

The service (service.py) works with records: a dict of field values per
customer or part, and an InvoiceRecord per invoiced order. An adapter
turns the ERP's data into records and records into what the ERP takes.
FileAdapter does that with files (CSV or XML) that the office moves
between the systems; an adapter for the ERP's API implements the same
protocol, so the service does not change when one is added.
"""

from dataclasses import dataclass
from typing import Literal, Protocol
from xml.etree.ElementTree import Element, SubElement

from app.workshop.integration import files
from app.workshop.integration.fields import (
    CUSTOMER_FIELDS,
    INVOICE_LINE_FIELDS,
    INVOICE_ORDER_FIELDS,
    PART_FIELDS,
    STOCK_FIELDS,
    by_name,
)
from app.workshop.integration.files import OutputFile, ReadResult
from app.workshop.integration.settings import EntityMapping, IntegrationConfig


RegisterEntity = Literal["customers", "parts"]
ReadEntity = Literal["customers", "parts", "stock"]

_FIELDS = {"customers": by_name(CUSTOMER_FIELDS), "parts": by_name(PART_FIELDS), "stock": by_name(STOCK_FIELDS)}
_ORDER_FIELDS = by_name(INVOICE_ORDER_FIELDS)
_LINE_FIELDS = by_name(INVOICE_LINE_FIELDS)


@dataclass
class InvoiceRecord:
    order: dict
    lines: list[dict]


class ErpAdapter(Protocol):
    system: str
    file_format: str

    def read(self, entity: ReadEntity, content: bytes) -> ReadResult:
        """The customers, parts or stock balances in what the ERP gave."""
        ...

    def write(self, entity: RegisterEntity, records: list[dict]) -> OutputFile:
        """Customers or parts for the ERP."""
        ...

    def write_invoices(self, invoices: list[InvoiceRecord]) -> OutputFile:
        """Invoice bases for the ERP to invoice."""
        ...


class FileAdapter:
    """CSV or XML files, as the company's settings describe them."""

    system = "pyramid"

    def __init__(self, config: IntegrationConfig):
        self.config = config
        self.file_format = config.file_format

    def _mapping(self, entity: ReadEntity) -> EntityMapping:
        return {"customers": self.config.customers, "parts": self.config.parts, "stock": self.config.stock}[entity]

    def read(self, entity: ReadEntity, content: bytes) -> ReadResult:
        mapping = self._mapping(entity)
        if self.file_format == "xml":
            return files.read_xml(content, mapping.columns, mapping.xml_root, mapping.xml_record)
        return files.read_csv(content, mapping.columns, self.config)

    def write(self, entity: RegisterEntity, records: list[dict]) -> OutputFile:
        mapping = self._mapping(entity)
        fields = _FIELDS[entity]
        lines = [files.formatted(record, fields, mapping.columns, self.config) for record in records]
        if self.file_format == "csv":
            return files.write_csv(lines, mapping.columns, self.config)
        root = Element(mapping.xml_root)
        for values in lines:
            files.xml_record(root, mapping.xml_record, values, mapping.columns)
        return files.xml_file(root, self.config)

    def write_invoices(self, invoices: list[InvoiceRecord]) -> OutputFile:
        mapping = self.config.invoices
        if self.file_format == "csv":
            # One line per row of a basis, with the order's fields on each.
            columns = mapping.order_columns + mapping.line_columns
            lines = []
            for invoice in invoices:
                order = files.formatted(invoice.order, _ORDER_FIELDS, mapping.order_columns, self.config)
                for line in invoice.lines:
                    lines.append({**order, **files.formatted(line, _LINE_FIELDS, mapping.line_columns, self.config)})
            return files.write_csv(lines, columns, self.config)
        root = Element(mapping.xml_root)
        for invoice in invoices:
            order = files.xml_record(
                root, mapping.xml_order,
                files.formatted(invoice.order, _ORDER_FIELDS, mapping.order_columns, self.config),
                mapping.order_columns,
            )
            rows = SubElement(order, mapping.xml_lines)
            for line in invoice.lines:
                files.xml_record(
                    rows, mapping.xml_line,
                    files.formatted(line, _LINE_FIELDS, mapping.line_columns, self.config),
                    mapping.line_columns,
                )
        return files.xml_file(root, self.config)


def adapter_for(config: IntegrationConfig) -> ErpAdapter:
    """The company's adapter. Pyramid takes files; an API adapter is chosen
    here once the company has one."""
    return FileAdapter(config)
