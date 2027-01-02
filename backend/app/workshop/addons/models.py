"""The add-ons' own tables. Nothing here changes an existing table."""

import uuid

from datetime import date, datetime, timezone
from decimal import Decimal

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    false,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base
from app.workshop.models import QUANTITY, _in


MONEY = Numeric(12, 2)

DOCUMENT_KINDS = ("received", "invoice", "credit")
BASIS_DECISIONS = ("supplement", "included", "rejected")
QUESTION_ANSWERS = ("used", "not_used", "customer_supplied", "other_order", "unsure")
SHIPMENT_STATUSES = ("sent", "partly_received", "received", "cancelled")
PAYERS = ("customer", "warranty", "agreement", "internal")
PAYER_SCOPES = ("labor", "external", "travel", "material")
KIT_STATUSES = ("draft", "active", "retired")
CLAIM_STATUSES = ("draft", "sent", "approved", "partly_approved", "rejected", "closed")
QUOTE_STATUSES = ("draft", "sent", "approved", "rejected", "superseded")
QUOTE_LINE_KINDS = ("labor", "part", "other")
IDENTIFICATION_STATUSES = ("open", "linked", "unidentified")


def _id():
    return mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)


def _tenant(table: str, primary_key: bool = False):
    return mapped_column(UUID(as_uuid=True), ForeignKey("tenants.id", name=f"fk_{table}_tenant_id_tenants"),
                         nullable=False, primary_key=primary_key)


def _user(table: str, column: str, nullable: bool = False, primary_key: bool = False):
    return mapped_column(UUID(as_uuid=True), ForeignKey("users.id", name=f"fk_{table}_{column}_users"),
                         nullable=nullable, primary_key=primary_key)


def _ref(nullable: bool = False, primary_key: bool = False):
    return mapped_column(UUID(as_uuid=True), nullable=nullable, primary_key=primary_key)


def _created():
    return mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)


def _when():
    return mapped_column(DateTime(timezone=True), nullable=True)


def _same_tenant(table: str, column: str, target: str, **options):
    """A reference that cannot point at another company's row."""
    return ForeignKeyConstraint([column, "tenant_id"], [f"{target}.id", f"{target}.tenant_id"],
                                name=f"fk_{table}_{column.removesuffix('_id')}_same_tenant", **options)


def _keyed(table: str):
    return UniqueConstraint("id", "tenant_id", name=f"uq_{table}_id_tenant")


class AddonSwitchDB(Base):
    """An add-on the company has turned on or off. No row: off."""

    __tablename__ = "addon_switches"

    tenant_id: Mapped[uuid.UUID] = _tenant("addon_switches", primary_key=True)
    key: Mapped[str] = mapped_column(String(40), primary_key=True)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    changed_by: Mapped[uuid.UUID] = _user("addon_switches", "changed_by")
    changed_at: Mapped[datetime] = _created()


# -------------------------
# What the receiver has: the control of the invoice basis
# -------------------------

class AddonBasisDocumentDB(Base):
    """An invoice basis, invoice or credit as another system has it: what
    the office has read there. One reference is one document."""

    __tablename__ = "addon_basis_documents"
    __table_args__ = (
        _keyed("addon_basis_documents"),
        UniqueConstraint("tenant_id", "system", "kind", "reference", name="uq_addon_basis_documents_reference"),
        _same_tenant("addon_basis_documents", "work_order_id", "work_orders"),
        CheckConstraint(_in("kind", DOCUMENT_KINDS), name="ck_addon_basis_documents_kind"),
        CheckConstraint("btrim(reference) <> ''", name="ck_addon_basis_documents_reference"),
        Index("ix_addon_basis_documents_order", "work_order_id"),
    )

    id: Mapped[uuid.UUID] = _id()
    tenant_id: Mapped[uuid.UUID] = _tenant("addon_basis_documents")
    work_order_id: Mapped[uuid.UUID] = _ref()
    kind: Mapped[str] = mapped_column(String(10), nullable=False)
    system: Mapped[str] = mapped_column(String(50), nullable=False)
    reference: Mapped[str] = mapped_column(String(100), nullable=False)
    document_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    net_amount: Mapped[Decimal | None] = mapped_column(MONEY, nullable=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[uuid.UUID] = _user("addon_basis_documents", "created_by")
    created_at: Mapped[datetime] = _created()
    # Entered wrongly: kept, but no longer counted.
    withdrawn_at: Mapped[datetime | None] = _when()
    withdrawn_by: Mapped[uuid.UUID | None] = _user("addon_basis_documents", "withdrawn_by", nullable=True)
    withdrawn_reason: Mapped[str | None] = mapped_column(Text, nullable=True)


class AddonBasisDocumentLineDB(Base):
    """An article on such a document, in the document's own unit."""

    __tablename__ = "addon_basis_document_lines"
    __table_args__ = (
        _same_tenant("addon_basis_document_lines", "document_id", "addon_basis_documents"),
        _same_tenant("addon_basis_document_lines", "part_id", "parts"),
        CheckConstraint("quantity > 0", name="ck_addon_basis_document_lines_quantity"),
        Index("ix_addon_basis_document_lines_document", "document_id"),
    )

    id: Mapped[uuid.UUID] = _id()
    tenant_id: Mapped[uuid.UUID] = _ref()
    document_id: Mapped[uuid.UUID] = _ref()
    part_id: Mapped[uuid.UUID] = _ref()
    quantity: Mapped[Decimal] = mapped_column(QUANTITY, nullable=False)
    unit: Mapped[str] = mapped_column(String(10), nullable=False)


class AddonBasisDecisionDB(Base):
    """What a person decided about material that was missing on the basis:
    billed in a supplement, already included, or not to be billed. Undone
    by marking it, never by deleting it. Changes no stock."""

    __tablename__ = "addon_basis_decisions"
    __table_args__ = (
        _keyed("addon_basis_decisions"),
        _same_tenant("addon_basis_decisions", "work_order_id", "work_orders"),
        _same_tenant("addon_basis_decisions", "part_id", "parts"),
        CheckConstraint(_in("kind", BASIS_DECISIONS), name="ck_addon_basis_decisions_kind"),
        CheckConstraint("quantity > 0", name="ck_addon_basis_decisions_quantity"),
        CheckConstraint("kind = 'supplement' OR btrim(coalesce(reason, '')) <> ''", name="ck_addon_basis_decisions_reason"),
        CheckConstraint("(kind = 'supplement') = (amount IS NOT NULL)", name="ck_addon_basis_decisions_amount"),
        CheckConstraint("(reversed_at IS NULL) = (reversed_by IS NULL)", name="ck_addon_basis_decisions_reversed"),
        Index("ix_addon_basis_decisions_order", "work_order_id", "part_id"),
    )

    id: Mapped[uuid.UUID] = _id()
    tenant_id: Mapped[uuid.UUID] = _tenant("addon_basis_decisions")
    work_order_id: Mapped[uuid.UUID] = _ref()
    part_id: Mapped[uuid.UUID] = _ref()
    kind: Mapped[str] = mapped_column(String(12), nullable=False)
    quantity: Mapped[Decimal] = mapped_column(QUANTITY, nullable=False)
    unit: Mapped[str] = mapped_column(String(10), nullable=False)
    unit_price: Mapped[Decimal | None] = mapped_column(Numeric(10, 2), nullable=True)
    discount_percent: Mapped[Decimal | None] = mapped_column(Numeric(5, 2), nullable=True)
    vat_percent: Mapped[Decimal | None] = mapped_column(Numeric(5, 2), nullable=True)
    amount: Mapped[Decimal | None] = mapped_column(MONEY, nullable=True)
    # The invoice is locked: the supplement is a correction of its own.
    separate: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # The withdrawals, returns and documents the quantity was worked out from.
    sources: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    calculation: Mapped[str] = mapped_column(Text, nullable=False)
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[uuid.UUID] = _user("addon_basis_decisions", "created_by")
    created_at: Mapped[datetime] = _created()
    reversed_at: Mapped[datetime | None] = _when()
    reversed_by: Mapped[uuid.UUID | None] = _user("addon_basis_decisions", "reversed_by", nullable=True)
    reversed_reason: Mapped[str | None] = mapped_column(Text, nullable=True)


class AddonQuestionDB(Base):
    """A question to the technician about material on an order."""

    __tablename__ = "addon_questions"
    __table_args__ = (
        _keyed("addon_questions"),
        _same_tenant("addon_questions", "work_order_id", "work_orders"),
        _same_tenant("addon_questions", "part_id", "parts"),
        CheckConstraint("btrim(question) <> ''", name="ck_addon_questions_question"),
        CheckConstraint(f"answer IS NULL OR {_in('answer', QUESTION_ANSWERS)}", name="ck_addon_questions_answer"),
        CheckConstraint("(answer IS NULL) = (answered_at IS NULL)", name="ck_addon_questions_answered"),
        Index("ix_addon_questions_order", "work_order_id"),
    )

    id: Mapped[uuid.UUID] = _id()
    tenant_id: Mapped[uuid.UUID] = _tenant("addon_questions")
    work_order_id: Mapped[uuid.UUID] = _ref()
    part_id: Mapped[uuid.UUID | None] = _ref(nullable=True)
    question: Mapped[str] = mapped_column(Text, nullable=False)
    asked_to: Mapped[uuid.UUID | None] = _user("addon_questions", "asked_to", nullable=True)
    asked_by: Mapped[uuid.UUID] = _user("addon_questions", "asked_by")
    asked_at: Mapped[datetime] = _created()
    answer: Mapped[str | None] = mapped_column(String(20), nullable=True)
    quantity: Mapped[Decimal | None] = mapped_column(QUANTITY, nullable=True)
    comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    answered_by: Mapped[uuid.UUID | None] = _user("addon_questions", "answered_by", nullable=True)
    answered_at: Mapped[datetime | None] = _when()


# -------------------------
# The workshop floor: favourites, returns to their withdrawal, shipments
# -------------------------

class AddonFavoriteDB(Base):
    """An article a person takes often."""

    __tablename__ = "addon_favorites"
    __table_args__ = (_same_tenant("addon_favorites", "part_id", "parts"),)

    user_id: Mapped[uuid.UUID] = _user("addon_favorites", "user_id", primary_key=True)
    part_id: Mapped[uuid.UUID] = _ref(primary_key=True)
    tenant_id: Mapped[uuid.UUID] = _tenant("addon_favorites")
    created_at: Mapped[datetime] = _created()


class AddonReturnLinkDB(Base):
    """Which withdrawal a return takes back, and why."""

    __tablename__ = "addon_return_links"
    __table_args__ = (
        ForeignKeyConstraint(["return_id", "tenant_id"], ["part_returns.id", "part_returns.tenant_id"],
                             name="fk_addon_return_links_return_same_tenant"),
        ForeignKeyConstraint(["withdrawal_id", "tenant_id"], ["part_withdrawals.id", "part_withdrawals.tenant_id"],
                             name="fk_addon_return_links_withdrawal_same_tenant"),
        CheckConstraint("quantity > 0", name="ck_addon_return_links_quantity"),
        Index("ix_addon_return_links_withdrawal", "withdrawal_id"),
    )

    return_id: Mapped[uuid.UUID] = _ref(primary_key=True)
    withdrawal_id: Mapped[uuid.UUID] = _ref()
    tenant_id: Mapped[uuid.UUID] = _tenant("addon_return_links")
    quantity: Mapped[Decimal] = mapped_column(QUANTITY, nullable=False)
    reason: Mapped[str] = mapped_column(Text, nullable=False)


class AddonTransitDB(Base):
    """The company's place for goods on the way: a stock location of its
    own, so that they are in neither van."""

    __tablename__ = "addon_transit_locations"
    __table_args__ = (_same_tenant("addon_transit_locations", "location_id", "stock_locations"),)

    tenant_id: Mapped[uuid.UUID] = _tenant("addon_transit_locations", primary_key=True)
    location_id: Mapped[uuid.UUID] = _ref()


class AddonShipmentDB(Base):
    """Goods sent from one place to another, and received there by hand."""

    __tablename__ = "addon_shipments"
    __table_args__ = (
        _keyed("addon_shipments"),
        _same_tenant("addon_shipments", "from_location_id", "stock_locations"),
        _same_tenant("addon_shipments", "to_location_id", "stock_locations"),
        CheckConstraint(_in("status", SHIPMENT_STATUSES), name="ck_addon_shipments_status"),
        CheckConstraint("from_location_id <> to_location_id", name="ck_addon_shipments_places"),
        Index("ix_addon_shipments_tenant_status", "tenant_id", "status"),
    )

    id: Mapped[uuid.UUID] = _id()
    tenant_id: Mapped[uuid.UUID] = _tenant("addon_shipments")
    from_location_id: Mapped[uuid.UUID] = _ref()
    to_location_id: Mapped[uuid.UUID] = _ref()
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="sent")
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    sent_by: Mapped[uuid.UUID] = _user("addon_shipments", "sent_by")
    sent_at: Mapped[datetime] = _created()
    closed_by: Mapped[uuid.UUID | None] = _user("addon_shipments", "closed_by", nullable=True)
    closed_at: Mapped[datetime | None] = _when()


class AddonShipmentLineDB(Base):
    __tablename__ = "addon_shipment_lines"
    __table_args__ = (
        _keyed("addon_shipment_lines"),
        _same_tenant("addon_shipment_lines", "shipment_id", "addon_shipments"),
        _same_tenant("addon_shipment_lines", "part_id", "parts"),
        UniqueConstraint("shipment_id", "part_id", name="uq_addon_shipment_lines_part"),
        CheckConstraint("quantity > 0 AND received >= 0 AND received <= quantity", name="ck_addon_shipment_lines_quantity"),
    )

    id: Mapped[uuid.UUID] = _id()
    tenant_id: Mapped[uuid.UUID] = _ref()
    shipment_id: Mapped[uuid.UUID] = _ref()
    part_id: Mapped[uuid.UUID] = _ref()
    quantity: Mapped[Decimal] = mapped_column(QUANTITY, nullable=False)
    received: Mapped[Decimal] = mapped_column(QUANTITY, nullable=False, default=Decimal("0"), server_default="0")
    # Lot id -> how much of it is still on the way.
    lots: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)


# -------------------------
# The machine: serial number, who pays, warranty
# -------------------------

class AddonMachineFactsDB(Base):
    """What the machine card lacks: the serial number and the meter."""

    __tablename__ = "addon_machine_facts"
    __table_args__ = (
        ForeignKeyConstraint(["machine_id", "tenant_id"], ["machines.id", "machines.tenant_id"],
                             name="fk_addon_machine_facts_machine_same_tenant"),
        CheckConstraint("meter_hours IS NULL OR meter_hours >= 0", name="ck_addon_machine_facts_meter"),
    )

    machine_id: Mapped[uuid.UUID] = _ref(primary_key=True)
    tenant_id: Mapped[uuid.UUID] = _tenant("addon_machine_facts")
    serial_number: Mapped[str | None] = mapped_column(String(100), nullable=True)
    meter_hours: Mapped[int | None] = mapped_column(Integer, nullable=True)
    updated_by: Mapped[uuid.UUID] = _user("addon_machine_facts", "updated_by")
    updated_at: Mapped[datetime] = _created()


class AddonPayerDB(Base):
    """Who pays a share of an order's labour, travel or material, and the
    rule that says so. What is not covered here the customer pays."""

    __tablename__ = "addon_payers"
    __table_args__ = (
        _same_tenant("addon_payers", "work_order_id", "work_orders"),
        CheckConstraint(_in("scope", PAYER_SCOPES), name="ck_addon_payers_scope"),
        CheckConstraint(_in("payer", PAYERS), name="ck_addon_payers_payer"),
        CheckConstraint("percent > 0 AND percent <= 100", name="ck_addon_payers_percent"),
        CheckConstraint("btrim(rule) <> ''", name="ck_addon_payers_rule"),
        UniqueConstraint("work_order_id", "scope", "payer", name="uq_addon_payers_scope_payer"),
    )

    id: Mapped[uuid.UUID] = _id()
    tenant_id: Mapped[uuid.UUID] = _tenant("addon_payers")
    work_order_id: Mapped[uuid.UUID] = _ref()
    scope: Mapped[str] = mapped_column(String(10), nullable=False)
    payer: Mapped[str] = mapped_column(String(10), nullable=False)
    percent: Mapped[Decimal] = mapped_column(Numeric(5, 2), nullable=False)
    rule: Mapped[str] = mapped_column(String(300), nullable=False)
    created_by: Mapped[uuid.UUID] = _user("addon_payers", "created_by")
    created_at: Mapped[datetime] = _created()


class AddonWarrantyClaimDB(Base):
    """A claim on a supplier: what was asked for, decided and paid."""

    __tablename__ = "addon_warranty_claims"
    __table_args__ = (
        _keyed("addon_warranty_claims"),
        _same_tenant("addon_warranty_claims", "work_order_id", "work_orders"),
        CheckConstraint(_in("status", CLAIM_STATUSES), name="ck_addon_warranty_claims_status"),
        CheckConstraint("requested_amount > 0", name="ck_addon_warranty_claims_requested"),
        CheckConstraint("approved_amount IS NULL OR (approved_amount >= 0 AND approved_amount <= requested_amount)",
                        name="ck_addon_warranty_claims_approved"),
        CheckConstraint("btrim(supplier) <> '' AND btrim(grounds) <> ''", name="ck_addon_warranty_claims_texts"),
        Index("ix_addon_warranty_claims_order", "work_order_id"),
    )

    id: Mapped[uuid.UUID] = _id()
    tenant_id: Mapped[uuid.UUID] = _tenant("addon_warranty_claims")
    work_order_id: Mapped[uuid.UUID] = _ref()
    supplier: Mapped[str] = mapped_column(String(200), nullable=False)
    reference: Mapped[str | None] = mapped_column(String(100), nullable=True)
    # What the claim rests on: the fault, and the papers sent with it.
    grounds: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="draft")
    requested_amount: Mapped[Decimal] = mapped_column(MONEY, nullable=False)
    approved_amount: Mapped[Decimal | None] = mapped_column(MONEY, nullable=True)
    created_by: Mapped[uuid.UUID] = _user("addon_warranty_claims", "created_by")
    created_at: Mapped[datetime] = _created()


class AddonWarrantyEventDB(Base):
    """What happened to a claim. A payment has an amount."""

    __tablename__ = "addon_warranty_events"
    __table_args__ = (
        _same_tenant("addon_warranty_events", "claim_id", "addon_warranty_claims"),
        CheckConstraint("amount IS NULL OR amount > 0", name="ck_addon_warranty_events_amount"),
        Index("ix_addon_warranty_events_claim", "claim_id"),
    )

    id: Mapped[uuid.UUID] = _id()
    tenant_id: Mapped[uuid.UUID] = _ref()
    claim_id: Mapped[uuid.UUID] = _ref()
    kind: Mapped[str] = mapped_column(String(20), nullable=False)
    amount: Mapped[Decimal | None] = mapped_column(MONEY, nullable=True)
    comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[uuid.UUID] = _user("addon_warranty_events", "created_by")
    created_at: Mapped[datetime] = _created()


# -------------------------
# Service kits by model, serial number and interval
# -------------------------

class AddonKitDB(Base):
    """One version of a service kit. A changed kit is a new version, so an
    order keeps the one it was planned with."""

    __tablename__ = "addon_kits"
    __table_args__ = (
        _keyed("addon_kits"),
        UniqueConstraint("tenant_id", "family", "version", name="uq_addon_kits_family_version"),
        CheckConstraint(_in("status", KIT_STATUSES), name="ck_addon_kits_status"),
        CheckConstraint("btrim(name) <> '' AND btrim(model) <> ''", name="ck_addon_kits_texts"),
        CheckConstraint("interval_hours IS NULL OR interval_hours > 0", name="ck_addon_kits_interval"),
    )

    id: Mapped[uuid.UUID] = _id()
    tenant_id: Mapped[uuid.UUID] = _tenant("addon_kits")
    family: Mapped[uuid.UUID] = _ref()
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="draft")
    name: Mapped[str] = mapped_column(String(150), nullable=False)
    model: Mapped[str] = mapped_column(String(255), nullable=False)
    serial_from: Mapped[str | None] = mapped_column(String(100), nullable=True)
    serial_to: Mapped[str | None] = mapped_column(String(100), nullable=True)
    interval_hours: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Where the contents come from: the maker's parts list, for example.
    source: Mapped[str | None] = mapped_column(String(300), nullable=True)
    created_by: Mapped[uuid.UUID] = _user("addon_kits", "created_by")
    created_at: Mapped[datetime] = _created()


class AddonKitLineDB(Base):
    """An article in the kit, or an approved substitute for one."""

    __tablename__ = "addon_kit_lines"
    __table_args__ = (
        _same_tenant("addon_kit_lines", "kit_id", "addon_kits"),
        _same_tenant("addon_kit_lines", "part_id", "parts"),
        ForeignKeyConstraint(["substitute_for", "tenant_id"], ["parts.id", "parts.tenant_id"],
                             name="fk_addon_kit_lines_substitute_same_tenant"),
        UniqueConstraint("kit_id", "part_id", name="uq_addon_kit_lines_part"),
        CheckConstraint("quantity > 0", name="ck_addon_kit_lines_quantity"),
    )

    id: Mapped[uuid.UUID] = _id()
    tenant_id: Mapped[uuid.UUID] = _ref()
    kit_id: Mapped[uuid.UUID] = _ref()
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    part_id: Mapped[uuid.UUID] = _ref()
    quantity: Mapped[Decimal] = mapped_column(QUANTITY, nullable=False)
    substitute_for: Mapped[uuid.UUID | None] = _ref(nullable=True)


class AddonOrderKitDB(Base):
    """A kit planned on an order, with its contents and prices as they were."""

    __tablename__ = "addon_order_kits"
    __table_args__ = (
        _same_tenant("addon_order_kits", "work_order_id", "work_orders"),
        _same_tenant("addon_order_kits", "kit_id", "addon_kits"),
        UniqueConstraint("work_order_id", "kit_id", name="uq_addon_order_kits_kit"),
    )

    id: Mapped[uuid.UUID] = _id()
    tenant_id: Mapped[uuid.UUID] = _tenant("addon_order_kits")
    work_order_id: Mapped[uuid.UUID] = _ref()
    kit_id: Mapped[uuid.UUID] = _ref()
    contents: Mapped[list] = mapped_column(JSONB, nullable=False)
    created_by: Mapped[uuid.UUID] = _user("addon_order_kits", "created_by")
    created_at: Mapped[datetime] = _created()


# -------------------------
# Quotes in versions
# -------------------------

class AddonQuoteDB(Base):
    """One version of a quote on an order. What was sent never changes: a
    change is the next version."""

    __tablename__ = "addon_quotes"
    __table_args__ = (
        _keyed("addon_quotes"),
        _same_tenant("addon_quotes", "work_order_id", "work_orders"),
        UniqueConstraint("work_order_id", "version", name="uq_addon_quotes_version"),
        CheckConstraint(_in("status", QUOTE_STATUSES), name="ck_addon_quotes_status"),
        CheckConstraint("(status IN ('approved', 'rejected')) <= (decided_at IS NOT NULL)", name="ck_addon_quotes_decided"),
    )

    id: Mapped[uuid.UUID] = _id()
    tenant_id: Mapped[uuid.UUID] = _tenant("addon_quotes")
    work_order_id: Mapped[uuid.UUID] = _ref()
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[str] = mapped_column(String(12), nullable=False, default="draft")
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    vat_percent: Mapped[Decimal] = mapped_column(Numeric(5, 2), nullable=False)
    created_by: Mapped[uuid.UUID] = _user("addon_quotes", "created_by")
    created_at: Mapped[datetime] = _created()
    sent_at: Mapped[datetime | None] = _when()
    # Who at the customer said yes or no, how, and who wrote it down.
    decided_at: Mapped[datetime | None] = _when()
    decided_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    decided_how: Mapped[str | None] = mapped_column(Text, nullable=True)
    decided_by: Mapped[uuid.UUID | None] = _user("addon_quotes", "decided_by", nullable=True)


class AddonQuoteLineDB(Base):
    __tablename__ = "addon_quote_lines"
    __table_args__ = (
        _same_tenant("addon_quote_lines", "quote_id", "addon_quotes"),
        _same_tenant("addon_quote_lines", "part_id", "parts"),
        ForeignKeyConstraint(["replaces_part_id", "tenant_id"], ["parts.id", "parts.tenant_id"],
                             name="fk_addon_quote_lines_replaces_same_tenant"),
        CheckConstraint(_in("kind", QUOTE_LINE_KINDS), name="ck_addon_quote_lines_kind"),
        CheckConstraint("(kind = 'part') = (part_id IS NOT NULL)", name="ck_addon_quote_lines_part"),
        CheckConstraint("quantity > 0 AND unit_price >= 0", name="ck_addon_quote_lines_amounts"),
        Index("ix_addon_quote_lines_quote", "quote_id", "position"),
    )

    id: Mapped[uuid.UUID] = _id()
    tenant_id: Mapped[uuid.UUID] = _ref()
    quote_id: Mapped[uuid.UUID] = _ref()
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    kind: Mapped[str] = mapped_column(String(10), nullable=False)
    part_id: Mapped[uuid.UUID | None] = _ref(nullable=True)
    # The part this one is a substitute for.
    replaces_part_id: Mapped[uuid.UUID | None] = _ref(nullable=True)
    description: Mapped[str] = mapped_column(String(300), nullable=False)
    quantity: Mapped[Decimal] = mapped_column(QUANTITY, nullable=False)
    unit: Mapped[str] = mapped_column(String(10), nullable=False)
    unit_price: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False)
    amount: Mapped[Decimal] = mapped_column(MONEY, nullable=False)


# -------------------------
# A part without a readable code
# -------------------------

class AddonIdentificationDB(Base):
    """A photographed label or loose part, and what a person decided it is.
    It may stay unidentified; nothing is linked by itself."""

    __tablename__ = "addon_identifications"
    __table_args__ = (
        _keyed("addon_identifications"),
        _same_tenant("addon_identifications", "part_id", "parts"),
        _same_tenant("addon_identifications", "location_id", "stock_locations"),
        CheckConstraint(_in("status", IDENTIFICATION_STATUSES), name="ck_addon_identifications_status"),
        CheckConstraint("(status = 'linked') = (part_id IS NOT NULL)", name="ck_addon_identifications_linked"),
        Index("ix_addon_identifications_tenant_status", "tenant_id", text("created_at DESC")),
    )

    id: Mapped[uuid.UUID] = _id()
    tenant_id: Mapped[uuid.UUID] = _tenant("addon_identifications")
    file_name: Mapped[str] = mapped_column(String(100), nullable=False)
    label_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    measures: Mapped[str | None] = mapped_column(String(200), nullable=True)
    location_id: Mapped[uuid.UUID | None] = _ref(nullable=True)
    status: Mapped[str] = mapped_column(String(15), nullable=False, default="open")
    part_id: Mapped[uuid.UUID | None] = _ref(nullable=True)
    comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[uuid.UUID] = _user("addon_identifications", "created_by")
    created_at: Mapped[datetime] = _created()
    decided_by: Mapped[uuid.UUID | None] = _user("addon_identifications", "decided_by", nullable=True)
    decided_at: Mapped[datetime | None] = _when()
