"""Requests and responses of /workshop/integration."""

import uuid

from datetime import date, datetime
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, Field

from app.workshop.integration.settings import IntegrationConfig


class FieldInfo(BaseModel):
    name: str
    kind: str
    key: bool
    required: bool


class IntegrationSettings(BaseModel):
    # False until the company saves its own; the defaults are shown.
    configured: bool
    system: str
    config: IntegrationConfig
    # Orders invoiced before this day are never exported. None: invoice
    # bases are not exported yet.
    export_invoices_from: date | None
    updated_at: datetime | None
    updated_by: uuid.UUID | None
    # The fields that can be mapped, per kind of record.
    fields: dict[str, list[FieldInfo]]


class IntegrationSettingsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    config: IntegrationConfig
    export_invoices_from: date | None = None


class IntegrationRun(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    system: str
    direction: str
    entity: str
    file_format: str
    dry_run: bool
    status: str
    file_name: str
    file_size: int
    summary: dict
    has_file: bool
    repeat_of: uuid.UUID | None
    created_by: uuid.UUID
    created_at: datetime


class IntegrationRunDetail(IntegrationRun):
    file_sha256: str
    # [{"row": 5, "field": "unit_price", "column": "Pris", "code": "invalid_number", "value": "12,3x"}]
    errors: list[dict]
    # [{"row": 2, "action": "updated", "key": "K100", "name": "...", "fields": {"phone": {"from": .., "to": ..}}}]
    changes: list[dict]
    # An export of invoice bases: its orders.
    order_numbers: list[str] = Field(default_factory=list)


class PendingInvoice(BaseModel):
    work_order_id: uuid.UUID
    order_number: str
    invoiced_at: datetime
    customer_name: str | None
    customer_number: str | None
    total_amount: Decimal
    # Why it cannot be exported yet: "no_customer" or "no_customer_number".
    problem: str | None


class PendingInvoices(BaseModel):
    export_invoices_from: date | None
    orders: list[PendingInvoice]
