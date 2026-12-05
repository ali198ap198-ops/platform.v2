
import uuid

from datetime import datetime
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    PlainSerializer,
    StringConstraints,
    model_validator,
)

from app.workshop.barcodes import barcode_problem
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


# Largest quantity the numeric(12, 3) quantity columns hold.
MAX_QUANTITY = Decimal("999999999.999")

# Quantities travel as JSON numbers: they have at most three decimals and
# are shown, not summed to the cent like money (which stays a string).
_as_number = PlainSerializer(float, return_type=float, when_used="json")

# A quantity in a response.
QuantityOut = Annotated[Decimal, _as_number]

# A quantity in a request: more than zero, at most three decimals. Whether
# the part allows decimals is checked by the services (PartDB.whole_units).
Quantity = Annotated[
    Decimal,
    Field(gt=0, le=MAX_QUANTITY, max_digits=12, decimal_places=3),
    _as_number,
]

# Zero or more: initial stock, counted quantity, minimum level.
QuantityOrZero = Annotated[
    Decimal,
    Field(ge=0, le=MAX_QUANTITY, max_digits=12, decimal_places=3),
    _as_number,
]

Unit = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=10),
]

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
    unit: str
    quantity: QuantityOut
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
    quantity: Quantity
    # Where the material is put back. Default: the user's vehicle, else
    # the part's default location, else the company's.
    location_id: uuid.UUID | None = None


class PartReturnResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    part_id: uuid.UUID
    work_order_id: uuid.UUID
    user_id: uuid.UUID
    quantity: QuantityOut
    location_id: uuid.UUID
    created_at: datetime


# -------------------------
# Parts
# -------------------------

Price = Annotated[
    Decimal, Field(ge=0, le=99_999_999, max_digits=10, decimal_places=2),
]


class PartCreate(BaseModel):
    article_number: ArticleNumber
    name: str = Field(min_length=1, max_length=255)
    description: str | None = None
    initial_stock: QuantityOrZero = Decimal("0")
    unit: Unit = "st"
    whole_units: bool = True
    unit_price: Price = Decimal("0")
    purchase_price: Price | None = None
    min_level: QuantityOrZero | None = None
    # Where the part is kept and the initial stock is put. Default: the
    # company's default location.
    default_location_id: uuid.UUID | None = None


class PartUpdate(BaseModel):
    """Only the fields sent are changed. purchase_price, min_level and
    default_location_id can be cleared with null."""

    name: str | None = Field(default=None, min_length=1, max_length=255)
    description: str | None = None
    unit: Unit | None = None
    whole_units: bool | None = None
    unit_price: Price | None = None
    purchase_price: Price | None = None
    min_level: QuantityOrZero | None = None
    default_location_id: uuid.UUID | None = None


# A barcode as scanned or typed: trimmed, the same characters as an
# article number.
BarcodeText = ArticleNumber

Package = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=30),
]


# The same names as models.BARCODE_SYMBOLOGIES (checked by a test).
BarcodeSymbology = Literal[
    "ean13", "ean8", "upca", "code128", "code39", "qr", "datamatrix", "other",
]


class PartBarcodeCreate(BaseModel):
    code: BarcodeText
    symbology: BarcodeSymbology
    # What the code is printed on, e.g. "kartong"; empty for a single unit.
    package: Package | None = None
    # Units of the part per scan.
    factor: Quantity = Decimal("1")

    @model_validator(mode="after")
    def check_code(self):
        problem = barcode_problem(self.symbology, self.code)
        if problem:
            raise ValueError(problem)
        return self


class PartBarcodeResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    part_id: uuid.UUID
    code: str
    symbology: str
    package: str | None
    factor: QuantityOut
    created_by: uuid.UUID | None
    created_at: datetime


class RetiredPartNumber(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    number: str
    retired_at: datetime


class PartBalance(BaseModel):
    """Stock of the part at one location."""

    model_config = ConfigDict(from_attributes=True)

    location_id: uuid.UUID
    location_code: str
    quantity: QuantityOut
    needs_count: bool


class PartResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    article_number: str
    name: str
    description: str | None
    # Total over all locations; below zero when more was taken than the
    # system knew of.
    stock_quantity: QuantityOut
    created_at: datetime
    unit: str = "st"
    whole_units: bool = True
    unit_price: Decimal = Decimal("0")
    purchase_price: Decimal | None = None
    min_level: QuantityOut | None = None
    below_minimum: bool = False
    default_location_id: uuid.UUID | None = None
    # Code of the default location, shown as the part's shelf.
    location: str | None = None
    # Some location is flagged for a count.
    needs_count: bool = False
    # Locations that hold stock of the part or are flagged.
    stock_balances: list[PartBalance] = []
    has_image: bool = False
    # Changes with every new image; use it to refetch the image.
    image_file: str | None = None
    barcodes: list[PartBarcodeResponse] = []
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
    quantity: Quantity
    # Where the material is taken from. Default: the user's vehicle, else
    # the part's default location, else the company's.
    location_id: uuid.UUID | None = None


class PartWithdrawalResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    part_id: uuid.UUID
    work_order_id: uuid.UUID
    user_id: uuid.UUID
    quantity: QuantityOut
    location_id: uuid.UUID
    # Part of `quantity` not covered by the location's recorded stock (the
    # location is flagged for a count).
    shortfall: QuantityOut = Decimal("0")
    created_at: datetime


# -------------------------
# Stock receipt
# -------------------------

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
    quantity: Quantity
    # Free text, e.g. delivery note or purchase order number.
    reference: ReceiptReference | None = None
    # Goods ordered for a repair go straight onto this work order.
    work_order_id: uuid.UUID | None = None
    # Where the goods are put. Default: the part's default location, else
    # the company's.
    location_id: uuid.UUID | None = None


class StockReceiptResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    part_id: uuid.UUID
    user_id: uuid.UUID
    quantity: QuantityOut
    reference: str | None
    work_order_id: uuid.UUID | None = None
    location_id: uuid.UUID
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
    actual_quantity: QuantityOrZero
    notes: str | None = None
    # The counted location. Default: the part's default location, else
    # the company's.
    location_id: uuid.UUID | None = None


class ReconciliationReview(BaseModel):
    decision: Literal["approved", "rejected"]


class ReconciliationResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    part_id: uuid.UUID
    location_id: uuid.UUID
    expected_quantity: QuantityOut
    actual_quantity: QuantityOut
    status: str
    notes: str | None
    # NULL for reconciliations registered before this was recorded.
    created_by: uuid.UUID | None
    reviewed_by: uuid.UUID | None
    reviewed_at: datetime | None
    created_at: datetime


# -------------------------
# Locations, balances, transfers and the ledger
# -------------------------

LocationKind = Literal["warehouse", "zone", "shelf", "bin", "vehicle"]


def _reject_hidden_characters(value: str) -> str:
    char = find_forbidden_character(value)
    if char is not None:
        raise ValueError(
            "Code must not contain tabs, line breaks, invisible characters "
            f"or special spaces (found U+{ord(char):04X})"
        )
    return value


def _reject_hidden_characters_in_name(value: str) -> str:
    char = find_forbidden_character(value)
    if char is not None:
        raise ValueError(
            "Name must not contain tabs, line breaks, invisible characters "
            f"or special spaces (found U+{ord(char):04X})"
        )
    return value


# Stored in upper case, e.g. "14B" or "BIL-3".
LocationCode = Annotated[
    str,
    StringConstraints(strip_whitespace=True, to_upper=True, min_length=1, max_length=30),
    AfterValidator(_reject_hidden_characters),
]

LocationName = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=100),
    AfterValidator(_reject_hidden_characters_in_name),
]


class StockLocationCreate(BaseModel):
    kind: LocationKind
    code: LocationCode
    name: LocationName
    parent_id: uuid.UUID | None = None
    # The van's technician; required for a vehicle, refused otherwise.
    technician_id: uuid.UUID | None = None


class StockLocationUpdate(BaseModel):
    """Only the fields sent are changed. The kind never changes."""

    code: LocationCode | None = None
    name: LocationName | None = None
    parent_id: uuid.UUID | None = None
    technician_id: uuid.UUID | None = None


class StockLocationResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    kind: str
    code: str
    name: str
    # "Huvudlager › Zon A › Hylla 14B"
    path: str
    parent_id: uuid.UUID | None
    technician_id: uuid.UUID | None
    is_default: bool
    created_at: datetime
    archived_at: datetime | None


class StockBalanceResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    part_id: uuid.UUID
    location_id: uuid.UUID
    quantity: QuantityOut
    needs_count: bool
    updated_at: datetime


class StockTransferCreate(BaseModel):
    part_id: uuid.UUID
    from_location_id: uuid.UUID
    to_location_id: uuid.UUID
    quantity: Quantity

    @model_validator(mode="after")
    def check_locations(self):
        if self.from_location_id == self.to_location_id:
            raise ValueError("Choose two different locations")
        return self


class StockTransferResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    part_id: uuid.UUID
    from_location_id: uuid.UUID
    to_location_id: uuid.UUID
    quantity: QuantityOut
    user_id: uuid.UUID
    created_at: datetime


class StockMovementResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    # Ledger order; pass the last one as before_sequence for the next page.
    sequence: int
    part_id: uuid.UUID
    location_id: uuid.UUID
    kind: str
    # Signed: positive in, negative out.
    quantity: QuantityOut
    balance_after: QuantityOut
    # NULL for opening balances from the move to locations.
    user_id: uuid.UUID | None
    receipt_id: uuid.UUID | None
    withdrawal_id: uuid.UUID | None
    return_id: uuid.UUID | None
    transfer_id: uuid.UUID | None
    reconciliation_id: uuid.UUID | None
    created_at: datetime
