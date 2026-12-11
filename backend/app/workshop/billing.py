"""Prices and the invoice basis of a work order.

A price comes, first found first:

- labour: the office's rate on the order, the customer's rate, the
  company's rate;
- a travel row: the office's price on the row, else the company's price
  for the kind (travel time at the order's hourly rate when the company
  has no travel rate; call-outs and mileage unpriced when it has no price);
- a part: the office's price on the order, else the part's sales price,
  less the customer's discount on parts.

The company's prices are its workshop_settings row, else the defaults from
the configuration. The basis is computed while the order is open or waits
for invoicing, and frozen in invoice_bases when the office marks it
invoiced; after that it never changes.
"""

import uuid

from dataclasses import dataclass
from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.audit.service import AuditAction, record
from app.core.config import settings
from app.workshop.common import commit, now
from app.workshop.models import (
    CustomerDB,
    InvoiceBasisDB,
    InvoiceBasisLineDB,
    MachineDB,
    WorkOrderChargeDB,
    WorkOrderDB,
    WorkOrderPartPriceDB,
    WorkshopSettingsDB,
)


CENT = Decimal("0.01")
HUNDRED = Decimal("100")

# The texts of the rows, as the customer reads them on the invoice.
LINE_TEXT = {
    "labor": "Arbete",
    "travel_time": "Restid",
    "callout": "Framkörning",
    "mileage": "Milersättning",
}
LINE_UNIT = {"labor": "h", "travel_time": "h", "callout": "st", "mileage": "km"}

# The categories of the invoice basis, in the order they are shown: the
# work, travel (restid, framkörning, mil) and material (the parts used).
CATEGORY_TEXT = {"labor": "Arbete", "travel": "Resor", "material": "Material"}


def line_category(kind: str) -> str:
    if kind == "labor":
        return "labor"
    if kind == "part":
        return "material"
    return "travel"


def grouped_lines(lines: list[dict]) -> list[dict]:
    """The basis rows per category, in a fixed order, with the sum of the
    priced rows; empty categories are left out."""
    groups = []
    for category, title in CATEGORY_TEXT.items():
        rows = [line for line in lines if line_category(line["kind"]) == category]
        if rows:
            subtotal = sum((Decimal(line["amount"]) for line in rows if line["amount"] is not None), Decimal("0"))
            groups.append({"category": category, "title": title, "lines": rows, "subtotal": money(subtotal)})
    return groups


def money(value: Decimal) -> Decimal:
    """Rounded to whole öre, halves up, as on an invoice."""
    return Decimal(value).quantize(CENT, ROUND_HALF_UP)


def _decimal(value: float | None) -> Decimal | None:
    return None if value is None else money(Decimal(str(value)))


@dataclass(frozen=True)
class Prices:
    """The company's prices, excluding VAT, and its VAT rate."""

    hourly_rate: Decimal
    travel_rate: Decimal | None
    callout_fee: Decimal | None
    mileage_rate: Decimal | None
    vat_percent: Decimal
    # False while the company uses the defaults from the configuration.
    configured: bool = False
    updated_at: datetime | None = None
    updated_by: uuid.UUID | None = None


def company_prices(db: Session, tenant_id: uuid.UUID) -> Prices:
    row = db.get(WorkshopSettingsDB, tenant_id)
    if row is not None:
        return Prices(
            hourly_rate=row.hourly_rate, travel_rate=row.travel_rate, callout_fee=row.callout_fee,
            mileage_rate=row.mileage_rate, vat_percent=row.vat_percent, configured=True,
            updated_at=row.updated_at, updated_by=row.updated_by,
        )
    return Prices(
        hourly_rate=_decimal(settings.WORKSHOP_HOURLY_RATE),
        travel_rate=_decimal(settings.WORKSHOP_TRAVEL_RATE),
        callout_fee=_decimal(settings.WORKSHOP_CALLOUT_FEE),
        mileage_rate=_decimal(settings.WORKSHOP_MILEAGE_RATE),
        vat_percent=_decimal(settings.WORKSHOP_VAT_PERCENT),
    )


def order_rate(work_order: WorkOrderDB, customer: CustomerDB | None, prices: Prices) -> tuple[Decimal, str]:
    """The hourly rate of the order and where it comes from: "order",
    "customer" or "company"."""
    if work_order.hourly_rate is not None:
        return work_order.hourly_rate, "order"
    if customer is not None and customer.hourly_rate is not None:
        return customer.hourly_rate, "customer"
    return prices.hourly_rate, "company"


def charge_price(charge: WorkOrderChargeDB, prices: Prices, hourly_rate: Decimal) -> Decimal | None:
    if charge.unit_price is not None:
        return charge.unit_price
    if charge.kind == "travel_time":
        return prices.travel_rate if prices.travel_rate is not None else hourly_rate
    return prices.callout_fee if charge.kind == "callout" else prices.mileage_rate


def charge_rows(charges: list[WorkOrderChargeDB], prices: Prices, hourly_rate: Decimal) -> list[dict]:
    rows = []
    for charge in charges:
        price = charge_price(charge, prices, hourly_rate)
        rows.append({
            "id": charge.id,
            "kind": charge.kind,
            "quantity": charge.quantity,
            "note": charge.note,
            "user_id": charge.user_id,
            "created_at": charge.created_at,
            "unit_price": price,
            "price_adjusted": charge.unit_price is not None,
            "amount": None if price is None else money(price * charge.quantity),
        })
    return rows


def machine_and_customer(
    db: Session, tenant_id: uuid.UUID, work_order: WorkOrderDB,
) -> tuple[MachineDB | None, CustomerDB | None]:
    if work_order.machine_id is None:
        return None, None
    machine = db.scalar(
        select(MachineDB).where(MachineDB.id == work_order.machine_id, MachineDB.tenant_id == tenant_id)
    )
    customer = db.scalar(
        select(CustomerDB).where(CustomerDB.id == machine.customer_id, CustomerDB.tenant_id == tenant_id)
    ) if machine is not None else None
    return machine, customer


def part_prices(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID) -> dict[uuid.UUID, Decimal]:
    """Part id -> the office's price of it on the order."""
    return {
        row.part_id: row.unit_price
        for row in db.scalars(
            select(WorkOrderPartPriceDB).where(
                WorkOrderPartPriceDB.tenant_id == tenant_id,
                WorkOrderPartPriceDB.work_order_id == work_order_id,
            )
        )
    }


def compute_basis(
    *,
    prices: Prices,
    hours: Decimal,
    hourly_rate: Decimal,
    rate_source: str,
    customer: CustomerDB | None,
    charges: list[dict],
    lines: list[dict],
) -> dict:
    """The invoice basis as it stands: the labour, each travel row (in the
    order they were added) and each part (as `lines` lists them, with the
    office's price already applied), with the customer's discount on parts
    and VAT."""
    discount = customer.parts_discount_percent if customer is not None else Decimal("0")
    rows = [{
        "kind": "labor", "ref_id": None, "article_number": None, "description": LINE_TEXT["labor"],
        "quantity": hours, "unit": LINE_UNIT["labor"], "unit_price": hourly_rate,
        "discount_percent": Decimal("0"), "amount": money(hours * hourly_rate),
        "price_adjusted": rate_source == "order",
    }]
    for charge in charges:
        text = LINE_TEXT[charge["kind"]] + (f", {charge['note']}" if charge["note"] else "")
        rows.append({
            "kind": charge["kind"], "ref_id": charge["id"], "article_number": None, "description": text,
            "quantity": charge["quantity"], "unit": LINE_UNIT[charge["kind"]],
            "unit_price": charge["unit_price"], "discount_percent": Decimal("0"),
            "amount": charge["amount"], "price_adjusted": charge["price_adjusted"],
        })
    for line in lines:
        gross = line["unit_price"] * line["quantity"]
        rows.append({
            "kind": "part", "ref_id": line["part_id"], "article_number": line["article_number"],
            "description": line["name"], "quantity": line["quantity"], "unit": line["unit"],
            "unit_price": line["unit_price"], "discount_percent": discount,
            "amount": money(gross * (HUNDRED - discount) / HUNDRED),
            "price_adjusted": line["price_adjusted"],
        })
    net = sum((row["amount"] for row in rows if row["amount"] is not None), Decimal("0"))
    vat = money(net * prices.vat_percent / HUNDRED)
    return {
        "frozen": False,
        "created_at": None,
        "created_by": None,
        "lines": rows,
        "billed_to": None,
        "hourly_rate": hourly_rate,
        "rate_source": rate_source,
        "parts_discount_percent": discount,
        "vat_percent": prices.vat_percent,
        "net_amount": money(net),
        "vat_amount": vat,
        "total_amount": money(net) + vat,
        "unpriced": sum(1 for row in rows if row["amount"] is None),
    }


def frozen_basis(basis: InvoiceBasisDB) -> dict:
    """A frozen basis in the same shape as compute_basis."""
    labor = next((line for line in basis.lines if line.kind == "labor"), None)
    parts = [line for line in basis.lines if line.kind == "part"]
    return {
        "frozen": True,
        "created_at": basis.created_at,
        "created_by": basis.created_by,
        "lines": [
            {
                "kind": line.kind, "ref_id": line.ref_id, "article_number": line.article_number,
                "description": line.description, "quantity": line.quantity, "unit": line.unit,
                "unit_price": line.unit_price, "discount_percent": line.discount_percent,
                "amount": line.amount, "price_adjusted": line.price_adjusted,
            }
            for line in basis.lines
        ],
        "billed_to": {
            "customer_name": basis.customer_name, "customer_org_number": basis.customer_org_number,
            "customer_address": basis.customer_address, "customer_email": basis.customer_email,
            "customer_terms": basis.customer_terms, "machine": basis.machine, "work_text": basis.work_text,
        },
        "hourly_rate": labor.unit_price if labor is not None else Decimal("0"),
        "rate_source": "frozen",
        "parts_discount_percent": parts[0].discount_percent if parts else Decimal("0"),
        "vat_percent": basis.vat_percent,
        "net_amount": basis.net_amount,
        "vat_amount": basis.vat_amount,
        "total_amount": basis.total_amount,
        "unpriced": 0,
    }


def freeze(
    db: Session, tenant_id: uuid.UUID, work_order: WorkOrderDB, user_id: uuid.UUID,
    basis: dict, machine: MachineDB | None, customer: CustomerDB | None,
) -> InvoiceBasisDB:
    """Store the basis as it is now. Every row must have a price."""
    frozen = InvoiceBasisDB(
        tenant_id=tenant_id,
        work_order_id=work_order.id,
        order_number=work_order.order_number,
        customer_id=customer.id if customer is not None else None,
        customer_name=customer.name if customer is not None else None,
        customer_org_number=customer.org_number if customer is not None else None,
        customer_address=customer.address if customer is not None else None,
        customer_email=customer.email if customer is not None else None,
        customer_terms=customer.terms if customer is not None else None,
        machine=describe_machine(machine),
        work_text=work_order.work_text,
        vat_percent=basis["vat_percent"],
        net_amount=basis["net_amount"],
        vat_amount=basis["vat_amount"],
        total_amount=basis["total_amount"],
        created_by=user_id,
    )
    db.add(frozen)
    db.flush()
    for position, line in enumerate(basis["lines"], start=1):
        db.add(InvoiceBasisLineDB(
            tenant_id=tenant_id, basis_id=frozen.id, position=position, kind=line["kind"],
            ref_id=line["ref_id"], article_number=line["article_number"],
            description=line["description"], quantity=line["quantity"], unit=line["unit"],
            unit_price=line["unit_price"], discount_percent=line["discount_percent"],
            amount=line["amount"], price_adjusted=line["price_adjusted"],
        ))
    return frozen


def describe_machine(machine: MachineDB | None) -> str | None:
    """For example "MK-0877 Scania R450, KLM 482"."""
    if machine is None:
        return None
    text = f"{machine.machine_number} {machine.model}"
    return f"{text}, {machine.registration_number}" if machine.registration_number else text


def basis_of(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID) -> InvoiceBasisDB | None:
    return db.scalar(
        select(InvoiceBasisDB).where(
            InvoiceBasisDB.tenant_id == tenant_id, InvoiceBasisDB.work_order_id == work_order_id,
        )
    )


PRICE_FIELDS = ("hourly_rate", "travel_rate", "callout_fee", "mileage_rate", "vat_percent")


def update_prices(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID, data) -> Prices:
    """Set the company's prices. Logged with every price before and after,
    since they change what open and waiting orders are billed."""
    try:
        before = company_prices(db, tenant_id)
        row = db.get(WorkshopSettingsDB, tenant_id, with_for_update=True)
        if row is None:
            row = WorkshopSettingsDB(tenant_id=tenant_id)
            db.add(row)
        changes = {}
        for field in PRICE_FIELDS:
            old, new = getattr(before, field), getattr(data, field)
            if old != new:
                changes[field] = {
                    "from": None if old is None else f"{old:.2f}",
                    "to": None if new is None else f"{new:.2f}",
                }
            setattr(row, field, new)
        row.updated_at = now()
        row.updated_by = user_id
        if changes:
            record(db, AuditAction.PRICES_CHANGED, tenant_id=tenant_id, actor_id=user_id,
                   entity_type="workshop_settings", entity_id=None, details={"changes": changes})
        commit(db, unique_constraint="workshop_settings_pkey",
               duplicate_detail="The change conflicted with a concurrent change. Try again.")
        return company_prices(db, tenant_id)
    except Exception:
        db.rollback()
        raise
