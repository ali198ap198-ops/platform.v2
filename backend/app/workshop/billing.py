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

import re
import uuid

from dataclasses import dataclass
from datetime import date, datetime
from decimal import ROUND_HALF_UP, Decimal
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.audit.service import AuditAction, record
from app.core.config import settings
from app.security.models import UserDB
from app.workshop.common import commit, conflict, now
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


def person_name(email: str) -> str:
    """"Patrik" for patrik@demo.se and "Anna Berg" for anna.berg@...; the
    address itself when its first part is not a name (as personName in
    the frontend)."""
    words = [word for word in re.split(r"[._-]+", email.split("@")[0]) if word]
    if not words or not all(word.isalpha() for word in words):
        return email
    return " ".join(word[:1].upper() + word[1:].lower() for word in words)


def _local_day(moment: datetime | None) -> date | None:
    return moment.astimezone(ZoneInfo(settings.WORKSHOP_TIMEZONE)).date() if moment else None


def work_facts(db: Session, tenant_id: uuid.UUID, work_order: WorkOrderDB) -> dict:
    """What an invoice basis needs besides its rows, so that whoever
    invoices it sees what was done, when, by whom and for which order:
    the customer number (of the billed customer once invoiced), what the
    customer ordered, the days the work was done (from the recorded work
    sessions, else the day the order was completed), the technicians, and
    the machine's number and registration.

    Read from the order, its sessions and the registers; nothing here is
    priced, so it is not part of the frozen basis."""
    frozen = basis_of(db, tenant_id, work_order.id)
    machine, customer = machine_and_customer(db, tenant_id, work_order)
    if frozen is not None:
        customer = db.scalar(
            select(CustomerDB).where(CustomerDB.id == frozen.customer_id, CustomerDB.tenant_id == tenant_id)
        ) if frozen.customer_id is not None else None
    days = sorted({_local_day(session.started_at) for session in work_order.sessions if session.started_at})
    if not days and work_order.completed_at is not None:
        days = [_local_day(work_order.completed_at)]
    # The technicians in the order they first worked on it, then whoever
    # marked it done.
    user_ids: list[uuid.UUID] = []
    for session in sorted(
        (session for session in work_order.sessions if session.user_id and session.started_at),
        key=lambda session: session.started_at,
    ):
        if session.user_id not in user_ids:
            user_ids.append(session.user_id)
    if work_order.completed_by is not None and work_order.completed_by not in user_ids:
        user_ids.append(work_order.completed_by)
    emails = dict(db.execute(
        select(UserDB.id, UserDB.email).where(UserDB.id.in_(user_ids), UserDB.tenant_id == tenant_id)
    ).all()) if user_ids else {}
    return {
        "customer_number": customer.customer_number if customer is not None else None,
        "customer_reference": work_order.customer_reference,
        "order_text": work_order.description,
        "work_from": days[0] if days else None,
        "work_to": days[-1] if days else None,
        "technicians": [person_name(emails[user_id]) for user_id in user_ids if user_id in emails],
        "machine_number": machine.machine_number if machine is not None else None,
        "registration_number": machine.registration_number if machine is not None else None,
    }


def work_days_text(facts: dict) -> str | None:
    """"2026-12-14", or "2026-12-12 – 2026-12-14" over several days."""
    first, last = facts["work_from"], facts["work_to"]
    if first is None:
        return None
    return first.isoformat() if first == last else f"{first.isoformat()} – {last.isoformat()}"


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
        _apply_prices(db, tenant_id, user_id, data)
        commit(db, unique_constraint="workshop_settings_pkey",
               duplicate_detail="The change conflicted with a concurrent change. Try again.")
        return company_prices(db, tenant_id)
    except Exception:
        db.rollback()
        raise


def _settings_row(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID) -> WorkshopSettingsDB:
    """The company's settings row, locked; made with today's prices when the
    company has none yet."""
    row = db.get(WorkshopSettingsDB, tenant_id, with_for_update=True)
    if row is None:
        prices = company_prices(db, tenant_id)
        row = WorkshopSettingsDB(tenant_id=tenant_id, **{field: getattr(prices, field) for field in PRICE_FIELDS})
        row.updated_at = now()
        row.updated_by = user_id
        db.add(row)
        # Written now, so the rest of the transaction finds it (the session
        # does not flush by itself); two first saves at once: 409.
        try:
            db.flush()
        except IntegrityError as error:
            db.rollback()
            raise conflict("The change conflicted with a concurrent change. Try again.") from error
    return row


def _apply_prices(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID, data) -> None:
    before = company_prices(db, tenant_id)
    row = _settings_row(db, tenant_id, user_id)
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


# -------------------------
# The seller on customer documents
# -------------------------

# What a Swedish invoice basis says about the seller, and the placeholder
# shown while it is not given. Never invented: an empty field is printed as
# its placeholder so that it is easy to find and fill in.
COMPANY_FIELDS: dict[str, str] = {
    "legal_name": "[FYLL I: BOLAGSNAMN]",
    "org_number": "[FYLL I: ORG.NR]",
    "vat_number": "[FYLL I: MOMSREG.NR]",
    "address": "[FYLL I: ADRESS]",
    "phone": "[FYLL I: TELEFON]",
    "email": "[FYLL I: E-POST]",
    "bankgiro": "[FYLL I: BANKGIRO]",
    "payment_terms": "[FYLL I: BETALNINGSVILLKOR]",
}


def company_details(db: Session, tenant_id: uuid.UUID) -> dict:
    """The company's own details; None for what is not given. f_skatt is
    True, False or None (not given)."""
    row = db.get(WorkshopSettingsDB, tenant_id)
    stored = (row.company_details if row is not None else None) or {}
    result = {field: (stored.get(field) or None) for field in COMPANY_FIELDS}
    result["f_skatt"] = stored.get("f_skatt")
    # A new logo gets a new time: the app adds it to the logo's address.
    updated = row.logo_updated_at if row is not None else None
    result["logo_version"] = updated.isoformat() if updated is not None else None
    return result


def seller_lines(details: dict, fallback_name: str) -> list[str]:
    """The seller's details as printed on a customer document, with a
    placeholder for each one that is missing."""
    def value(field: str) -> str:
        return details.get(field) or COMPANY_FIELDS[field]

    name = details.get("legal_name") or fallback_name or COMPANY_FIELDS["legal_name"]
    f_skatt = {True: "Godkänd för F-skatt", False: "Ej godkänd för F-skatt"}.get(
        details.get("f_skatt"), "[FYLL I: F-SKATT]")
    return [
        f"{name} · Org.nr {value('org_number')} · Momsreg.nr {value('vat_number')} · {f_skatt}",
        f"{value('address')} · Tel {value('phone')} · {value('email')} · Bankgiro {value('bankgiro')}",
    ]


def update_company_details(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID, data: dict) -> dict:
    """Save the details; logged with what changed."""
    try:
        _apply_company_details(db, tenant_id, user_id, data)
        commit(db, unique_constraint="workshop_settings_pkey",
               duplicate_detail="The change conflicted with a concurrent change. Try again.")
        return company_details(db, tenant_id)
    except Exception:
        db.rollback()
        raise


def _apply_company_details(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID, data: dict) -> None:
    before = company_details(db, tenant_id)
    row = _settings_row(db, tenant_id, user_id)
    cleaned = {field: ((data.get(field) or "").strip() or None) for field in COMPANY_FIELDS}
    cleaned["f_skatt"] = data.get("f_skatt")
    changes = {field: {"from": before.get(field), "to": cleaned[field]}
               for field in cleaned if before.get(field) != cleaned[field]}
    row.company_details = cleaned
    if changes:
        record(db, AuditAction.COMPANY_DETAILS_CHANGED, tenant_id=tenant_id, actor_id=user_id,
               entity_type="workshop_settings", entity_id=None, details={"changes": changes})


def update_company(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID, details: dict, prices) -> dict:
    """The Företaget page's one Spara: the details and the prices together,
    in one transaction, each logged as when saved on its own."""
    try:
        _apply_company_details(db, tenant_id, user_id, details)
        _apply_prices(db, tenant_id, user_id, prices)
        commit(db, unique_constraint="workshop_settings_pkey",
               duplicate_detail="The change conflicted with a concurrent change. Try again.")
        return {"details": company_details(db, tenant_id), "prices": company_prices(db, tenant_id)}
    except Exception:
        db.rollback()
        raise


# -------------------------
# The company's logo
# -------------------------

def company_logo(db: Session, tenant_id: uuid.UUID) -> bytes | None:
    """The logo as PNG, or None."""
    row = db.get(WorkshopSettingsDB, tenant_id)
    return row.logo_png if row is not None else None


def set_company_logo(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID, png: bytes | None) -> dict:
    """Replace the logo (None removes it). Logged, without the image."""
    try:
        row = _settings_row(db, tenant_id, user_id)
        had = row.logo_png is not None
        if png is None and not had:
            return company_details(db, tenant_id)
        row.logo_png = png
        row.logo_updated_at = now() if png is not None else None
        change = "removed" if png is None else ("replaced" if had else "added")
        record(db, AuditAction.COMPANY_LOGO_CHANGED, tenant_id=tenant_id, actor_id=user_id,
               entity_type="workshop_settings", entity_id=None, details={"logo": change})
        commit(db, unique_constraint="workshop_settings_pkey",
               duplicate_detail="The change conflicted with a concurrent change. Try again.")
        return company_details(db, tenant_id)
    except Exception:
        db.rollback()
        raise
