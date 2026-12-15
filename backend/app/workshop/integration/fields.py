"""The fields Fältkoll exchanges with the ERP, per kind of record.

The settings map each field to a column (CSV) or an element (XML) of the
ERP's files. Only the fields listed here can be mapped.
"""

from dataclasses import dataclass
from typing import Literal


FieldKind = Literal["text", "email", "money", "percent", "quantity", "date"]


@dataclass(frozen=True)
class Field:
    name: str
    kind: FieldKind = "text"
    # The longest text the database keeps.
    max_length: int | None = None
    # The key that finds the record on import, and must be mapped.
    key: bool = False
    # Must be mapped (the key is always required).
    required: bool = False


CUSTOMER_FIELDS = (
    Field("customer_number", max_length=50, key=True),
    Field("name", max_length=255, required=True),
    Field("org_number", max_length=20),
    Field("address", max_length=255),
    Field("phone", max_length=50),
    Field("email", "email", max_length=255),
    Field("hourly_rate", "money"),
    Field("parts_discount_percent", "percent"),
    Field("terms", max_length=2000),
)

PART_FIELDS = (
    Field("article_number", max_length=100, key=True),
    Field("name", max_length=255),
    Field("description", max_length=2000),
    Field("unit", max_length=10),
    Field("unit_price", "money"),
    Field("purchase_price", "money"),
)

# The ERP's stock balance per article, read to compare with Fältkoll's
# (main store and vans together). Nothing is changed by it.
STOCK_FIELDS = (
    Field("article_number", max_length=100, key=True),
    Field("quantity", "quantity", required=True),
)

# An exported invoice basis: the order (repeated on every row of a CSV
# file) and its rows.
INVOICE_ORDER_FIELDS = (
    Field("order_number", key=True),
    Field("customer_number", required=True),
    Field("invoice_date", "date"),
    Field("completed_date", "date"),
    # The first and last day work was done, from the work sessions.
    Field("work_from_date", "date"),
    Field("work_to_date", "date"),
    Field("customer_name"),
    Field("org_number"),
    Field("address"),
    Field("email"),
    Field("terms"),
    # The customer's "Er referens" on the order.
    Field("customer_reference", max_length=100),
    Field("machine"),
    Field("machine_number"),
    Field("registration_number"),
    # What the customer ordered, and what was done.
    Field("order_text"),
    Field("work_text"),
    Field("technicians"),
    Field("net_amount", "money"),
    Field("vat_percent", "percent"),
    Field("vat_amount", "money"),
    Field("total_amount", "money"),
)

INVOICE_LINE_FIELDS = (
    Field("line_number", "quantity"),
    # Arbete, Resor or Material: what the row is, for the ERP's accounts.
    Field("line_type"),
    Field("article_number", required=True),
    Field("description"),
    Field("quantity", "quantity", required=True),
    Field("unit"),
    Field("unit_price", "money"),
    Field("discount_percent", "percent"),
    Field("amount", "money"),
)

FIELDS = {
    "customers": CUSTOMER_FIELDS,
    "parts": PART_FIELDS,
    "stock": STOCK_FIELDS,
    "invoice_orders": INVOICE_ORDER_FIELDS,
    "invoice_lines": INVOICE_LINE_FIELDS,
}


def by_name(fields: tuple[Field, ...]) -> dict[str, Field]:
    return {field.name: field for field in fields}
