
import uuid

from datetime import datetime, timezone
from decimal import Decimal

from sqlalchemy import (
    BigInteger,
    Computed,
    DateTime,
    ForeignKey,
    Boolean,
    Integer,
    Numeric,
    String,
    Text,
    CheckConstraint,
    ForeignKeyConstraint,
    Identity,
    Index,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base
from app.workshop.part_number_rules import FORBIDDEN_POSTGRES_CLASS


# Quantities in the part's unit: whole pieces, or litres, metres and
# kilograms with up to three decimals (see PartDB.whole_units).
QUANTITY = Numeric(12, 3)

BARCODE_SYMBOLOGIES = (
    "ean13", "ean8", "upca", "code128", "code39", "qr", "datamatrix", "other",
)


class WorkOrderDB(Base):
    __tablename__ = "work_orders"

    __table_args__ = (
        UniqueConstraint(
            "tenant_id",
            "order_number",
            name="uq_work_orders_tenant_order_number",
        ),
        # Target for composite foreign keys that enforce same-tenant references.
        UniqueConstraint(
            "id",
            "tenant_id",
            name="uq_work_orders_id_tenant",
        ),
        CheckConstraint(
            "status IN ('open', 'in_progress', 'paused', 'completed', "
            "'invoiced')",
            name="ck_work_orders_status",
        ),
        CheckConstraint(
            "worked_seconds >= 0",
            name="ck_work_orders_worked_seconds_nonnegative",
        ),
        CheckConstraint(
            "billed_hours IS NULL OR billed_hours >= 0",
            name="ck_work_orders_billed_hours_nonnegative",
        ),
        ForeignKeyConstraint(
            ["machine_id", "tenant_id"],
            ["machines.id", "machines.tenant_id"],
            name="fk_work_orders_machine_same_tenant",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
    )

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("tenants.id"),
        nullable=False,
        index=True,
    )

    order_number: Mapped[str] = mapped_column(
        String(100),
        nullable=False,
    )

    description: Mapped[str | None] = mapped_column(
        Text,
        nullable=True,
    )

    status: Mapped[str] = mapped_column(
        String(30),
        nullable=False,
        default="open",
    )

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )

    # The machine being serviced; its owner is the work order's customer.
    # Enforced by the composite (id, tenant_id) foreign key above.
    machine_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        nullable=True,
    )

    # The technician the job is assigned to.
    assigned_to: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", name="fk_work_orders_assigned_to_users"),
        nullable=True,
    )

    # What was done, in words for the customer's invoice.
    work_text: Mapped[str | None] = mapped_column(
        Text,
        nullable=True,
    )

    # Time tracking. worked_seconds holds finished intervals; while the
    # clock runs, timer_started_at marks the start of the current one.
    timer_started_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )

    worked_seconds: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=0,
        server_default="0",
    )

    # Hours to invoice, set when the job is completed (rounded up to a
    # started quarter) and adjustable by the office before invoicing.
    billed_hours: Mapped[Decimal | None] = mapped_column(
        Numeric(6, 2),
        nullable=True,
    )

    completed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )

    completed_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", name="fk_work_orders_completed_by_users"),
        nullable=True,
    )

    invoiced_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )

    invoiced_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", name="fk_work_orders_invoiced_by_users"),
        nullable=True,
    )


class CustomerDB(Base):
    """A customer of the workshop: who to call, where to go, who to bill."""

    __tablename__ = "customers"

    __table_args__ = (
        UniqueConstraint(
            "id",
            "tenant_id",
            name="uq_customers_id_tenant",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
    )

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("tenants.id"),
        nullable=False,
        index=True,
    )

    name: Mapped[str] = mapped_column(String(255), nullable=False)

    phone: Mapped[str | None] = mapped_column(String(50), nullable=True)

    address: Mapped[str | None] = mapped_column(String(255), nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )


class MachineDB(Base):
    """A machine card (MK number): one machine, its owner and its history.

    The history is the machine's completed work orders.
    """

    __tablename__ = "machines"

    __table_args__ = (
        UniqueConstraint(
            "tenant_id",
            "machine_number",
            name="uq_machines_tenant_machine_number",
        ),
        UniqueConstraint(
            "id",
            "tenant_id",
            name="uq_machines_id_tenant",
        ),
        ForeignKeyConstraint(
            ["customer_id", "tenant_id"],
            ["customers.id", "customers.tenant_id"],
            name="fk_machines_customer_same_tenant",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
    )

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("tenants.id"),
        nullable=False,
        index=True,
    )

    # The MK number, e.g. "MK-1042".
    machine_number: Mapped[str] = mapped_column(String(50), nullable=False)

    model: Mapped[str] = mapped_column(String(255), nullable=False)

    registration_number: Mapped[str | None] = mapped_column(
        String(30), nullable=True,
    )

    year: Mapped[int | None] = mapped_column(Integer, nullable=True)

    # The owner. Enforced by the composite (id, tenant_id) foreign key above.
    customer_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        nullable=False,
    )

    notes: Mapped[str | None] = mapped_column(Text, nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )


class PartDB(Base):
    __tablename__ = "parts"

    __table_args__ = (
        UniqueConstraint(
            "tenant_id",
            "article_number",
            name="uq_parts_tenant_article_number",
        ),
        # Target for composite foreign keys that enforce same-tenant references.
        UniqueConstraint(
            "id",
            "tenant_id",
            name="uq_parts_id_tenant",
        ),
        CheckConstraint(
            "stock_quantity >= 0",
            name="ck_parts_stock_nonnegative",
        ),
        CheckConstraint(
            "unit_price >= 0",
            name="ck_parts_unit_price_nonnegative",
        ),
        CheckConstraint(
            "purchase_price IS NULL OR purchase_price >= 0",
            name="ck_parts_purchase_price_nonnegative",
        ),
        CheckConstraint(
            "min_level IS NULL OR min_level >= 0",
            name="ck_parts_min_level_nonnegative",
        ),
        CheckConstraint(
            "unit <> '' AND unit = btrim(unit)",
            name="ck_parts_unit_trimmed",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
    )

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("tenants.id"),
        nullable=False,
        index=True,
    )

    article_number: Mapped[str] = mapped_column(
        String(100),
        nullable=False,
    )

    name: Mapped[str] = mapped_column(
        String(255),
        nullable=False,
    )

    description: Mapped[str | None] = mapped_column(
        Text,
        nullable=True,
    )

    stock_quantity: Mapped[Decimal] = mapped_column(
        QUANTITY,
        nullable=False,
        default=Decimal("0"),
    )

    # The unit stock is kept and sold in, e.g. "st", "l" or "m".
    unit: Mapped[str] = mapped_column(
        String(10),
        nullable=False,
        default="st",
        server_default="st",
    )

    # True: only whole units are taken, received and counted. False for
    # parts sold by the litre, metre or kilogram (three decimals).
    whole_units: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=True,
        server_default="true",
    )

    # Sales price per unit, excluding VAT, used on the invoice basis.
    unit_price: Mapped[Decimal] = mapped_column(
        Numeric(10, 2),
        nullable=False,
        default=Decimal("0"),
        server_default="0",
    )

    # Purchase price per unit, excluding VAT: the stock value and the value
    # of count differences. NULL when it is not known.
    purchase_price: Mapped[Decimal | None] = mapped_column(
        Numeric(10, 2),
        nullable=True,
    )

    # Stock below this level is shown as a warning. NULL: no minimum.
    min_level: Mapped[Decimal | None] = mapped_column(
        QUANTITY,
        nullable=True,
    )

    # File name of the part's image under STORAGE_DIR/part-images/<tenant>.
    # A new name for every upload, so a replaced image is never served
    # from a stale cache. NULL: no image.
    image_file: Mapped[str | None] = mapped_column(
        String(100),
        nullable=True,
    )

    # Storage location (shelf), e.g. "14B".
    location: Mapped[str | None] = mapped_column(String(30), nullable=True)

    # Set when a withdrawal took more than the recorded stock: the shelf and
    # the system disagree, so the part should be counted. Cleared by an
    # approved reconciliation.
    needs_count: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default="false",
    )

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )

    # Read-only view of the number history. Rows are written explicitly by
    # the service; viewonly prevents ORM cascades from ever deleting or
    # rewriting history rows.
    numbers: Mapped[list["PartNumberDB"]] = relationship(
        viewonly=True,
        order_by="PartNumberDB.sequence",
    )

    barcodes: Mapped[list["PartBarcodeDB"]] = relationship(
        viewonly=True,
        order_by="PartBarcodeDB.created_at",
    )

    @property
    def below_minimum(self) -> bool:
        return self.min_level is not None and self.stock_quantity < self.min_level

    @property
    def has_image(self) -> bool:
        return self.image_file is not None

    @property
    def aliases(self) -> list[str]:
        return [
            number.number
            for number in self.numbers
            if number.kind == "alias" and number.retired_at is None
        ]

    @property
    def retired_numbers(self) -> list["PartNumberDB"]:
        """Summary of retired numbers, for historical search matches.

        One entry per normalized number (its most recent retirement), and
        none for numbers that are active on this part again. The full
        history is available from GET /workshop/parts/{id}/numbers.
        """
        active = {
            number.normalized_number
            for number in self.numbers
            if number.retired_at is None
        }

        latest: dict[str, PartNumberDB] = {}
        for number in self.numbers:  # ordered by sequence
            if (
                number.retired_at is not None
                and number.normalized_number not in active
            ):
                latest.pop(number.normalized_number, None)
                latest[number.normalized_number] = number

        return list(latest.values())


class PartNumberDB(Base):
    """Primary numbers and aliases of a part, including retired ones.

    `parts.article_number` mirrors the active primary row. Rows are never
    deleted or rewritten: retiring a number only sets retired_at/retired_by.
    """

    __tablename__ = "part_numbers"

    __table_args__ = (
        ForeignKeyConstraint(
            ["part_id", "tenant_id"],
            ["parts.id", "parts.tenant_id"],
            name="fk_part_numbers_part_same_tenant",
        ),
        CheckConstraint(
            "kind IN ('primary', 'alias')",
            name="ck_part_numbers_kind",
        ),
        # See app/workshop/part_number_rules.py for the rule.
        CheckConstraint(
            "btrim(number) <> ''",
            name="ck_part_numbers_number_not_blank",
        ),
        CheckConstraint(
            "number = btrim(number)",
            name="ck_part_numbers_number_trimmed",
        ),
        CheckConstraint(
            f"number !~ '{FORBIDDEN_POSTGRES_CLASS}'",
            name="ck_part_numbers_allowed_characters",
        ),
        CheckConstraint(
            "retired_by IS NULL OR retired_at IS NOT NULL",
            name="ck_part_numbers_retired_by_requires_retired_at",
        ),
        # An active number (primary or alias) belongs to one part per
        # tenant. Retired numbers are excluded, so they may be reused.
        Index(
            "uq_part_numbers_active_number",
            "tenant_id",
            "normalized_number",
            unique=True,
            postgresql_where=text("retired_at IS NULL"),
        ),
        # At most one active primary number per part.
        Index(
            "uq_part_numbers_active_primary",
            "part_id",
            unique=True,
            postgresql_where=text("kind = 'primary' AND retired_at IS NULL"),
        ),
        Index(
            "ix_part_numbers_tenant_number",
            "tenant_id",
            "normalized_number",
        ),
        # History is ordered by sequence within a part.
        Index("ix_part_numbers_part_sequence", "part_id", "sequence"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
    )

    # Insertion order assigned by the database. created_at can tie for rows
    # written in the same transaction; sequence never does, so it is the
    # stable history order.
    sequence: Mapped[int] = mapped_column(
        BigInteger,
        Identity(always=True),
        nullable=False,
    )

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("tenants.id"),
        nullable=False,
    )

    part_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        # Enforced by the composite (part_id, tenant_id) foreign key.
        nullable=False,
    )

    # As entered, trimmed.
    number: Mapped[str] = mapped_column(
        String(100),
        nullable=False,
    )

    # The single definition of normalization: computed by the database so
    # application code and migrations can never disagree.
    normalized_number: Mapped[str] = mapped_column(
        String(100),
        Computed("upper(btrim(number))", persisted=True),
    )

    kind: Mapped[str] = mapped_column(
        String(20),
        nullable=False,
    )

    note: Mapped[str | None] = mapped_column(
        Text,
        nullable=True,
    )

    # NULL for rows created by the migration backfill.
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )

    retired_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )

    retired_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )


class PartBarcodeDB(Base):
    """A barcode printed on a part or its package.

    Scanning it gives the part and `factor` units of it: a box barcode with
    factor 12 adds 12 pieces. A code identifies one thing in the tenant: it
    is never also an active article number or alias (checked by
    PartsService under an advisory lock on the code).
    """

    __tablename__ = "part_barcodes"

    __table_args__ = (
        ForeignKeyConstraint(
            ["part_id", "tenant_id"],
            ["parts.id", "parts.tenant_id"],
            name="fk_part_barcodes_part_same_tenant",
        ),
        CheckConstraint(
            "symbology IN ({})".format(
                ", ".join(f"'{name}'" for name in BARCODE_SYMBOLOGIES)
            ),
            name="ck_part_barcodes_symbology",
        ),
        CheckConstraint(
            "code <> '' AND code = btrim(code)",
            name="ck_part_barcodes_code_trimmed",
        ),
        CheckConstraint(
            f"code !~ '{FORBIDDEN_POSTGRES_CLASS}'",
            name="ck_part_barcodes_allowed_characters",
        ),
        CheckConstraint(
            "package IS NULL OR (package <> '' AND package = btrim(package))",
            name="ck_part_barcodes_package_trimmed",
        ),
        CheckConstraint(
            "factor > 0",
            name="ck_part_barcodes_factor_positive",
        ),
        Index(
            "uq_part_barcodes_tenant_code",
            "tenant_id",
            "normalized_code",
            unique=True,
        ),
        Index("ix_part_barcodes_part_id", "part_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
    )

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("tenants.id", name="fk_part_barcodes_tenant_id_tenants"),
        nullable=False,
    )

    part_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        # Enforced by the composite (part_id, tenant_id) foreign key.
        nullable=False,
    )

    code: Mapped[str] = mapped_column(String(100), nullable=False)

    # Same normalization as part_numbers.normalized_number, so a scanned
    # code is compared the same way whichever table it is in.
    normalized_code: Mapped[str] = mapped_column(
        String(100),
        Computed("upper(btrim(code))", persisted=True),
    )

    symbology: Mapped[str] = mapped_column(String(20), nullable=False)

    # What the code is printed on, e.g. "kartong". NULL: a single unit.
    package: Mapped[str | None] = mapped_column(String(30), nullable=True)

    # Units of the part per scan.
    factor: Mapped[Decimal] = mapped_column(
        QUANTITY,
        nullable=False,
        default=Decimal("1"),
        server_default="1",
    )

    created_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", name="fk_part_barcodes_created_by_users"),
        nullable=True,
    )

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )


class PartWithdrawalDB(Base):
    __tablename__ = "part_withdrawals"

    __table_args__ = (
        CheckConstraint(
            "quantity > 0",
            name="ck_part_withdrawals_quantity_positive",
        ),
        ForeignKeyConstraint(
            ["part_id", "tenant_id"],
            ["parts.id", "parts.tenant_id"],
            name="fk_part_withdrawals_part_same_tenant",
        ),
        ForeignKeyConstraint(
            ["work_order_id", "tenant_id"],
            ["work_orders.id", "work_orders.tenant_id"],
            name="fk_part_withdrawals_work_order_same_tenant",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
    )

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("tenants.id"),
        nullable=False,
        index=True,
    )

    part_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        # References are enforced by the composite (id, tenant_id) foreign keys
        # in __table_args__, which also guarantee the same tenant.
        nullable=False,
    )

    work_order_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        # References are enforced by the composite (id, tenant_id) foreign keys
        # in __table_args__, which also guarantee the same tenant.
        nullable=False,
    )

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=False,
    )

    quantity: Mapped[Decimal] = mapped_column(
        QUANTITY,
        nullable=False,
    )

    # How much of `quantity` the recorded stock did not cover. The part was
    # on the shelf but not in the system; the withdrawal is still registered
    # so the technician is never blocked, and the part is flagged for count.
    shortfall: Mapped[Decimal] = mapped_column(
        QUANTITY,
        nullable=False,
        default=Decimal("0"),
        server_default="0",
    )

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )


class PartReturnDB(Base):
    """Unused material returned from a work order to stock.

    The counterpart of a withdrawal. Never changed or deleted; the net
    quantity of a part on a work order is withdrawals minus returns.
    """

    __tablename__ = "part_returns"

    __table_args__ = (
        CheckConstraint(
            "quantity > 0",
            name="ck_part_returns_quantity_positive",
        ),
        ForeignKeyConstraint(
            ["part_id", "tenant_id"],
            ["parts.id", "parts.tenant_id"],
            name="fk_part_returns_part_same_tenant",
        ),
        ForeignKeyConstraint(
            ["work_order_id", "tenant_id"],
            ["work_orders.id", "work_orders.tenant_id"],
            name="fk_part_returns_work_order_same_tenant",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
    )

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("tenants.id"),
        nullable=False,
        index=True,
    )

    part_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)

    work_order_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), nullable=False,
    )

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=False,
    )

    quantity: Mapped[Decimal] = mapped_column(QUANTITY, nullable=False)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )


class StockReceiptDB(Base):
    """Material received into stock (goods receipt).

    Each receipt increases the part's stock in the same transaction, under
    the same row lock as withdrawals and reconciliations. Receipts are never
    changed or deleted, so they form the audit record of every increase.

    idempotency_key identifies one logical receipt, chosen by the client.
    The unique constraint guarantees that a repeated request (e.g. a retry
    after a network error) cannot register the same receipt twice.
    """

    __tablename__ = "stock_receipts"

    __table_args__ = (
        CheckConstraint(
            "quantity > 0",
            name="ck_stock_receipts_quantity_positive",
        ),
        CheckConstraint(
            "reference IS NULL OR (btrim(reference) <> '' "
            "AND reference = btrim(reference))",
            name="ck_stock_receipts_reference_trimmed",
        ),
        ForeignKeyConstraint(
            ["part_id", "tenant_id"],
            ["parts.id", "parts.tenant_id"],
            name="fk_stock_receipts_part_same_tenant",
        ),
        ForeignKeyConstraint(
            ["work_order_id", "tenant_id"],
            ["work_orders.id", "work_orders.tenant_id"],
            name="fk_stock_receipts_work_order_same_tenant",
        ),
        UniqueConstraint(
            "tenant_id",
            "idempotency_key",
            name="uq_stock_receipts_tenant_idempotency_key",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
    )

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("tenants.id"),
        nullable=False,
        index=True,
    )

    part_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        # References are enforced by the composite (id, tenant_id) foreign key
        # in __table_args__, which also guarantees the same tenant.
        nullable=False,
    )

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=False,
    )

    quantity: Mapped[Decimal] = mapped_column(
        QUANTITY,
        nullable=False,
    )

    # Free-text reference such as a delivery note or purchase order number.
    # There is no supplier or purchase order model.
    reference: Mapped[str | None] = mapped_column(
        String(100),
        nullable=True,
    )

    # From the Idempotency-Key request header; unique per tenant.
    # Goods ordered for a specific repair: received and put straight on
    # this work order (a withdrawal is registered in the same transaction).
    work_order_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        nullable=True,
    )

    idempotency_key: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        nullable=False,
    )

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )


class ReconciliationDB(Base):
    __tablename__ = "reconciliations"

    __table_args__ = (
        CheckConstraint(
            "status IN ('pending', 'approved', 'rejected')",
            name="ck_reconciliations_status",
        ),
        CheckConstraint(
            "expected_quantity >= 0",
            name="ck_reconciliations_expected_nonnegative",
        ),
        CheckConstraint(
            "actual_quantity >= 0",
            name="ck_reconciliations_actual_nonnegative",
        ),
        ForeignKeyConstraint(
            ["part_id", "tenant_id"],
            ["parts.id", "parts.tenant_id"],
            name="fk_reconciliations_part_same_tenant",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
    )

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("tenants.id"),
        nullable=False,
        index=True,
    )

    part_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        # References are enforced by the composite (id, tenant_id) foreign keys
        # in __table_args__, which also guarantee the same tenant.
        nullable=False,
    )

    expected_quantity: Mapped[Decimal] = mapped_column(
        QUANTITY,
        nullable=False,
    )

    actual_quantity: Mapped[Decimal] = mapped_column(
        QUANTITY,
        nullable=False,
    )

    status: Mapped[str] = mapped_column(
        String(30),
        nullable=False,
        default="pending",
    )

    notes: Mapped[str | None] = mapped_column(
        Text,
        nullable=True,
    )

    # Who registered the count. NULL for reconciliations created before
    # this was recorded (migration b5e2d8c4f1a9); always set by the API.
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey(
            "users.id",
            name="fk_reconciliations_created_by_users",
        ),
        nullable=True,
    )

    reviewed_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )

    reviewed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )
