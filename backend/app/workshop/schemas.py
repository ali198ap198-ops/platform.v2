
import uuid

from datetime import datetime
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

class WorkOrderCreate(BaseModel):
    order_number: str = Field(min_length=1, max_length=100)
    description: str | None = None


class WorkOrderResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    order_number: str
    description: str | None
    status: str
    created_at: datetime


# -------------------------
# Parts
# -------------------------

class PartCreate(BaseModel):
    article_number: ArticleNumber
    name: str = Field(min_length=1, max_length=255)
    description: str | None = None
    initial_stock: int = Field(default=0, ge=0)


class PartUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=255)
    description: str | None = None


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


class StockReceiptResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    part_id: uuid.UUID
    user_id: uuid.UUID
    quantity: int
    reference: str | None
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
