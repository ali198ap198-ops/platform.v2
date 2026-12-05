"""add stock locations, balances per location, transfers and the stock ledger

New tables:
- stock_locations: warehouse -> zone -> shelf -> bin, and vehicles (a
  technician's van, without a parent). One default location per tenant.
  The trigger stock_locations_check_parent keeps the tree valid, keeps a
  location's kind fixed, and refuses to archive a location that has
  active locations in it or holds (or is flagged for) stock.
- stock_balances: stock of a part at a location, which may go below zero
  and is then flagged for a count (needs_count). Written only through the
  ledger: the trigger stock_balances_guard refuses any other change of a
  quantity.
- stock_transfers: stock moved between two locations, idempotent per key.
- stock_movements: the ledger, one row per change of a balance, never
  changed (trigger stock_movements_append_only). Its BEFORE INSERT
  trigger stock_movements_apply adds the movement to the balance, writes
  the new balance to balance_after, flags a balance that goes below zero,
  and refuses an archived location.

Changed tables:
- parts: default_location_id replaces the free-text location; the stock
  and needs_count columns move to stock_balances.
- part_withdrawals, part_returns, stock_receipts and reconciliations get
  location_id (NOT NULL). reconciliations.expected_quantity may now be
  below zero.

Data moved by the upgrade, per tenant:
- a default warehouse "Huvudlager" (code HUVUDLAGER);
- one shelf in it per distinct parts.location text (code = the text in
  upper case, name "Hylla <code>"), which becomes the part's default
  location;
- an opening balance in the ledger (no user, kind opening_balance) for
  every part with stock, at its shelf or else in Huvudlager;
- needs_count moves to the part's balance at that location;
- every existing withdrawal, return, receipt and count gets the part's
  location as it is at the time of the upgrade (where the stock was
  kept).

Preflight: aborts without changes if stock_locations already exists, or if
a location text is longer than 30 characters after trimming.

Downgrade refuses, without changes, if a part's total stock or a count's
expected quantity is below zero (the old schema cannot hold that).
Otherwise each part's stock becomes the sum over its locations, its
location text the code of its default location, and needs_count whether
any location is flagged. **The locations, the per-location balances, the
ledger, the transfers and the locations of documents are lost.**

Revision ID: a3c9e5f17b42
Revises: 8c1d5a7e3f20
Create Date: 2026-12-05 18:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'a3c9e5f17b42'
down_revision: Union[str, Sequence[str], None] = '8c1d5a7e3f20'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# Written out here, not imported, so the migration never changes with the code.
LOCATION_KINDS = ('warehouse', 'zone', 'shelf', 'bin', 'vehicle')
MOVEMENT_KINDS = (
    'opening_balance', 'receipt', 'withdrawal', 'return',
    'transfer_out', 'transfer_in', 'count_adjustment',
)
DOCUMENT_TABLES = ('part_withdrawals', 'part_returns', 'stock_receipts', 'reconciliations')
DEFAULT_CODE = 'HUVUDLAGER'
DEFAULT_NAME = 'Huvudlager'

MOVEMENT_DOCUMENT_CHECK = (
    "(kind IN ('receipt')) = (receipt_id IS NOT NULL)"
    " AND (kind IN ('count_adjustment')) = (reconciliation_id IS NOT NULL)"
    " AND (kind IN ('return')) = (return_id IS NOT NULL)"
    " AND (kind IN ('transfer_out', 'transfer_in')) = (transfer_id IS NOT NULL)"
    " AND (kind IN ('withdrawal')) = (withdrawal_id IS NOT NULL)"
)

CHECK_PARENT_FUNCTION = """
CREATE OR REPLACE FUNCTION stock_locations_check_parent() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    parent_kind text;
    parent_archived timestamptz;
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.kind <> OLD.kind THEN
        RAISE EXCEPTION 'the kind of a stock location cannot change'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_stock_locations_kind_fixed';
    END IF;

    IF TG_OP = 'UPDATE' AND NEW.archived_at IS NOT NULL AND OLD.archived_at IS NULL THEN
        IF EXISTS (SELECT 1 FROM stock_locations
                   WHERE parent_id = NEW.id AND archived_at IS NULL) THEN
            RAISE EXCEPTION 'stock location % has active locations in it', NEW.id
                USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_stock_locations_archive_children';
        END IF;
        IF EXISTS (SELECT 1 FROM stock_balances
                   WHERE location_id = NEW.id AND (quantity <> 0 OR needs_count)) THEN
            RAISE EXCEPTION 'stock location % holds or is flagged for stock', NEW.id
                USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_stock_locations_archive_empty';
        END IF;
    END IF;

    IF NEW.parent_id IS NULL THEN
        IF NEW.kind IN ('zone', 'shelf', 'bin') THEN
            RAISE EXCEPTION 'a stock location of kind % must have a parent', NEW.kind
                USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_stock_locations_parent';
        END IF;
        RETURN NEW;
    END IF;

    IF TG_OP = 'UPDATE' AND NEW.parent_id = OLD.parent_id THEN
        RETURN NEW;
    END IF;

    SELECT kind, archived_at INTO parent_kind, parent_archived
      FROM stock_locations
     WHERE id = NEW.parent_id AND tenant_id = NEW.tenant_id;
    IF NOT FOUND THEN
        -- The composite foreign key reports it.
        RETURN NEW;
    END IF;

    IF NOT (
        (NEW.kind = 'zone' AND parent_kind = 'warehouse')
        OR (NEW.kind = 'shelf' AND parent_kind IN ('warehouse', 'zone'))
        OR (NEW.kind = 'bin' AND parent_kind = 'shelf')
    ) THEN
        RAISE EXCEPTION 'a stock location of kind % cannot be in a %', NEW.kind, parent_kind
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_stock_locations_parent';
    END IF;
    IF parent_archived IS NOT NULL THEN
        RAISE EXCEPTION 'the parent stock location is archived'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_stock_locations_parent_active';
    END IF;
    RETURN NEW;
END;
$$
"""

BALANCE_GUARD_FUNCTION = """
CREATE OR REPLACE FUNCTION stock_balances_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    -- Changes made by stock_movements_apply run one trigger level deeper.
    IF pg_trigger_depth() > 1 THEN
        IF TG_OP = 'DELETE' THEN
            RETURN OLD;
        END IF;
        RETURN NEW;
    END IF;

    IF TG_OP = 'INSERT' AND NEW.quantity <> 0 THEN
        RAISE EXCEPTION 'stock balances change only through stock_movements'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_stock_balances_through_ledger';
    END IF;
    IF TG_OP = 'UPDATE' AND (
        NEW.quantity <> OLD.quantity
        OR NEW.tenant_id <> OLD.tenant_id
        OR NEW.part_id <> OLD.part_id
        OR NEW.location_id <> OLD.location_id
    ) THEN
        RAISE EXCEPTION 'stock balances change only through stock_movements'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_stock_balances_through_ledger';
    END IF;
    IF TG_OP = 'DELETE' THEN
        IF OLD.quantity <> 0 THEN
            RAISE EXCEPTION 'stock balances change only through stock_movements'
                USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_stock_balances_through_ledger';
        END IF;
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$
"""

APPLY_MOVEMENT_FUNCTION = """
CREATE OR REPLACE FUNCTION stock_movements_apply() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    location_archived timestamptz;
    new_balance numeric(12, 3);
BEGIN
    -- FOR SHARE: archiving the location (FOR UPDATE) waits for this
    -- movement, and a movement waits for an archiving in progress.
    SELECT archived_at INTO location_archived
      FROM stock_locations
     WHERE id = NEW.location_id AND tenant_id = NEW.tenant_id
       FOR SHARE;
    IF FOUND AND location_archived IS NOT NULL THEN
        RAISE EXCEPTION 'stock location % is archived', NEW.location_id
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_stock_movements_location_active';
    END IF;

    INSERT INTO stock_balances AS b
        (tenant_id, part_id, location_id, quantity, needs_count, updated_at)
    VALUES
        (NEW.tenant_id, NEW.part_id, NEW.location_id, NEW.quantity, NEW.quantity < 0, NEW.created_at)
    ON CONFLICT (tenant_id, part_id, location_id) DO UPDATE
        SET quantity = b.quantity + EXCLUDED.quantity,
            needs_count = b.needs_count OR (b.quantity + EXCLUDED.quantity < 0),
            updated_at = EXCLUDED.updated_at
    RETURNING b.quantity INTO new_balance;

    NEW.balance_after := new_balance;
    RETURN NEW;
END;
$$
"""

APPEND_ONLY_FUNCTION = """
CREATE OR REPLACE FUNCTION stock_movements_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'stock_movements can only be added to: % is not allowed', TG_OP;
END;
$$
"""


def _location_fk(table: str, column: str = 'location_id', name: str | None = None) -> None:
    op.create_foreign_key(
        name or f'fk_{table}_location_same_tenant', table, 'stock_locations',
        [column, 'tenant_id'], ['id', 'tenant_id'],
    )


def _create_tables() -> None:
    op.create_table(
        'stock_locations',
        sa.Column('id', sa.UUID(), nullable=False),
        sa.Column('tenant_id', sa.UUID(), nullable=False),
        sa.Column('parent_id', sa.UUID(), nullable=True),
        sa.Column('kind', sa.String(length=20), nullable=False),
        sa.Column('code', sa.String(length=30), nullable=False),
        sa.Column('name', sa.String(length=100), nullable=False),
        sa.Column('technician_id', sa.UUID(), nullable=True),
        sa.Column('is_default', sa.Boolean(), server_default='false', nullable=False),
        sa.Column('created_by', sa.UUID(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('archived_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('archived_by', sa.UUID(), nullable=True),
        sa.CheckConstraint(
            'kind IN ({})'.format(', '.join(f"'{kind}'" for kind in LOCATION_KINDS)),
            name='ck_stock_locations_kind',
        ),
        sa.CheckConstraint(
            "code <> '' AND code = btrim(code) AND code = upper(code)",
            name='ck_stock_locations_code_trimmed',
        ),
        sa.CheckConstraint("name <> '' AND name = btrim(name)", name='ck_stock_locations_name_trimmed'),
        sa.CheckConstraint(
            "(kind = 'vehicle') = (technician_id IS NOT NULL)",
            name='ck_stock_locations_vehicle_technician',
        ),
        sa.CheckConstraint(
            "NOT is_default OR (kind <> 'vehicle' AND archived_at IS NULL)",
            name='ck_stock_locations_default_kind',
        ),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_stock_locations_tenant_id_tenants'),
        sa.ForeignKeyConstraint(
            ['technician_id'], ['users.id'], name='fk_stock_locations_technician_id_users',
        ),
        sa.ForeignKeyConstraint(['created_by'], ['users.id'], name='fk_stock_locations_created_by_users'),
        sa.ForeignKeyConstraint(['archived_by'], ['users.id'], name='fk_stock_locations_archived_by_users'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('id', 'tenant_id', name='uq_stock_locations_id_tenant'),
    )
    op.create_foreign_key(
        'fk_stock_locations_parent_same_tenant', 'stock_locations', 'stock_locations',
        ['parent_id', 'tenant_id'], ['id', 'tenant_id'],
    )
    op.create_index(
        'uq_stock_locations_tenant_code_active', 'stock_locations', ['tenant_id', 'code'],
        unique=True, postgresql_where=sa.text('archived_at IS NULL'),
    )
    op.create_index(
        'uq_stock_locations_tenant_default', 'stock_locations', ['tenant_id'],
        unique=True, postgresql_where=sa.text('is_default'),
    )
    op.create_index(
        'uq_stock_locations_tenant_vehicle_technician', 'stock_locations',
        ['tenant_id', 'technician_id'], unique=True,
        postgresql_where=sa.text('technician_id IS NOT NULL AND archived_at IS NULL'),
    )
    op.create_index('ix_stock_locations_parent_id', 'stock_locations', ['parent_id'])

    op.create_table(
        'stock_balances',
        sa.Column('tenant_id', sa.UUID(), nullable=False),
        sa.Column('part_id', sa.UUID(), nullable=False),
        sa.Column('location_id', sa.UUID(), nullable=False),
        sa.Column('quantity', sa.Numeric(12, 3), server_default='0', nullable=False),
        sa.Column('needs_count', sa.Boolean(), server_default='false', nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_stock_balances_tenant_id_tenants'),
        sa.ForeignKeyConstraint(
            ['part_id', 'tenant_id'], ['parts.id', 'parts.tenant_id'],
            name='fk_stock_balances_part_same_tenant',
        ),
        sa.ForeignKeyConstraint(
            ['location_id', 'tenant_id'], ['stock_locations.id', 'stock_locations.tenant_id'],
            name='fk_stock_balances_location_same_tenant',
        ),
        sa.PrimaryKeyConstraint('tenant_id', 'part_id', 'location_id'),
    )
    op.create_index('ix_stock_balances_location_id', 'stock_balances', ['location_id'])

    op.create_table(
        'stock_transfers',
        sa.Column('id', sa.UUID(), nullable=False),
        sa.Column('tenant_id', sa.UUID(), nullable=False),
        sa.Column('part_id', sa.UUID(), nullable=False),
        sa.Column('from_location_id', sa.UUID(), nullable=False),
        sa.Column('to_location_id', sa.UUID(), nullable=False),
        sa.Column('quantity', sa.Numeric(12, 3), nullable=False),
        sa.Column('user_id', sa.UUID(), nullable=False),
        sa.Column('idempotency_key', sa.UUID(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint('quantity > 0', name='ck_stock_transfers_quantity_positive'),
        sa.CheckConstraint(
            'from_location_id <> to_location_id', name='ck_stock_transfers_different_locations',
        ),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_stock_transfers_tenant_id_tenants'),
        sa.ForeignKeyConstraint(
            ['part_id', 'tenant_id'], ['parts.id', 'parts.tenant_id'],
            name='fk_stock_transfers_part_same_tenant',
        ),
        sa.ForeignKeyConstraint(
            ['from_location_id', 'tenant_id'], ['stock_locations.id', 'stock_locations.tenant_id'],
            name='fk_stock_transfers_from_location_same_tenant',
        ),
        sa.ForeignKeyConstraint(
            ['to_location_id', 'tenant_id'], ['stock_locations.id', 'stock_locations.tenant_id'],
            name='fk_stock_transfers_to_location_same_tenant',
        ),
        sa.ForeignKeyConstraint(['user_id'], ['users.id'], name='fk_stock_transfers_user_id_users'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('id', 'tenant_id', name='uq_stock_transfers_id_tenant'),
        sa.UniqueConstraint('tenant_id', 'idempotency_key', name='uq_stock_transfers_tenant_idempotency_key'),
    )
    op.create_index(
        'ix_stock_transfers_tenant_id_created_at', 'stock_transfers', ['tenant_id', 'created_at'],
    )

    op.add_column('parts', sa.Column('default_location_id', sa.UUID(), nullable=True))
    op.create_foreign_key(
        'fk_parts_default_location_same_tenant', 'parts', 'stock_locations',
        ['default_location_id', 'tenant_id'], ['id', 'tenant_id'],
    )
    for table in DOCUMENT_TABLES:
        op.add_column(table, sa.Column('location_id', sa.UUID(), nullable=True))
        op.create_unique_constraint(f'uq_{table}_id_tenant', table, ['id', 'tenant_id'])

    op.create_table(
        'stock_movements',
        sa.Column('id', sa.UUID(), nullable=False),
        sa.Column('sequence', sa.BigInteger(), sa.Identity(always=True), nullable=False),
        sa.Column('tenant_id', sa.UUID(), nullable=False),
        sa.Column('part_id', sa.UUID(), nullable=False),
        sa.Column('location_id', sa.UUID(), nullable=False),
        sa.Column('kind', sa.String(length=20), nullable=False),
        sa.Column('quantity', sa.Numeric(12, 3), nullable=False),
        sa.Column('balance_after', sa.Numeric(12, 3), nullable=False),
        sa.Column('user_id', sa.UUID(), nullable=True),
        sa.Column('receipt_id', sa.UUID(), nullable=True),
        sa.Column('withdrawal_id', sa.UUID(), nullable=True),
        sa.Column('return_id', sa.UUID(), nullable=True),
        sa.Column('transfer_id', sa.UUID(), nullable=True),
        sa.Column('reconciliation_id', sa.UUID(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            'kind IN ({})'.format(', '.join(f"'{kind}'" for kind in MOVEMENT_KINDS)),
            name='ck_stock_movements_kind',
        ),
        sa.CheckConstraint(
            "(kind IN ('opening_balance', 'receipt', 'return', 'transfer_in') AND quantity > 0)"
            " OR (kind IN ('withdrawal', 'transfer_out') AND quantity < 0)"
            " OR (kind = 'count_adjustment' AND quantity <> 0)",
            name='ck_stock_movements_quantity_sign',
        ),
        sa.CheckConstraint(MOVEMENT_DOCUMENT_CHECK, name='ck_stock_movements_document'),
        sa.CheckConstraint("user_id IS NOT NULL OR kind = 'opening_balance'", name='ck_stock_movements_user'),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_stock_movements_tenant_id_tenants'),
        sa.ForeignKeyConstraint(['user_id'], ['users.id'], name='fk_stock_movements_user_id_users'),
        sa.ForeignKeyConstraint(
            ['part_id', 'tenant_id'], ['parts.id', 'parts.tenant_id'],
            name='fk_stock_movements_part_same_tenant',
        ),
        sa.ForeignKeyConstraint(
            ['location_id', 'tenant_id'], ['stock_locations.id', 'stock_locations.tenant_id'],
            name='fk_stock_movements_location_same_tenant',
        ),
        sa.ForeignKeyConstraint(
            ['receipt_id', 'tenant_id'], ['stock_receipts.id', 'stock_receipts.tenant_id'],
            name='fk_stock_movements_receipt_same_tenant',
        ),
        sa.ForeignKeyConstraint(
            ['withdrawal_id', 'tenant_id'], ['part_withdrawals.id', 'part_withdrawals.tenant_id'],
            name='fk_stock_movements_withdrawal_same_tenant',
        ),
        sa.ForeignKeyConstraint(
            ['return_id', 'tenant_id'], ['part_returns.id', 'part_returns.tenant_id'],
            name='fk_stock_movements_return_same_tenant',
        ),
        sa.ForeignKeyConstraint(
            ['transfer_id', 'tenant_id'], ['stock_transfers.id', 'stock_transfers.tenant_id'],
            name='fk_stock_movements_transfer_same_tenant',
        ),
        sa.ForeignKeyConstraint(
            ['reconciliation_id', 'tenant_id'], ['reconciliations.id', 'reconciliations.tenant_id'],
            name='fk_stock_movements_reconciliation_same_tenant',
        ),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(
        'ix_stock_movements_part_sequence', 'stock_movements', ['tenant_id', 'part_id', 'sequence'],
    )
    op.create_index(
        'ix_stock_movements_location_sequence', 'stock_movements', ['tenant_id', 'location_id', 'sequence'],
    )


def _create_triggers() -> None:
    op.execute(CHECK_PARENT_FUNCTION)
    op.execute(
        "CREATE TRIGGER stock_locations_check_parent BEFORE INSERT OR UPDATE ON stock_locations "
        "FOR EACH ROW EXECUTE FUNCTION stock_locations_check_parent()"
    )
    op.execute(BALANCE_GUARD_FUNCTION)
    op.execute(
        "CREATE TRIGGER stock_balances_guard BEFORE INSERT OR UPDATE OR DELETE ON stock_balances "
        "FOR EACH ROW EXECUTE FUNCTION stock_balances_guard()"
    )
    op.execute(APPLY_MOVEMENT_FUNCTION)
    op.execute(
        "CREATE TRIGGER stock_movements_apply BEFORE INSERT ON stock_movements "
        "FOR EACH ROW EXECUTE FUNCTION stock_movements_apply()"
    )
    op.execute(APPEND_ONLY_FUNCTION)
    op.execute(
        "CREATE TRIGGER stock_movements_append_only BEFORE UPDATE OR DELETE ON stock_movements "
        "FOR EACH ROW EXECUTE FUNCTION stock_movements_append_only()"
    )


def _move_data(bind) -> None:
    """Huvudlager and shelves per tenant, opening balances, flags and the
    locations of existing documents. Runs with the triggers in place, so
    the balances come from the ledger."""
    tenants = bind.execute(sa.text('SELECT id FROM tenants ORDER BY created_at, id')).scalars().all()
    for tenant_id in tenants:
        shelves = bind.execute(sa.text(
            "SELECT DISTINCT upper(btrim(location)) FROM parts "
            "WHERE tenant_id = :tenant AND btrim(coalesce(location, '')) <> ''"
        ), {'tenant': tenant_id}).scalars().all()

        code = DEFAULT_CODE
        suffix = 2
        while code in shelves:
            code = f'{DEFAULT_CODE}-{suffix}'
            suffix += 1
        warehouse = bind.execute(sa.text(
            "INSERT INTO stock_locations (id, tenant_id, kind, code, name, is_default, created_at) "
            "VALUES (gen_random_uuid(), :tenant, 'warehouse', :code, :name, true, now()) RETURNING id"
        ), {'tenant': tenant_id, 'code': code, 'name': DEFAULT_NAME}).scalar_one()

        for shelf in shelves:
            bind.execute(sa.text(
                "INSERT INTO stock_locations (id, tenant_id, parent_id, kind, code, name, created_at) "
                "VALUES (gen_random_uuid(), :tenant, :warehouse, 'shelf', :code, :name, now())"
            ), {'tenant': tenant_id, 'warehouse': warehouse, 'code': shelf, 'name': f'Hylla {shelf}'})

        bind.execute(sa.text(
            "UPDATE parts p SET default_location_id = l.id FROM stock_locations l "
            "WHERE p.tenant_id = :tenant AND l.tenant_id = :tenant AND l.kind = 'shelf' "
            "AND l.code = upper(btrim(p.location))"
        ), {'tenant': tenant_id})

        # Where each part's stock is: its shelf, or else Huvudlager.
        part_location = (
            "SELECT p.id AS part_id, coalesce(p.default_location_id, :warehouse) AS location_id, "
            "p.stock_quantity, p.needs_count FROM parts p WHERE p.tenant_id = :tenant"
        )
        bind.execute(sa.text(
            "INSERT INTO stock_movements (id, tenant_id, part_id, location_id, kind, quantity, created_at) "
            f"SELECT gen_random_uuid(), :tenant, pl.part_id, pl.location_id, 'opening_balance', "
            f"pl.stock_quantity, now() FROM ({part_location}) pl WHERE pl.stock_quantity > 0"
        ), {'tenant': tenant_id, 'warehouse': warehouse})
        # A flagged part without stock gets an empty, flagged balance.
        bind.execute(sa.text(
            "INSERT INTO stock_balances (tenant_id, part_id, location_id, quantity, needs_count) "
            f"SELECT :tenant, pl.part_id, pl.location_id, 0, true FROM ({part_location}) pl "
            "WHERE pl.needs_count AND pl.stock_quantity = 0"
        ), {'tenant': tenant_id, 'warehouse': warehouse})
        bind.execute(sa.text(
            "UPDATE stock_balances b SET needs_count = true "
            f"FROM ({part_location}) pl WHERE pl.needs_count AND b.tenant_id = :tenant "
            "AND b.part_id = pl.part_id AND b.location_id = pl.location_id"
        ), {'tenant': tenant_id, 'warehouse': warehouse})

        for table in DOCUMENT_TABLES:
            bind.execute(sa.text(
                f"UPDATE {table} d SET location_id = coalesce(p.default_location_id, :warehouse) "
                "FROM parts p WHERE d.tenant_id = :tenant AND p.id = d.part_id AND p.tenant_id = d.tenant_id"
            ), {'tenant': tenant_id, 'warehouse': warehouse})


def upgrade() -> None:
    bind = op.get_bind()

    if 'stock_locations' in sa.inspect(bind).get_table_names():
        raise RuntimeError("Preflight failed: table stock_locations already exists. Nothing was changed.")
    too_long = bind.execute(sa.text(
        "SELECT count(*) FROM parts WHERE length(btrim(location)) > 30"
    )).scalar()
    if too_long:
        raise RuntimeError(
            f"Preflight failed: {too_long} parts have a location text longer than 30 characters. "
            "Nothing was changed."
        )

    _create_tables()
    _create_triggers()
    _move_data(bind)

    for table in DOCUMENT_TABLES:
        op.alter_column(table, 'location_id', existing_type=sa.UUID(), nullable=False)
        _location_fk(table)

    op.drop_constraint('ck_parts_stock_nonnegative', 'parts', type_='check')
    op.drop_column('parts', 'stock_quantity')
    op.drop_column('parts', 'location')
    op.drop_column('parts', 'needs_count')
    op.drop_constraint('ck_reconciliations_expected_nonnegative', 'reconciliations', type_='check')


def downgrade() -> None:
    bind = op.get_bind()

    negative_parts = bind.execute(sa.text(
        "SELECT count(*) FROM (SELECT part_id FROM stock_balances "
        "GROUP BY tenant_id, part_id HAVING sum(quantity) < 0) negative"
    )).scalar()
    negative_counts = bind.execute(sa.text(
        "SELECT count(*) FROM reconciliations WHERE expected_quantity < 0"
    )).scalar()
    if negative_parts or negative_counts:
        raise RuntimeError(
            f"Downgrade refused: {negative_parts} parts have a total stock below zero and "
            f"{negative_counts} counts expected stock below zero. The earlier schema cannot "
            "hold that. Count those parts first. Nothing was changed."
        )

    op.add_column('parts', sa.Column('stock_quantity', sa.Numeric(12, 3), server_default='0', nullable=False))
    op.add_column('parts', sa.Column('location', sa.String(length=30), nullable=True))
    op.add_column('parts', sa.Column('needs_count', sa.Boolean(), server_default='false', nullable=False))
    op.execute(
        "UPDATE parts p SET stock_quantity = totals.quantity, needs_count = totals.flagged "
        "FROM (SELECT tenant_id, part_id, sum(quantity) AS quantity, bool_or(needs_count) AS flagged "
        "      FROM stock_balances GROUP BY tenant_id, part_id) totals "
        "WHERE p.id = totals.part_id AND p.tenant_id = totals.tenant_id"
    )
    op.execute(
        "UPDATE parts p SET location = l.code FROM stock_locations l "
        "WHERE l.id = p.default_location_id AND l.tenant_id = p.tenant_id"
    )
    op.alter_column('parts', 'stock_quantity', server_default=None)
    op.create_check_constraint('ck_parts_stock_nonnegative', 'parts', 'stock_quantity >= 0')
    op.create_check_constraint(
        'ck_reconciliations_expected_nonnegative', 'reconciliations', 'expected_quantity >= 0',
    )

    op.execute("DROP TRIGGER IF EXISTS stock_movements_append_only ON stock_movements")
    op.execute("DROP TRIGGER IF EXISTS stock_movements_apply ON stock_movements")
    op.drop_index('ix_stock_movements_location_sequence', table_name='stock_movements')
    op.drop_index('ix_stock_movements_part_sequence', table_name='stock_movements')
    op.drop_table('stock_movements')

    for table in DOCUMENT_TABLES:
        op.drop_constraint(f'fk_{table}_location_same_tenant', table, type_='foreignkey')
        op.drop_constraint(f'uq_{table}_id_tenant', table, type_='unique')
        op.drop_column(table, 'location_id')
    op.drop_constraint('fk_parts_default_location_same_tenant', 'parts', type_='foreignkey')
    op.drop_column('parts', 'default_location_id')

    op.drop_index('ix_stock_transfers_tenant_id_created_at', table_name='stock_transfers')
    op.drop_table('stock_transfers')

    op.execute("DROP TRIGGER IF EXISTS stock_balances_guard ON stock_balances")
    op.drop_index('ix_stock_balances_location_id', table_name='stock_balances')
    op.drop_table('stock_balances')

    op.execute("DROP TRIGGER IF EXISTS stock_locations_check_parent ON stock_locations")
    op.drop_index('ix_stock_locations_parent_id', table_name='stock_locations')
    op.drop_index('uq_stock_locations_tenant_vehicle_technician', table_name='stock_locations')
    op.drop_index('uq_stock_locations_tenant_default', table_name='stock_locations')
    op.drop_index('uq_stock_locations_tenant_code_active', table_name='stock_locations')
    op.drop_constraint('fk_stock_locations_parent_same_tenant', 'stock_locations', type_='foreignkey')
    op.drop_table('stock_locations')

    op.execute("DROP FUNCTION IF EXISTS stock_movements_append_only()")
    op.execute("DROP FUNCTION IF EXISTS stock_movements_apply()")
    op.execute("DROP FUNCTION IF EXISTS stock_balances_guard()")
    op.execute("DROP FUNCTION IF EXISTS stock_locations_check_parent()")
