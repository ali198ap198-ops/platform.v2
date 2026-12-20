
import uuid

from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import (
    AfterValidator,
    AwareDatetime,
    BaseModel,
    ConfigDict,
    EmailStr,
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

# A price in kronor excluding VAT, to the öre.
Price = Annotated[
    Decimal, Field(ge=0, le=99_999_999, max_digits=10, decimal_places=2),
]
Percent = Annotated[Decimal, Field(ge=0, le=100, max_digits=5, decimal_places=2)]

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


def _reject_forbidden_characters_in_lot(value: str) -> str:
    char = find_forbidden_character(value)
    if char is not None:
        raise ValueError(
            "Batch or serial number must not contain tabs, line breaks, "
            f"invisible characters or special spaces (found U+{ord(char):04X})"
        )
    return value


# A batch or serial number as printed on the goods: the same rule as an
# article number. Compared case-insensitively (stock_lots.normalized_number).
LotNumber = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=100),
    AfterValidator(_reject_forbidden_characters_in_lot),
]

Tracking = Literal["none", "batch", "serial"]


class LotLine(BaseModel):
    """A batch or serial number and how much of it a document moves."""

    number: LotNumber
    # Always 1 for a serial number.
    quantity: Quantity = Decimal("1")
    # As printed on the goods. Required for a new lot of a part that
    # tracks best-before dates, when it is received or counted.
    best_before: date | None = None


# At most this many lots in one request.
MAX_LOT_LINES = 500

LotLines = Annotated[list[LotLine], Field(min_length=1, max_length=MAX_LOT_LINES)]

LOTS_DO_NOT_ADD_UP = "The quantities of the batches or serial numbers must add up to the quantity"


def check_lots_add_up(lots: list[LotLine] | None, quantity: Decimal) -> None:
    if lots is not None and sum((line.quantity for line in lots), Decimal("0")) != quantity:
        raise ValueError(LOTS_DO_NOT_ADD_UP)


class DocumentLot(BaseModel):
    """A lot moved by a document, and how much of it (positive)."""

    lot_id: uuid.UUID
    number: str
    best_before: date | None
    quantity: QuantityOut


# -------------------------
# Work orders
# -------------------------

WorkOrderStatus = Literal[
    "open", "in_progress", "paused", "completed", "invoiced",
]


WorkOrderPriority = Literal["low", "normal", "high", "urgent"]
ChargeKind = Literal["travel_time", "callout", "mileage"]
PhotoKind = Literal["damage", "nameplate", "finished", "other"]


class WorkOrderCreate(BaseModel):
    # Optional: the next free number is used when it is left out.
    order_number: str | None = Field(default=None, min_length=1, max_length=100)
    description: str | None = None
    machine_id: uuid.UUID | None = None
    assigned_to: uuid.UUID | None = None
    priority: WorkOrderPriority = "normal"
    planned_date: date | None = None
    # The customer's "Er referens" (a name, requisition or PO number).
    customer_reference: str | None = Field(default=None, max_length=100)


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
    priority: WorkOrderPriority = "normal"
    planned_date: date | None = None
    customer_reference: str | None = None
    # The start of the running work session, and the seconds of the
    # finished ones.
    timer_started_at: datetime | None = None
    worked_seconds: int = 0
    billed_hours: Decimal | None = None
    hourly_rate: Decimal | None = None
    completed_at: datetime | None = None
    completed_by: uuid.UUID | None = None
    invoiced_at: datetime | None = None
    invoiced_by: uuid.UUID | None = None
    # When and by whom the work text was written.
    work_text_edited_at: datetime | None = None
    work_text_edited_by: uuid.UUID | None = None


class WorkOrderUpdate(BaseModel):
    """Fields a technician (text) or the office (the rest) may change."""

    work_text: str | None = Field(default=None, max_length=10_000)
    # With work_text: the text the writer started from (the job's text as
    # they last got it), and when they wrote it (the phone's time, for a
    # text saved while offline). When the job's text has changed since, the
    # later of the two wins and the other is kept as a text version.
    work_text_based_on: str | None = Field(default=None, max_length=10_000)
    work_text_edited_at: AwareDatetime | None = None
    description: str | None = Field(default=None, max_length=10_000)
    assigned_to: uuid.UUID | None = None
    billed_hours: Decimal | None = Field(
        default=None, ge=0, le=9999, max_digits=6, decimal_places=2,
    )
    priority: WorkOrderPriority | None = None
    planned_date: date | None = None
    # The office's hourly rate for this order; None for the customer's or
    # the company's.
    hourly_rate: Price | None = None
    machine_id: uuid.UUID | None = None
    customer_reference: str | None = Field(default=None, max_length=100)


class ClockAction(BaseModel):
    """When the button was pressed, for a press saved on the phone while
    offline and sent later. Left out: now. A time ahead of the server's
    clock counts as now; one more than 30 days old is refused."""

    at: AwareDatetime | None = None


class WorkOrderComplete(ClockAction):
    work_text: str | None = Field(default=None, max_length=10_000)


# Most of one kind on one row: a day of travel, ten call-outs, 5 000 km.
CHARGE_LIMITS = {"travel_time": Decimal("24"), "callout": Decimal("10"), "mileage": Decimal("5000")}
CHARGE_STEPS = {"travel_time": Decimal("0.25"), "callout": Decimal("1"), "mileage": Decimal("0.1")}
CHARGE_STEP_TEXT = {
    "travel_time": "Travel time is given in quarter hours",
    "callout": "Call-outs are whole numbers",
    "mileage": "Kilometres have at most one decimal",
}


class WorkOrderChargeCreate(BaseModel):
    kind: ChargeKind
    # Hours, call-outs or kilometres, by kind.
    quantity: Decimal = Field(gt=0, max_digits=8, decimal_places=2)
    note: str | None = Field(default=None, max_length=500)

    @model_validator(mode="after")
    def check_quantity(self):
        if self.quantity > CHARGE_LIMITS[self.kind]:
            raise ValueError(f"At most {CHARGE_LIMITS[self.kind]} on one row")
        if self.quantity % CHARGE_STEPS[self.kind]:
            raise ValueError(CHARGE_STEP_TEXT[self.kind])
        if self.note is not None:
            self.note = self.note.strip() or None
        return self


class WorkSessionResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    # Both None for the time worked before sessions were recorded.
    user_id: uuid.UUID | None
    started_at: datetime | None
    ended_at: datetime | None
    # Up to now for the running session.
    seconds: int


class WorkOrderChargeUpdate(BaseModel):
    """The office's correction of a travel row. unit_price None goes back
    to the company's price for the kind."""

    quantity: Decimal | None = Field(default=None, gt=0, max_digits=8, decimal_places=2)
    unit_price: Price | None = None
    note: str | None = Field(default=None, max_length=500)

    @model_validator(mode="after")
    def clean_note(self):
        if self.note is not None:
            self.note = self.note.strip() or None
        return self


class WorkOrderChargeResponse(BaseModel):
    id: uuid.UUID
    kind: ChargeKind
    quantity: Decimal
    note: str | None
    user_id: uuid.UUID
    created_at: datetime
    # None when no price is set for the kind.
    unit_price: Decimal | None
    # True when the office set this row's price.
    price_adjusted: bool = False
    amount: Decimal | None


class WorkOrderTextVersionResponse(BaseModel):
    """A work text that lost to a concurrent one; see WorkOrderTextVersionDB."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    text: str
    reason: Literal["replaced", "older_edit"]
    written_by: uuid.UUID | None
    written_at: datetime | None
    saved_at: datetime


class WorkOrderPhotoResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    work_order_id: uuid.UUID
    machine_id: uuid.UUID | None
    kind: PhotoKind
    caption: str | None
    width: int
    height: int
    user_id: uuid.UUID
    created_at: datetime


# -------------------------
# Customers and machines
# -------------------------

class CustomerCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    # The customer's number in the ERP (Pyramid); unique in the company.
    customer_number: str | None = Field(default=None, max_length=50)
    phone: str | None = Field(default=None, max_length=50)
    address: str | None = Field(default=None, max_length=255)
    email: EmailStr | None = None
    org_number: str | None = Field(default=None, max_length=20)
    # The customer's own hourly rate; None for the company's.
    hourly_rate: Price | None = None
    parts_discount_percent: Percent = Decimal("0")
    terms: str | None = Field(default=None, max_length=2000)


class CustomerUpdate(BaseModel):
    """Only the fields sent are changed."""

    name: str | None = Field(default=None, min_length=1, max_length=255)
    customer_number: str | None = Field(default=None, max_length=50)
    phone: str | None = Field(default=None, max_length=50)
    address: str | None = Field(default=None, max_length=255)
    email: EmailStr | None = None
    org_number: str | None = Field(default=None, max_length=20)
    hourly_rate: Price | None = None
    parts_discount_percent: Percent | None = None
    terms: str | None = Field(default=None, max_length=2000)


class CustomerResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    customer_number: str | None = None
    phone: str | None
    address: str | None
    email: str | None = None
    org_number: str | None = None
    hourly_rate: Decimal | None = None
    parts_discount_percent: Decimal = Decimal("0")
    terms: str | None = None
    archived_at: datetime | None = None
    created_at: datetime


class MachineCreate(BaseModel):
    machine_number: str = Field(min_length=1, max_length=50)
    model: str = Field(min_length=1, max_length=255)
    registration_number: str | None = Field(default=None, max_length=30)
    year: int | None = Field(default=None, ge=1900, le=2100)
    customer_id: uuid.UUID
    notes: str | None = None


class MachineUpdate(BaseModel):
    """Only the fields sent are changed; customer_id moves the machine to
    another owner."""

    machine_number: str | None = Field(default=None, min_length=1, max_length=50)
    model: str | None = Field(default=None, min_length=1, max_length=255)
    registration_number: str | None = Field(default=None, max_length=30)
    year: int | None = Field(default=None, ge=1900, le=2100)
    customer_id: uuid.UUID | None = None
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
    archived_at: datetime | None = None
    created_at: datetime


class PricesUpdate(BaseModel):
    """The company's prices, excluding VAT. travel_rate None: travel time
    at the hourly rate; callout_fee or mileage_rate None: rows of that kind
    wait for the office to price them."""

    hourly_rate: Price
    travel_rate: Price | None = None
    callout_fee: Price | None = None
    mileage_rate: Price | None = None
    vat_percent: Percent


class CompanyDetails(BaseModel):
    """The company as seller on customer documents. Empty fields are
    printed as "[FYLL I: ...]" placeholders, never guessed."""

    legal_name: str | None = Field(default=None, max_length=200)
    org_number: str | None = Field(default=None, max_length=20)
    vat_number: str | None = Field(default=None, max_length=20)
    f_skatt: bool | None = None
    address: str | None = Field(default=None, max_length=300)
    phone: str | None = Field(default=None, max_length=50)
    email: str | None = Field(default=None, max_length=255)
    bankgiro: str | None = Field(default=None, max_length=20)
    payment_terms: str | None = Field(default=None, max_length=200)


class PricesResponse(PricesUpdate):
    model_config = ConfigDict(from_attributes=True)

    # False while the defaults from the configuration apply.
    configured: bool
    updated_at: datetime | None
    updated_by: uuid.UUID | None


class CompanyDetailsResponse(CompanyDetails):
    # When the logo was last replaced; None: no logo. The app adds it to
    # GET /workshop/company-logo as ?v=, so a new logo is fetched at once.
    logo_version: str | None = None


class CompanyUpdate(BaseModel):
    """Everything on the Företaget page, saved at once."""

    details: CompanyDetails
    prices: PricesUpdate


class CompanyResponse(BaseModel):
    details: CompanyDetailsResponse
    prices: PricesResponse


class WorkOrderLine(BaseModel):
    """Net quantity of one part on a work order, priced for the invoice."""

    part_id: uuid.UUID
    article_number: str
    name: str
    location: str | None
    unit: str
    quantity: QuantityOut
    # The price billed: the office's price on the order, else list_price.
    unit_price: Decimal
    list_price: Decimal
    price_adjusted: bool = False
    # Before the customer's discount on parts.
    amount: Decimal
    # Batches and serial numbers on the order, net of returns.
    lots: list[DocumentLot] = []


class MachineHistoryPart(BaseModel):
    part_id: uuid.UUID
    article_number: str
    name: str
    unit: str
    quantity: QuantityOut


class MachineHistoryEntry(BaseModel):
    """An earlier job on the machine: what was done, the parts fitted and
    the photos taken."""

    work_order_id: uuid.UUID
    order_number: str
    status: str
    completed_at: datetime | None
    completed_by: uuid.UUID | None = None
    text: str | None
    parts: list[MachineHistoryPart] = []
    photos: list[WorkOrderPhotoResponse] = []


InvoiceLineKind = Literal["labor", "travel_time", "callout", "mileage", "part"]


class InvoiceBasisLine(BaseModel):
    kind: InvoiceLineKind
    # The part, or the travel row, the line comes from.
    ref_id: uuid.UUID | None
    article_number: str | None
    description: str
    quantity: QuantityOut
    unit: str
    # None for a travel row without a price.
    unit_price: Decimal | None
    discount_percent: Decimal
    amount: Decimal | None
    # The office set this line's price on the order.
    price_adjusted: bool


class BilledTo(BaseModel):
    """Who and what a frozen basis was billed for, as it was then."""

    customer_name: str | None
    customer_org_number: str | None
    customer_address: str | None
    customer_email: str | None
    customer_terms: str | None
    machine: str | None
    work_text: str | None


class InvoiceFacts(BaseModel):
    """What the invoice basis says besides its rows (billing.work_facts)."""

    customer_number: str | None
    customer_reference: str | None = None
    # What the customer ordered: the order's description.
    order_text: str | None
    # The first and last day work was done.
    work_from: date | None
    work_to: date | None
    technicians: list[str]
    machine_number: str | None
    registration_number: str | None


class InvoiceBasis(BaseModel):
    """The invoice basis: frozen when the order was invoiced, else as it
    stands with today's prices."""

    frozen: bool
    created_at: datetime | None
    created_by: uuid.UUID | None
    lines: list[InvoiceBasisLine]
    # Frozen only: the customer, machine and text as invoiced.
    billed_to: BilledTo | None
    hourly_rate: Decimal
    # Where the hourly rate comes from: "order", "customer", "company", or
    # "frozen" once invoiced.
    rate_source: Literal["order", "customer", "company", "frozen"]
    parts_discount_percent: Decimal
    vat_percent: Decimal
    net_amount: Decimal
    vat_amount: Decimal
    total_amount: Decimal
    # Lines without a price, left out of the amounts.
    unpriced: int


class WorkOrderDetail(BaseModel):
    """Everything a technician needs on site, and the invoice basis."""

    work_order: WorkOrderResponse
    customer: CustomerResponse | None
    machine: MachineResponse | None
    machine_history: list[MachineHistoryEntry]
    lines: list[WorkOrderLine]
    sessions: list[WorkSessionResponse]
    charges: list[WorkOrderChargeResponse]
    photos: list[WorkOrderPhotoResponse]
    # Work texts that lost to a concurrent edit, newest first.
    text_versions: list[WorkOrderTextVersionResponse]
    hourly_rate: Decimal
    # billed_hours once completed, otherwise the running time rounded up
    # to a started quarter.
    hours: Decimal
    labor_amount: Decimal
    parts_amount: Decimal
    # Travel, call-outs and mileage with a price.
    charges_amount: Decimal
    # Rows without a price, left out of the total.
    unpriced_charges: int
    # Excluding VAT; basis has the VAT.
    total_amount: Decimal
    basis: InvoiceBasis
    invoice_facts: InvoiceFacts


class PartPriceSet(BaseModel):
    """The office's price of a part on one order; None for the part's own."""

    unit_price: Price | None


class PartReturnCreate(BaseModel):
    part_id: uuid.UUID
    work_order_id: uuid.UUID
    quantity: Quantity
    # Where the material is put back. Default: the user's vehicle, else
    # the part's default location, else the company's.
    location_id: uuid.UUID | None = None
    # The batches or serial numbers returned, of those on the work order.
    # May be left out when the order holds the part from one lot only.
    lots: LotLines | None = None

    @model_validator(mode="after")
    def check_lots(self):
        check_lots_add_up(self.lots, self.quantity)
        return self


class PartReturnResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    part_id: uuid.UUID
    work_order_id: uuid.UUID
    user_id: uuid.UUID
    quantity: QuantityOut
    location_id: uuid.UUID
    lots: list[DocumentLot] = []
    created_at: datetime


# -------------------------
# Parts
# -------------------------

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
    max_level: QuantityOrZero | None = None
    supplier_id: uuid.UUID | None = None
    supplier_article_number: str | None = Field(default=None, max_length=100)
    lead_time_days: int | None = Field(default=None, ge=0, le=365)
    # Where the part is kept and the initial stock is put. Default: the
    # company's default location.
    default_location_id: uuid.UUID | None = None
    # Batch or serial numbers on every movement. The stock of a tracked
    # part is entered with receipts (which name the lots), not here.
    tracking: Tracking = "none"
    tracks_best_before: bool = False

    @model_validator(mode="after")
    def check_tracking(self):
        check_tracking_rules(self.tracking, self.tracks_best_before, self.whole_units)
        if self.tracking != "none" and self.initial_stock:
            raise ValueError(TRACKED_INITIAL_STOCK)
        return self


TRACKED_INITIAL_STOCK = (
    "The stock of a part with batch or serial numbers is entered with a "
    "receipt that names them"
)
BEST_BEFORE_NEEDS_TRACKING = "Best-before dates need batch or serial numbers"
SERIAL_NEEDS_WHOLE_UNITS = "A part with serial numbers is counted in whole units"


def check_tracking_rules(tracking: str, tracks_best_before: bool, whole_units: bool) -> None:
    if tracks_best_before and tracking == "none":
        raise ValueError(BEST_BEFORE_NEEDS_TRACKING)
    if tracking == "serial" and not whole_units:
        raise ValueError(SERIAL_NEEDS_WHOLE_UNITS)


class PartUpdate(BaseModel):
    """Only the fields sent are changed. purchase_price, min_level,
    max_level, the supplier fields, lead_time_days and default_location_id
    can be cleared with null."""

    name: str | None = Field(default=None, min_length=1, max_length=255)
    description: str | None = None
    unit: Unit | None = None
    whole_units: bool | None = None
    unit_price: Price | None = None
    purchase_price: Price | None = None
    min_level: QuantityOrZero | None = None
    max_level: QuantityOrZero | None = None
    supplier_id: uuid.UUID | None = None
    supplier_article_number: str | None = Field(default=None, max_length=100)
    lead_time_days: int | None = Field(default=None, ge=0, le=365)
    default_location_id: uuid.UUID | None = None
    # Only for a part with batch or serial numbers.
    tracks_best_before: bool | None = None


class LocatedLotLine(LotLine):
    """A lot at a location, when a part's stock is put into lots."""

    location_id: uuid.UUID


class PartTrackingChange(BaseModel):
    """Change how a part is traced.

    From no tracking to batch or serial numbers, `lots` names the lots of
    the stock at every location that holds some: at each location they
    must add up to its balance. Back to no tracking, the lots are merged
    and `lots` is left out. Between batch and serial numbers, the part
    must have no stock in lots.
    """

    tracking: Tracking
    tracks_best_before: bool = False
    lots: Annotated[list[LocatedLotLine], Field(max_length=5000)] = []

    @model_validator(mode="after")
    def check_rules(self):
        if self.tracks_best_before and self.tracking == "none":
            raise ValueError(BEST_BEFORE_NEEDS_TRACKING)
        if self.tracking == "none" and self.lots:
            raise ValueError("Lots are only given when the part gets batch or serial numbers")
        return self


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
    max_level: QuantityOut | None = None
    supplier_id: uuid.UUID | None = None
    supplier_article_number: str | None = None
    lead_time_days: int | None = None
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
    tracking: Tracking = "none"
    tracks_best_before: bool = False
    # The first best-before date among the part's lots in stock.
    earliest_best_before: date | None = None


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
    # Who gets the material: a work order (work_order_id), or the company's
    # standing order for warranty claims or the workshop's own use.
    purpose: Literal["work_order", "warranty", "internal"] = "work_order"
    work_order_id: uuid.UUID | None = None
    quantity: Quantity
    # Where the material is taken from. Default: the user's vehicle, else
    # the part's default location, else the company's.
    location_id: uuid.UUID | None = None
    # Batches or serial numbers taken. Serial numbers must be given; for
    # batches, left out, the lots that expire first are taken (FEFO).
    lots: LotLines | None = None

    @model_validator(mode="after")
    def check_lots(self):
        check_lots_add_up(self.lots, self.quantity)
        if self.purpose == "work_order" and self.work_order_id is None:
            raise ValueError("Choose a work order")
        return self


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
    lots: list[DocumentLot] = []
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
    # Required for a part with batch or serial numbers: every lot
    # received, with its best-before date if the part tracks them.
    lots: LotLines | None = None
    # The purchase order line the delivery is for (a sent order).
    purchase_order_line_id: uuid.UUID | None = None

    @model_validator(mode="after")
    def check_lots(self):
        check_lots_add_up(self.lots, self.quantity)
        return self


class StockReceiptResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    part_id: uuid.UUID
    user_id: uuid.UUID
    quantity: QuantityOut
    reference: str | None
    work_order_id: uuid.UUID | None = None
    purchase_order_line_id: uuid.UUID | None = None
    location_id: uuid.UUID
    lots: list[DocumentLot] = []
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
    # For a part with batch or serial numbers, the counted lot (required):
    # the count is then of that lot at the location. A lot the system does
    # not know is created; best_before is its date.
    lot_number: LotNumber | None = None
    best_before: date | None = None


class ReconciliationReview(BaseModel):
    decision: Literal["approved", "rejected"]


class ReconciliationResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    part_id: uuid.UUID
    location_id: uuid.UUID
    lot_id: uuid.UUID | None = None
    lot_number: str | None = None
    lot_best_before: date | None = None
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
    # Batches or serial numbers moved, as for a withdrawal.
    lots: LotLines | None = None

    @model_validator(mode="after")
    def check_locations(self):
        if self.from_location_id == self.to_location_id:
            raise ValueError("Choose two different locations")
        check_lots_add_up(self.lots, self.quantity)
        return self


class StockTransferResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    part_id: uuid.UUID
    from_location_id: uuid.UUID
    to_location_id: uuid.UUID
    quantity: QuantityOut
    user_id: uuid.UUID
    lots: list[DocumentLot] = []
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
    tracking_change_id: uuid.UUID | None = None
    stock_count_id: uuid.UUID | None = None
    lot_id: uuid.UUID | None = None
    lot_number: str | None = None
    # The work order of a withdrawal or a return.
    work_order_id: uuid.UUID | None = None
    created_at: datetime


# -------------------------
# Batches and serial numbers
# -------------------------

class LotLocationBalance(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    location_id: uuid.UUID
    location_code: str
    quantity: QuantityOut


class StockLotResponse(BaseModel):
    id: uuid.UUID
    part_id: uuid.UUID
    article_number: str
    part_name: str
    number: str
    best_before: date | None
    created_at: datetime
    # Over all locations.
    quantity: QuantityOut
    # Locations where the lot's stock is not zero.
    balances: list[LotLocationBalance]


class LotTraceEvent(BaseModel):
    """One movement of a lot, with the job and customer it went to."""

    id: uuid.UUID
    created_at: datetime
    kind: str
    # Signed: positive in, negative out.
    quantity: QuantityOut
    location_id: uuid.UUID
    location_code: str
    location_name: str
    user_id: uuid.UUID | None
    # The receipt's reference (delivery note, purchase order).
    reference: str | None
    work_order_id: uuid.UUID | None
    order_number: str | None
    order_status: str | None
    customer_name: str | None
    machine_number: str | None
    machine_model: str | None


class LotTraceResponse(BaseModel):
    lot: StockLotResponse
    # Oldest first.
    events: list[LotTraceEvent]


class StockLotUpdate(BaseModel):
    """Correct a lot's best-before date (null: not known)."""

    best_before: date | None


# -------------------------
# Stock counts (inventering)
# -------------------------

StockCountKind = Literal["full", "rolling", "flagged"]
StockCountStatus = Literal["counting", "review", "approved", "cancelled"]
CountReason = Literal[
    "damaged", "expired", "shrinkage", "misplaced", "registration_error", "found", "other",
]

# A rolling count takes this many parts unless told otherwise, and at most
# MAX_ROLLING_PARTS.
DEFAULT_ROLLING_PARTS = 20
MAX_ROLLING_PARTS = 500

# At most this many entries, or lines sent for a recount, in one request.
MAX_COUNT_ENTRIES = 500
MAX_RECOUNT_LINES = 5000

PARTS_ONLY_FOR_ROLLING = "Only a rolling count takes a number of parts"
LINE_OR_PART = "Give either a line of the count or a part and a location"
LOT_ONLY_WITH_PART = "A batch or serial number is given with a part, not with a line"
PART_TO_LINK = "Give the part the goods are"
NOTHING_TO_LINK = "A dismissed item is linked to no part"

# Trimmed; an empty text is stored as NULL.
CountText = Annotated[
    str,
    StringConstraints(strip_whitespace=True, max_length=2000),
    AfterValidator(_blank_to_none),
]

# A count entry: added to what is counted of a line, negative to correct
# an earlier entry; zero records "counted, none there".
SignedQuantity = Annotated[
    Decimal,
    Field(ge=-MAX_QUANTITY, le=MAX_QUANTITY, max_digits=12, decimal_places=3),
    _as_number,
]

UnknownDescription = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=255),
    AfterValidator(_reject_hidden_characters_in_name),
]

UnknownCode = Annotated[
    str,
    StringConstraints(strip_whitespace=True, max_length=100),
    AfterValidator(_blank_to_none),
]

class StockCountCreate(BaseModel):
    name: LocationName
    kind: StockCountKind
    # Counters do not see the expected quantities.
    blind: bool = False
    # The location counted, with every location in it. Default: all.
    location_id: uuid.UUID | None = None
    # A rolling count: how many parts, those counted longest ago first.
    parts: int | None = Field(default=None, ge=1, le=MAX_ROLLING_PARTS)
    # Only these parts: a targeted count, e.g. of parts with negative stock.
    part_ids: list[uuid.UUID] | None = Field(default=None, min_length=1, max_length=500)
    notes: CountText | None = None

    @model_validator(mode="after")
    def check_parts(self):
        if self.parts is not None and self.kind != "rolling":
            raise ValueError(PARTS_ONLY_FOR_ROLLING)
        return self


class StockCountEntryCreate(BaseModel):
    """What was counted of a line, or of a part found where the count did
    not expect it (part_id and location_id, and the lot for a part with
    batch or serial numbers)."""

    line_id: uuid.UUID | None = None
    part_id: uuid.UUID | None = None
    location_id: uuid.UUID | None = None
    lot_number: LotNumber | None = None
    # As printed on the goods; required for a new lot of a part that
    # tracks best-before dates.
    best_before: date | None = None
    quantity: SignedQuantity
    comment: CountText | None = None

    @model_validator(mode="after")
    def check_target(self):
        by_line = self.line_id is not None
        by_part = self.part_id is not None and self.location_id is not None
        if by_line == by_part or (not by_part and (self.part_id or self.location_id)):
            raise ValueError(LINE_OR_PART)
        if by_line and (self.lot_number is not None or self.best_before is not None):
            raise ValueError(LOT_ONLY_WITH_PART)
        return self


class StockCountEntries(BaseModel):
    entries: list[StockCountEntryCreate] = Field(min_length=1, max_length=MAX_COUNT_ENTRIES)


class StockCountLineUpdate(BaseModel):
    """Only the fields sent are changed; null clears one."""

    reason: CountReason | None = None
    note: CountText | None = None


class StockCountRecount(BaseModel):
    line_ids: list[uuid.UUID] = Field(min_length=1, max_length=MAX_RECOUNT_LINES)


class StockCountUnknownCreate(BaseModel):
    location_id: uuid.UUID
    description: UnknownDescription
    # A code read from the goods (barcode, number on the label).
    code: UnknownCode | None = None
    quantity: Quantity


class StockCountUnknownResolve(BaseModel):
    """Link the goods to a part (their quantity is counted on its line at
    the location) or dismiss them."""

    resolution: Literal["linked", "dismissed"]
    part_id: uuid.UUID | None = None
    lot_number: LotNumber | None = None
    best_before: date | None = None
    comment: CountText | None = None

    @model_validator(mode="after")
    def check_part(self):
        if self.resolution == "linked" and self.part_id is None:
            raise ValueError(PART_TO_LINK)
        if self.resolution == "dismissed" and (
            self.part_id is not None or self.lot_number is not None or self.best_before is not None
        ):
            raise ValueError(NOTHING_TO_LINK)
        return self


class StockCountEntryResponse(BaseModel):
    id: uuid.UUID
    round: int
    quantity: QuantityOut
    comment: str | None
    user_id: uuid.UUID
    user_email: str
    created_at: datetime


class StockCountLineResponse(BaseModel):
    id: uuid.UUID
    part_id: uuid.UUID
    article_number: str
    part_name: str
    unit: str
    whole_units: bool
    tracking: Tracking
    location_id: uuid.UUID
    location_code: str
    lot_id: uuid.UUID | None
    lot_number: str | None
    lot_best_before: date | None
    round: int
    found: bool
    recount: bool
    reason: CountReason | None
    note: str | None
    # The sum of this round's entries; null until the line is counted.
    counted: QuantityOut | None
    # Hidden (null) while a blind count is counted, and from counters.
    # expected: the stock when the line was first counted this round.
    expected: QuantityOut | None
    difference: QuantityOut | None
    purchase_price: Decimal | None
    # difference x purchase price, in kronor (a string, like prices);
    # null if either is unknown.
    difference_value: Decimal | None
    # Stock moved in or out of the balance since it was first counted
    # this round (withdrawals during the count); kept at approval.
    moved_since: QuantityOut | None
    # Every entry, earlier rounds included.
    entries: list[StockCountEntryResponse]


class StockCountUnknownResponse(BaseModel):
    id: uuid.UUID
    location_id: uuid.UUID
    location_code: str
    description: str
    code: str | None
    quantity: QuantityOut
    user_id: uuid.UUID
    user_email: str
    created_at: datetime
    resolution: Literal["linked", "dismissed"] | None
    line_id: uuid.UUID | None
    resolved_by: uuid.UUID | None
    resolved_at: datetime | None
    resolution_comment: str | None


class StockCountSummary(BaseModel):
    id: uuid.UUID
    name: str
    kind: StockCountKind
    blind: bool
    location_id: uuid.UUID | None
    status: StockCountStatus
    notes: str | None
    created_by: uuid.UUID
    created_at: datetime
    submitted_by: uuid.UUID | None
    submitted_at: datetime | None
    approved_by: uuid.UUID | None
    approved_at: datetime | None
    cancelled_by: uuid.UUID | None
    cancelled_at: datetime | None
    line_count: int
    counted_count: int
    open_unknown_count: int


class StockCountDetail(StockCountSummary):
    # Whether the caller sees expected quantities and differences.
    shows_expected: bool
    # The caller counted in it, so cannot approve it.
    counted_by_you: bool
    # Sum of the lines' known difference values; null if hidden.
    difference_value: Decimal | None
    lines: list[StockCountLineResponse]
    unknowns: list[StockCountUnknownResponse]


# -------------------------
# Purchasing (inköp)
# -------------------------

class SupplierCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    customer_number: str | None = Field(default=None, max_length=50)
    email: str | None = Field(default=None, max_length=255)
    phone: str | None = Field(default=None, max_length=50)
    notes: str | None = Field(default=None, max_length=2000)


class SupplierUpdate(BaseModel):
    """Only the fields sent are changed; archived true/false archives or
    restores."""

    name: str | None = Field(default=None, max_length=255)
    customer_number: str | None = Field(default=None, max_length=50)
    email: str | None = Field(default=None, max_length=255)
    phone: str | None = Field(default=None, max_length=50)
    notes: str | None = Field(default=None, max_length=2000)
    archived: bool | None = None


class SupplierResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    customer_number: str | None
    email: str | None
    phone: str | None
    notes: str | None
    archived_at: datetime | None
    created_at: datetime


class PurchaseSuggestion(BaseModel):
    part_id: uuid.UUID
    article_number: str
    name: str
    unit: str
    stock: QuantityOut
    # Ordered on sent orders, not yet received.
    on_order: QuantityOut
    min_level: QuantityOut
    max_level: QuantityOut | None
    suggested_quantity: QuantityOut
    supplier_id: uuid.UUID | None
    supplier_name: str | None
    supplier_article_number: str | None
    purchase_price: Decimal | None
    lead_time_days: int | None


class PurchaseOrderLineIn(BaseModel):
    part_id: uuid.UUID
    quantity: Quantity
    # Default: the part's purchase price.
    unit_price: Price | None = None


class PurchaseOrderCreate(BaseModel):
    supplier_id: uuid.UUID
    lines: list[PurchaseOrderLineIn] = Field(min_length=1, max_length=200)
    note: str | None = Field(default=None, max_length=2000)
    expected_date: date | None = None


class PurchaseOrderUpdate(BaseModel):
    """A draft: anything. A sent order: only note and expected_date."""

    supplier_id: uuid.UUID | None = None
    lines: list[PurchaseOrderLineIn] | None = Field(default=None, min_length=1, max_length=200)
    note: str | None = Field(default=None, max_length=2000)
    expected_date: date | None = None


class PurchaseOrderLineResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    part_id: uuid.UUID
    quantity: QuantityOut
    received_quantity: QuantityOut
    unit_price: Decimal | None


class PurchaseOrderResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    number: int
    supplier_id: uuid.UUID
    status: str
    note: str | None
    expected_date: date | None
    created_by: uuid.UUID
    created_at: datetime
    ordered_at: datetime | None
    ordered_by: uuid.UUID | None
    closed_at: datetime | None
    closed_by: uuid.UUID | None
    lines: list[PurchaseOrderLineResponse]


# -------------------------
# Van levels, planned parts, pick list
# -------------------------

class LocationLevelUpdate(BaseModel):
    """Both null removes the level."""

    min_level: QuantityOrZero | None = None
    max_level: QuantityOrZero | None = None


class LocationLevelResponse(BaseModel):
    part_id: uuid.UUID
    article_number: str
    name: str
    unit: str
    min_level: QuantityOut
    max_level: QuantityOut
    stock: QuantityOut
    # Up to the maximum when below the minimum, else 0.
    refill: QuantityOut
    # Where a refill comes from (null: the location is the part's own).
    source_location_id: uuid.UUID | None
    source_stock: QuantityOut


class PlannedPartIn(BaseModel):
    part_id: uuid.UUID
    quantity: Quantity


class PlannedPartsUpdate(BaseModel):
    lines: list[PlannedPartIn] = Field(max_length=100)


class PlannedPartResponse(BaseModel):
    part_id: uuid.UUID
    article_number: str
    name: str
    unit: str
    quantity: QuantityOut
    # Withdrawn minus returned on the job so far.
    on_job: QuantityOut


class PickLine(BaseModel):
    part_id: uuid.UUID
    article_number: str
    name: str
    unit: str
    planned: QuantityOut
    on_job: QuantityOut
    to_pick: QuantityOut
    # Null when the technician has no van.
    van_stock: QuantityOut | None
    source_location_id: uuid.UUID
    source_stock: QuantityOut


class PickListJob(BaseModel):
    work_order_id: uuid.UUID
    order_number: str
    description: str | None
    customer_name: str | None
    assigned_to: uuid.UUID | None
    van_location_id: uuid.UUID | None
    lines: list[PickLine]


class EmailDocument(BaseModel):
    """A work order's document sent by e-mail as a PDF."""

    document: Literal["service_report", "invoice_basis", "job_sheet"]
    to: list[EmailStr] = Field(min_length=1, max_length=10)
    # Replaces the standard greeting; the company's name, phone and e-mail
    # are always added as the signature.
    message: str | None = Field(default=None, max_length=2000)


class EmailSent(BaseModel):
    sent_to: list[str]
    # "smtp": sent; "log": no mail server, only written to the server's log.
    mode: str


class DaySheets(BaseModel):
    day: date


class EmailStatus(BaseModel):
    enabled: bool
    mode: str
