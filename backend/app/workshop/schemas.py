
import uuid

from datetime import datetime
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
)

from app.workshop.part_number_rules import find_forbidden_character


def _reject_forbidden_characters(value: str) -> str:
    # Runs after trimming, so leading/trailing whitespace of any kind has
    # already been removed; see app/workshop/part_number_rules.py.
    char = find_forbidden_character(value)
    if char is not None:
        raise ValueError(
            "Article number must not contain tabs, line breaks, invisible "
            f"characters or special spaces (found U+{ord(char):04X}); "
            "only ordinary spaces are allowed"
        )
    return value


# Leading/trailing whitespace is trimmed; internal ordinary spaces and
# hyphens are kept. Case-insensitive comparison is done by the database
# (part_numbers.normalized_number).
ArticleNumber = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=100),
    AfterValidator(_reject_forbidden_characters),
]


# -------------------------
# Work orders
# -------------------------

WorkOrderStatus = Literal[
    "open", "in_progress", "paused", "completed", "invoiced",
]


class WorkOrderCreate(BaseModel):
    # Optional: the next free number is used when it is left out.
    order_number: str | None = Field(default=None, min_length=1, max_length=100)
    description: str | None = None
    machine_id: uuid.UUID | None = None
    assigned_to: uuid.UUID | None = None


class WorkOrderResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    order_number: str
    description: str | None
    status: str
    created_at: datetime
    machine_id: uuid.UUID | None = None
    assigned_to: uuid.UUID | None = None
    work_text: str | None = None
    timer_started_at: datetime | None = None
    worked_seconds: int = 0
    billed_hours: Decimal | None = None
    completed_at: datetime | None = None
    completed_by: uuid.UUID | None = None
    invoiced_at: datetime | None = None
    invoiced_by: uuid.UUID | None = None


class WorkOrderUpdate(BaseModel):
    """Fields a technician (text) or the office (the rest) may change."""

    work_text: str | None = Field(default=None, max_length=10_000)
    description: str | None = Field(default=None, max_length=10_000)
    assigned_to: uuid.UUID | None = None
    billed_hours: Decimal | None = Field(
        default=None, ge=0, le=9999, max_digits=6, decimal_places=2,
    )


class WorkOrderComplete(BaseModel):
    work_text: str | None = Field(default=None, max_length=10_000)


# -------------------------
# Customers and machines
# -------------------------

class CustomerCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    phone: str | None = Field(default=None, max_length=50)
    address: str | None = Field(default=None, max_length=255)


class CustomerResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    phone: str | None
    address: str | None
    created_at: datetime


class MachineCreate(BaseModel):
    machine_number: str = Field(min_length=1, max_length=50)
    model: str = Field(min_length=1, max_length=255)
    registration_number: str | None = Field(default=None, max_length=30)
    year: int | None = Field(default=None, ge=1900, le=2100)
    customer_id: uuid.UUID
    notes: str | None = None


class MachineResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    machine_number: str
    model: str
    registration_number: str | None
    year: int | None
    customer_id: uuid.UUID
    notes: str | None
    created_at: datetime


class WorkOrderLine(BaseModel):
    """Net quantity of one part on a work order, priced for the invoice."""

    part_id: uuid.UUID
    article_number: str
    name: str
    location: str | None
    quantity: int
    unit_price: Decimal
    amount: Decimal


class MachineHistoryEntry(BaseModel):
    work_order_id: uuid.UUID
    order_number: str
    completed_at: datetime | None
    text: str | None


class WorkOrderDetail(BaseModel):
    """Everything a technician needs on site, and the invoice basis."""

    work_order: WorkOrderResponse
    customer: CustomerResponse | None
    machine: MachineResponse | None
    machine_history: list[MachineHistoryEntry]
    lines: list[WorkOrderLine]
    hourly_rate: Decimal
    # billed_hours once completed, otherwise the running time rounded up
    # to a started quarter.
    hours: Decimal
    labor_amount: Decimal
    parts_amount: Decimal
    total_amount: Decimal


class PartReturnCreate(BaseModel):
    part_id: uuid.UUID
    work_order_id: uuid.UUID
    quantity: int = Field(gt=0)


class PartReturnResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    part_id: uuid.UUID
    work_order_id: uuid.UUID
    user_id: uuid.UUID
    quantity: int
    created_at: datetime


# -------------------------
# Parts
# -------------------------

Location = Annotated[
    str,
    StringConstraints(strip_whitespace=True, to_upper=True, max_length=30),
]

Price = Annotated[
    Decimal, Field(ge=0, le=99_999_999, max_digits=10, decimal_places=2),
]


class PartCreate(BaseModel):
    article_number: ArticleNumber
    name: str = Field(min_length=1, max_length=255)
    description: str | None = None
    initial_stock: int = Field(default=0, ge=0)
    unit_price: Price = Decimal("0")
    location: Location | None = None


class PartUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=255)
    description: str | None = None
    unit_price: Price | None = None
    location: Location | None = None


class RetiredPartNumber(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    number: str
    retired_at: datetime


class PartResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    article_number: str
    name: str
    description: str | None
    stock_quantity: int
    created_at: datetime
    unit_price: Decimal = Decimal("0")
    location: str | None = None
    needs_count: bool = False
    # Active aliases (searchable), and a summary of retired numbers for
    # historical matches: one per normalized number, excluding numbers
    # that are active on this part again.
    aliases: list[str] = []
    retired_numbers: list[RetiredPartNumber] = []


class PartNumberResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    # sequence is deliberately not exposed: it is a platform-wide counter
    # that would reveal activity across tenants. The list is already
    # returned in sequence order.
    id: uuid.UUID
    part_id: uuid.UUID
    number: str
    normalized_number: str
    kind: Literal["primary", "alias"]
    note: str | None
    created_by: uuid.UUID | None
    created_at: datetime
    retired_at: datetime | None
    retired_by: uuid.UUID | None


class PartAliasCreate(BaseModel):
    number: ArticleNumber
    note: str | None = None


class PrimaryNumberChange(BaseModel):
    number: ArticleNumber
    keep_old_as_alias: bool = True
    note: str | None = None


# -------------------------
# Part withdrawals
# -------------------------

class PartWithdrawalCreate(BaseModel):
    part_id: uuid.UUID
    work_order_id: uuid.UUID
    quantity: int = Field(gt=0)


class PartWithdrawalResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    part_id: uuid.UUID
    work_order_id: uuid.UUID
    user_id: uuid.UUID
    quantity: int
    # Part of `quantity` not covered by the recorded stock (flagged for count).
    shortfall: int = 0
    created_at: datetime


# -------------------------
# Stock receipt
# -------------------------

# Largest value of the PostgreSQL integer columns holding quantities.
MAX_QUANTITY = 2_147_483_647


def _blank_to_none(value: str) -> str | None:
    return value or None


# Trimmed; an empty reference is stored as NULL.
ReceiptReference = Annotated[
    str,
    StringConstraints(strip_whitespace=True, max_length=100),
    AfterValidator(_blank_to_none),
]


class StockReceiptCreate(BaseModel):
    part_id: uuid.UUID
    quantity: int = Field(gt=0, le=MAX_QUANTITY)
    # Free text, e.g. delivery note or purchase order number.
    reference: ReceiptReference | None = None
    # Goods ordered for a repair go straight onto this work order.
    work_order_id: uuid.UUID | None = None
    # Shelf to store the goods on; updates the part's location.
    location: Location | None = None


class StockReceiptResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    part_id: uuid.UUID
    user_id: uuid.UUID
    quantity: int
    reference: str | None
    work_order_id: uuid.UUID | None = None
    created_at: datetime


# -------------------------
# Reconciliation
# -------------------------

class WorkshopUserIdentity(BaseModel):
    """Minimal identity of a user that appears in workshop records."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    email: str


class ReconciliationCreate(BaseModel):
    part_id: uuid.UUID
    actual_quantity: int = Field(ge=0)
    notes: str | None = None


class ReconciliationReview(BaseModel):
    decision: Literal["approved", "rejected"]


class ReconciliationResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    part_id: uuid.UUID
    expected_quantity: int
    actual_quantity: int
    status: str
    notes: str | None
    # NULL for reconciliations registered before this was recorded.
    created_by: uuid.UUID | None
    reviewed_by: uuid.UUID | None
    reviewed_at: datetime | None
    created_at: datetime
