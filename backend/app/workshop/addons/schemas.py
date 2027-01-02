"""What the add-ons are sent."""

import uuid

from datetime import date
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import BaseModel, Field, StringConstraints, model_validator

from app.workshop.schemas import Quantity


Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
ShortText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
Amount = Annotated[Decimal, Field(ge=0, le=Decimal("99999999.99"), decimal_places=2)]
Positive = Annotated[Decimal, Field(gt=0, le=Decimal("99999999.99"), decimal_places=2)]


class Switch(BaseModel):
    enabled: bool


class DocumentLine(BaseModel):
    part_id: uuid.UUID
    quantity: Quantity
    unit: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=10)]


class BasisDocument(BaseModel):
    """What the office has read in the other system."""

    kind: Literal["received", "invoice", "credit"]
    system: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=50)]
    reference: ShortText
    document_date: date | None = None
    net_amount: Amount | None = None
    note: Text | None = None
    lines: list[DocumentLine] = Field(max_length=500)


class Reason(BaseModel):
    reason: Text


class BasisDecision(BaseModel):
    part_id: uuid.UUID
    kind: Literal["supplement", "included", "rejected"]
    quantity: Quantity
    # What was on the screen: 409 if anything has changed since.
    version: Annotated[str, Field(max_length=64)]
    reason: Text | None = None

    @model_validator(mode="after")
    def says_why(self):
        if self.kind != "supplement" and not self.reason:
            raise ValueError("Give a reason")
        return self


class Question(BaseModel):
    part_id: uuid.UUID | None = None
    question: Text


class Answer(BaseModel):
    answer: Literal["used", "not_used", "customer_supplied", "other_order", "unsure"]
    quantity: Quantity | None = None
    comment: Text | None = None

    @model_validator(mode="after")
    def says_how_much(self):
        if self.answer == "used" and self.quantity is None:
            raise ValueError("Give the quantity that was used")
        return self



# -------------------------
# The floor
# -------------------------

class LinkedReturn(BaseModel):
    withdrawal_id: uuid.UUID
    quantity: Quantity
    reason: Text
    # Default: where it was taken.
    location_id: uuid.UUID | None = None
    lot_number: ShortText | None = None


class ShipmentLine(BaseModel):
    part_id: uuid.UUID
    quantity: Quantity


class Shipment(BaseModel):
    from_location_id: uuid.UUID
    to_location_id: uuid.UUID
    note: Text | None = None
    lines: list[ShipmentLine] = Field(min_length=1, max_length=100)


class ArrivedLine(BaseModel):
    id: uuid.UUID
    quantity: Quantity


class ShipmentReceipt(BaseModel):
    lines: list[ArrivedLine] | None = Field(default=None, max_length=100)


# -------------------------
# The machine
# -------------------------

class MachineFacts(BaseModel):
    serial_number: ShortText | None = None
    meter_hours: Annotated[int, Field(ge=0, le=10_000_000)] | None = None


class PayerShare(BaseModel):
    scope: Literal["labor", "external", "travel", "material"]
    payer: Literal["warranty", "agreement", "internal"]
    percent: Annotated[Decimal, Field(gt=0, le=100, decimal_places=2)]
    rule: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]


class Payers(BaseModel):
    shares: list[PayerShare] = Field(max_length=12)


class Claim(BaseModel):
    supplier: Name
    reference: ShortText | None = None
    grounds: Text
    requested_amount: Positive


class ClaimEvent(BaseModel):
    """sent, decided (amount = what was approved, 0 = nothing), paid
    (amount = what came), closed or a comment."""

    kind: Literal["sent", "decided", "paid", "closed", "comment"]
    amount: Amount | None = None
    comment: Text | None = None

    @model_validator(mode="after")
    def says_how_much(self):
        if self.kind in ("decided", "paid") and self.amount is None:
            raise ValueError("Give the amount")
        return self


# -------------------------
# Articles
# -------------------------

class NumberRow(BaseModel):
    number: ShortText
    supplier: Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)] | None = None


class NumberRows(BaseModel):
    rows: list[NumberRow] = Field(min_length=1, max_length=500)


# -------------------------
# Kits and quotes
# -------------------------

class KitLine(BaseModel):
    part_id: uuid.UUID
    quantity: Quantity
    substitute_for: uuid.UUID | None = None


class Kit(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=150)]
    model: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)]
    serial_from: ShortText | None = None
    serial_to: ShortText | None = None
    interval_hours: Annotated[int, Field(gt=0, le=1_000_000)] | None = None
    source: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)] | None = None
    lines: list[KitLine] = Field(min_length=1, max_length=200)


class KitUse(BaseModel):
    work_order_id: uuid.UUID
    # Part in the kit -> the approved substitute taken instead.
    substitutes: dict[uuid.UUID, uuid.UUID] = {}


class QuoteLine(BaseModel):
    kind: Literal["labor", "part", "other"]
    part_id: uuid.UUID | None = None
    replaces_part_id: uuid.UUID | None = None
    description: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)] | None = None
    quantity: Quantity
    # Left out: today's price of the part, or the order's hourly rate.
    unit_price: Annotated[Decimal, Field(ge=0, le=Decimal("99999999.99"), decimal_places=2)] | None = None

    @model_validator(mode="after")
    def names_what(self):
        if (self.kind == "part") != (self.part_id is not None):
            raise ValueError("A part row names a part, and only a part row")
        if self.kind == "other" and (not self.description or self.unit_price is None):
            raise ValueError("Give a description and a price")
        return self


class Quote(BaseModel):
    note: Text | None = None
    lines: list[QuoteLine] = Field(min_length=1, max_length=200)


class QuoteDecision(BaseModel):
    """What the customer said, who said it and how."""

    status: Literal["approved", "rejected"]
    name: Name
    how: Text


class Identified(BaseModel):
    # None: it stays unidentified.
    part_id: uuid.UUID | None = None
    comment: Text | None = None
