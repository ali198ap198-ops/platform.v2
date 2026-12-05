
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
from sqlalchemy.schema import FetchedValue

from app.database import Base
from app.workshop.part_number_rules import FORBIDDEN_POSTGRES_CLASS


# Quantities in the part's unit: whole pieces, or litres, metres and
# kilograms with up to three decimals (see PartDB.whole_units).
QUANTITY = Numeric(12, 3)

BARCODE_SYMBOLOGIES = (
    "ean13", "ean8", "upca", "code128", "code39", "qr", "datamatrix", "other",
)

# Kinds of stock location, from the top of the tree down. A vehicle is a
# location of its own (a technician's van) with no parent.
LOCATION_KINDS = ("warehouse", "zone", "shelf", "bin", "vehicle")

# Kinds of ledger row. Receipts, returns, incoming transfers and opening
# balances add stock; withdrawals and outgoing transfers take it; a count
# adjustment does either.
MOVEMENT_KINDS = (
    "opening_balance", "receipt", "withdrawal", "return",
    "transfer_out", "transfer_in", "count_adjustment",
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
        ForeignKeyConstraint(
            ["default_location_id", "tenant_id"],
            ["stock_locations.id", "stock_locations.tenant_id"],
            name="fk_parts_default_location_same_tenant",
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

    # Where the part is normally kept: receipts go here unless another
    # location is given, and it is shown as the part's shelf. NULL: the
    # tenant's default location.
    default_location_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        # Enforced by the composite (default_location_id, tenant_id) key.
        nullable=True,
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

    # Stock per location, written only by the ledger (stock_movements).
    balances: Mapped[list["StockBalanceDB"]] = relationship(
        viewonly=True,
        lazy="selectin",
        order_by="StockBalanceDB.location_id",
    )

    default_location: Mapped["StockLocationDB | None"] = relationship(
        viewonly=True,
        lazy="selectin",
        primaryjoin="PartDB.default_location_id == StockLocationDB.id",
        foreign_keys="PartDB.default_location_id",
    )

    @property
    def stock_quantity(self) -> Decimal:
        """Total stock over all locations; may be negative."""
        return sum((balance.quantity for balance in self.balances), Decimal("0"))

    @property
    def needs_count(self) -> bool:
        """Some location of the part is flagged for a count."""
        return any(balance.needs_count for balance in self.balances)

    @property
    def stock_balances(self) -> list["StockBalanceDB"]:
        """Locations that hold stock of the part or are flagged."""
        return [b for b in self.balances if b.quantity != 0 or b.needs_count]

    @property
    def location(self) -> str | None:
        """Code of the default location, shown as the part's shelf."""
        return self.default_location.code if self.default_location else None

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
        ForeignKeyConstraint(
            ["location_id", "tenant_id"],
            ["stock_locations.id", "stock_locations.tenant_id"],
            name="fk_part_withdrawals_location_same_tenant",
        ),
        UniqueConstraint("id", "tenant_id", name="uq_part_withdrawals_id_tenant"),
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

    # Where the material was taken from.
    location_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        # Enforced by the composite (location_id, tenant_id) foreign key.
        nullable=False,
    )

    # How much of `quantity` the location's recorded stock did not cover.
    # The part was there but not in the system; the withdrawal is still
    # registered so the technician is never blocked, the location's
    # balance goes below zero and it is flagged for a count.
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
        ForeignKeyConstraint(
            ["location_id", "tenant_id"],
            ["stock_locations.id", "stock_locations.tenant_id"],
            name="fk_part_returns_location_same_tenant",
        ),
        UniqueConstraint("id", "tenant_id", name="uq_part_returns_id_tenant"),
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

    # Where the material was put back.
    location_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        # Enforced by the composite (location_id, tenant_id) foreign key.
        nullable=False,
    )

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
        ForeignKeyConstraint(
            ["location_id", "tenant_id"],
            ["stock_locations.id", "stock_locations.tenant_id"],
            name="fk_stock_receipts_location_same_tenant",
        ),
        UniqueConstraint("id", "tenant_id", name="uq_stock_receipts_id_tenant"),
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

    # Where the goods were put. Goods received straight onto a work order
    # pass through this location (in and out in the same transaction).
    location_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        # Enforced by the composite (location_id, tenant_id) foreign key.
        nullable=False,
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
            "actual_quantity >= 0",
            name="ck_reconciliations_actual_nonnegative",
        ),
        ForeignKeyConstraint(
            ["part_id", "tenant_id"],
            ["parts.id", "parts.tenant_id"],
            name="fk_reconciliations_part_same_tenant",
        ),
        ForeignKeyConstraint(
            ["location_id", "tenant_id"],
            ["stock_locations.id", "stock_locations.tenant_id"],
            name="fk_reconciliations_location_same_tenant",
        ),
        UniqueConstraint("id", "tenant_id", name="uq_reconciliations_id_tenant"),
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

    # The counted location.
    location_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        # Enforced by the composite (location_id, tenant_id) foreign key.
        nullable=False,
    )

    # The location's recorded stock when the count was registered; below
    # zero when more was taken than the system knew of.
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


class StockLocationDB(Base):
    """A place where stock is kept: warehouse, zone, shelf, bin or vehicle.

    The tree is warehouse -> zone -> shelf -> bin; a shelf may also sit
    directly in a warehouse. A vehicle is a technician's van, a location
    of its own without a parent. The database trigger
    stock_locations_check_parent enforces the tree (see the migration).

    Locations are archived, never deleted: documents and the ledger point
    at them. An archived location takes no new stock, and its code can be
    used again.
    """

    __tablename__ = "stock_locations"

    __table_args__ = (
        UniqueConstraint("id", "tenant_id", name="uq_stock_locations_id_tenant"),
        ForeignKeyConstraint(
            ["parent_id", "tenant_id"],
            ["stock_locations.id", "stock_locations.tenant_id"],
            name="fk_stock_locations_parent_same_tenant",
        ),
        CheckConstraint(
            "kind IN ({})".format(", ".join(f"'{kind}'" for kind in LOCATION_KINDS)),
            name="ck_stock_locations_kind",
        ),
        CheckConstraint(
            "code <> '' AND code = btrim(code) AND code = upper(code)",
            name="ck_stock_locations_code_trimmed",
        ),
        CheckConstraint(
            "name <> '' AND name = btrim(name)",
            name="ck_stock_locations_name_trimmed",
        ),
        # Only a vehicle belongs to a technician, and it always does.
        CheckConstraint(
            "(kind = 'vehicle') = (technician_id IS NOT NULL)",
            name="ck_stock_locations_vehicle_technician",
        ),
        CheckConstraint(
            "NOT is_default OR (kind <> 'vehicle' AND archived_at IS NULL)",
            name="ck_stock_locations_default_kind",
        ),
        Index(
            "uq_stock_locations_tenant_code_active",
            "tenant_id",
            "code",
            unique=True,
            postgresql_where=text("archived_at IS NULL"),
        ),
        Index(
            "uq_stock_locations_tenant_default",
            "tenant_id",
            unique=True,
            postgresql_where=text("is_default"),
        ),
        Index(
            "uq_stock_locations_tenant_vehicle_technician",
            "tenant_id",
            "technician_id",
            unique=True,
            postgresql_where=text("technician_id IS NOT NULL AND archived_at IS NULL"),
        ),
        Index("ix_stock_locations_parent_id", "parent_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
    )

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("tenants.id", name="fk_stock_locations_tenant_id_tenants"),
        nullable=False,
    )

    parent_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        # Enforced by the composite (parent_id, tenant_id) foreign key.
        nullable=True,
    )

    kind: Mapped[str] = mapped_column(String(20), nullable=False)

    # Short code on the label, unique among the tenant's active locations,
    # e.g. "HL", "A", "14B" or "BIL-3". Stored in upper case.
    code: Mapped[str] = mapped_column(String(30), nullable=False)

    name: Mapped[str] = mapped_column(String(100), nullable=False)

    # The van's technician (vehicles only).
    technician_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", name="fk_stock_locations_technician_id_users"),
        nullable=True,
    )

    # Where stock goes when nothing else is given: exactly one per tenant.
    is_default: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default="false",
    )

    created_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", name="fk_stock_locations_created_by_users"),
        nullable=True,
    )

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )

    archived_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )

    archived_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", name="fk_stock_locations_archived_by_users"),
        nullable=True,
    )


class StockBalanceDB(Base):
    """Stock of one part at one location.

    Written only by the ledger: the trigger on stock_movements adds every
    movement to its balance in the same statement, and the trigger
    stock_balances_guard refuses any other change of the quantity. The
    quantity may go below zero (more was taken than the system knew of);
    the balance is then flagged for a count until a count is approved.
    """

    __tablename__ = "stock_balances"

    __table_args__ = (
        ForeignKeyConstraint(
            ["part_id", "tenant_id"],
            ["parts.id", "parts.tenant_id"],
            name="fk_stock_balances_part_same_tenant",
        ),
        ForeignKeyConstraint(
            ["location_id", "tenant_id"],
            ["stock_locations.id", "stock_locations.tenant_id"],
            name="fk_stock_balances_location_same_tenant",
        ),
        Index("ix_stock_balances_location_id", "location_id"),
    )

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("tenants.id", name="fk_stock_balances_tenant_id_tenants"),
        primary_key=True,
    )

    part_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)

    location_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)

    quantity: Mapped[Decimal] = mapped_column(
        QUANTITY,
        nullable=False,
        default=Decimal("0"),
        server_default="0",
    )

    # Set by the ledger when the balance goes below zero, and by the
    # migration for parts that were flagged; cleared by an approved count.
    needs_count: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default="false",
    )

    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=text("now()"),
    )

    location: Mapped["StockLocationDB"] = relationship(
        viewonly=True,
        lazy="selectin",
        primaryjoin="StockBalanceDB.location_id == StockLocationDB.id",
        foreign_keys="StockBalanceDB.location_id",
    )

    @property
    def location_code(self) -> str:
        return self.location.code


class StockTransferDB(Base):
    """Stock moved from one location to another, e.g. to a van.

    Recorded as two ledger rows (transfer_out and transfer_in). Never
    changed or deleted. idempotency_key works as for receipts: a repeated
    request returns the first transfer instead of moving stock twice.
    """

    __tablename__ = "stock_transfers"

    __table_args__ = (
        CheckConstraint("quantity > 0", name="ck_stock_transfers_quantity_positive"),
        CheckConstraint(
            "from_location_id <> to_location_id",
            name="ck_stock_transfers_different_locations",
        ),
        ForeignKeyConstraint(
            ["part_id", "tenant_id"],
            ["parts.id", "parts.tenant_id"],
            name="fk_stock_transfers_part_same_tenant",
        ),
        ForeignKeyConstraint(
            ["from_location_id", "tenant_id"],
            ["stock_locations.id", "stock_locations.tenant_id"],
            name="fk_stock_transfers_from_location_same_tenant",
        ),
        ForeignKeyConstraint(
            ["to_location_id", "tenant_id"],
            ["stock_locations.id", "stock_locations.tenant_id"],
            name="fk_stock_transfers_to_location_same_tenant",
        ),
        UniqueConstraint("id", "tenant_id", name="uq_stock_transfers_id_tenant"),
        UniqueConstraint(
            "tenant_id",
            "idempotency_key",
            name="uq_stock_transfers_tenant_idempotency_key",
        ),
        Index("ix_stock_transfers_tenant_id_created_at", "tenant_id", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
    )

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("tenants.id", name="fk_stock_transfers_tenant_id_tenants"),
        nullable=False,
    )

    part_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)

    from_location_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)

    to_location_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)

    quantity: Mapped[Decimal] = mapped_column(QUANTITY, nullable=False)

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", name="fk_stock_transfers_user_id_users"),
        nullable=False,
    )

    idempotency_key: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )


# The document column each movement kind must point at (opening balances
# point at none).
MOVEMENT_DOCUMENTS = {
    "opening_balance": None,
    "receipt": "receipt_id",
    "withdrawal": "withdrawal_id",
    "return": "return_id",
    "transfer_out": "transfer_id",
    "transfer_in": "transfer_id",
    "count_adjustment": "reconciliation_id",
}


def _movement_document_check() -> str:
    columns = sorted({column for column in MOVEMENT_DOCUMENTS.values() if column})
    rules = [
        f"(kind IN ({', '.join(repr(k) for k, c in MOVEMENT_DOCUMENTS.items() if c == column)}))"
        f" = ({column} IS NOT NULL)"
        for column in columns
    ]
    return " AND ".join(rules)


class StockMovementDB(Base):
    """The stock ledger: one row per change of a balance, never changed.

    `quantity` is signed: positive in, negative out. The BEFORE INSERT
    trigger stock_movements_apply adds it to the balance of the part at
    the location, writes the result to `balance_after`, and refuses an
    archived location. UPDATE and DELETE are refused by
    stock_movements_append_only.
    """

    __tablename__ = "stock_movements"

    __table_args__ = (
        CheckConstraint(
            "kind IN ({})".format(", ".join(f"'{kind}'" for kind in MOVEMENT_KINDS)),
            name="ck_stock_movements_kind",
        ),
        CheckConstraint(
            "(kind IN ('opening_balance', 'receipt', 'return', 'transfer_in') AND quantity > 0)"
            " OR (kind IN ('withdrawal', 'transfer_out') AND quantity < 0)"
            " OR (kind = 'count_adjustment' AND quantity <> 0)",
            name="ck_stock_movements_quantity_sign",
        ),
        CheckConstraint(
            _movement_document_check(),
            name="ck_stock_movements_document",
        ),
        CheckConstraint(
            "user_id IS NOT NULL OR kind = 'opening_balance'",
            name="ck_stock_movements_user",
        ),
        ForeignKeyConstraint(
            ["part_id", "tenant_id"],
            ["parts.id", "parts.tenant_id"],
            name="fk_stock_movements_part_same_tenant",
        ),
        ForeignKeyConstraint(
            ["location_id", "tenant_id"],
            ["stock_locations.id", "stock_locations.tenant_id"],
            name="fk_stock_movements_location_same_tenant",
        ),
        ForeignKeyConstraint(
            ["receipt_id", "tenant_id"],
            ["stock_receipts.id", "stock_receipts.tenant_id"],
            name="fk_stock_movements_receipt_same_tenant",
        ),
        ForeignKeyConstraint(
            ["withdrawal_id", "tenant_id"],
            ["part_withdrawals.id", "part_withdrawals.tenant_id"],
            name="fk_stock_movements_withdrawal_same_tenant",
        ),
        ForeignKeyConstraint(
            ["return_id", "tenant_id"],
            ["part_returns.id", "part_returns.tenant_id"],
            name="fk_stock_movements_return_same_tenant",
        ),
        ForeignKeyConstraint(
            ["transfer_id", "tenant_id"],
            ["stock_transfers.id", "stock_transfers.tenant_id"],
            name="fk_stock_movements_transfer_same_tenant",
        ),
        ForeignKeyConstraint(
            ["reconciliation_id", "tenant_id"],
            ["reconciliations.id", "reconciliations.tenant_id"],
            name="fk_stock_movements_reconciliation_same_tenant",
        ),
        Index("ix_stock_movements_part_sequence", "tenant_id", "part_id", "sequence"),
        Index("ix_stock_movements_location_sequence", "tenant_id", "location_id", "sequence"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
    )

    # Ledger order assigned by the database. A transfer writes two rows in
    # one transaction with the same created_at; sequence never ties, so it
    # orders the ledger and pages it.
    sequence: Mapped[int] = mapped_column(
        BigInteger,
        Identity(always=True),
        nullable=False,
    )

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("tenants.id", name="fk_stock_movements_tenant_id_tenants"),
        nullable=False,
    )

    part_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)

    location_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)

    kind: Mapped[str] = mapped_column(String(20), nullable=False)

    quantity: Mapped[Decimal] = mapped_column(QUANTITY, nullable=False)

    # The location's balance after this movement, set by the trigger.
    balance_after: Mapped[Decimal] = mapped_column(
        QUANTITY,
        nullable=False,
        server_default=FetchedValue(),
    )

    # NULL only for opening balances written by the migration.
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", name="fk_stock_movements_user_id_users"),
        nullable=True,
    )

    receipt_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    withdrawal_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    return_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    transfer_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    reconciliation_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )
