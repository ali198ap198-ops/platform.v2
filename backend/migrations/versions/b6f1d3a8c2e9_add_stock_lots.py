"""add stock lots: batches, serial numbers and best-before dates

New tables:
- stock_lots: a batch or a serial number of a part, with an optional
  best-before date. Unique per part on upper(btrim(number)); the number
  follows the article number character rule.
- stock_lot_balances: stock of a lot at a location. Written only through
  the ledger (trigger stock_lot_balances_guard), like stock_balances.
- part_tracking_changes: the document of a change of a part's tracking,
  whose ledger rows (kind tracking_change) move the stock into or out of
  lots without changing any location's balance.

Changed tables:
- parts: tracking ('none', 'batch' or 'serial', default 'none') and
  tracks_best_before (default false). A serial-tracked part has whole
  units; best-before dates need a tracked part.
- stock_movements: lot_id, which must belong to the movement's part
  (composite foreign key), and tracking_change_id; the new kind
  tracking_change. The trigger stock_movements_apply now also requires a
  lot on every movement of a tracked part (and none on an untracked one,
  except tracking_change rows), keeps stock_lot_balances, flags the
  location's balance for a count when a lot goes below zero, and refuses
  a serial number twice at one location.
- reconciliations: lot_id, the counted lot of a tracked part.

No existing data changes: every part starts with tracking 'none'.

Preflight: aborts without changes if stock_lots already exists.

Downgrade refuses, without changes, while counts of a lot are pending
(they could not be told apart from counts of the whole location).
Otherwise the balances per location are kept, and the ledger rows of
tracking changes are removed (they add up to zero at every location).
**The lots, the lot balances, the tracking changes, the parts' tracking
and the lots of documents and counts are lost.**

Revision ID: b6f1d3a8c2e9
Revises: a3c9e5f17b42
Create Date: 2026-12-06 09:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'b6f1d3a8c2e9'
down_revision: Union[str, Sequence[str], None] = 'a3c9e5f17b42'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# Written out here, not imported, so the migration never changes with the code.
TRACKING_KINDS = ('none', 'batch', 'serial')
OLD_MOVEMENT_KINDS = (
    'opening_balance', 'receipt', 'withdrawal', 'return',
    'transfer_out', 'transfer_in', 'count_adjustment',
)
MOVEMENT_KINDS = OLD_MOVEMENT_KINDS + ('tracking_change',)

OLD_QUANTITY_SIGN = (
    "(kind IN ('opening_balance', 'receipt', 'return', 'transfer_in') AND quantity > 0)"
    " OR (kind IN ('withdrawal', 'transfer_out') AND quantity < 0)"
    " OR (kind = 'count_adjustment' AND quantity <> 0)"
)
QUANTITY_SIGN = (
    "(kind IN ('opening_balance', 'receipt', 'return', 'transfer_in') AND quantity > 0)"
    " OR (kind IN ('withdrawal', 'transfer_out') AND quantity < 0)"
    " OR (kind IN ('count_adjustment', 'tracking_change') AND quantity <> 0)"
)
OLD_DOCUMENT_CHECK = (
    "(kind IN ('receipt')) = (receipt_id IS NOT NULL)"
    " AND (kind IN ('count_adjustment')) = (reconciliation_id IS NOT NULL)"
    " AND (kind IN ('return')) = (return_id IS NOT NULL)"
    " AND (kind IN ('transfer_out', 'transfer_in')) = (transfer_id IS NOT NULL)"
    " AND (kind IN ('withdrawal')) = (withdrawal_id IS NOT NULL)"
)
DOCUMENT_CHECK = (
    "(kind IN ('receipt')) = (receipt_id IS NOT NULL)"
    " AND (kind IN ('count_adjustment')) = (reconciliation_id IS NOT NULL)"
    " AND (kind IN ('return')) = (return_id IS NOT NULL)"
    " AND (kind IN ('tracking_change')) = (tracking_change_id IS NOT NULL)"
    " AND (kind IN ('transfer_out', 'transfer_in')) = (transfer_id IS NOT NULL)"
    " AND (kind IN ('withdrawal')) = (withdrawal_id IS NOT NULL)"
)

# The same class as app/workshop/part_number_rules.py FORBIDDEN_POSTGRES_CLASS
# at the time of this migration (checked by a test).
FORBIDDEN_POSTGRES_CLASS = (
    r"[\u0001-\u001F\u007F-\u00A0\u00AD\u0600-\u0605\u061C\u06DD"
    r"\u070F\u0890-\u0891\u08E2\u1680\u180E\u2000-\u200F\u2028-"
    r"\u202F\u205F-\u2064\u2066-\u206F\u3000\uFEFF\uFFF9-\uFFFB"
    r"\U000110BD\U000110CD\U00013430-\U0001343F\U0001BCA0-\U0001BCA3"
    r"\U0001D173-\U0001D17A\U000E0001\U000E0020-\U000E007F]"
)

LOT_BALANCE_GUARD_FUNCTION = """
CREATE OR REPLACE FUNCTION stock_lot_balances_guard() RETURNS trigger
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
        RAISE EXCEPTION 'lot balances change only through stock_movements'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_stock_lot_balances_through_ledger';
    END IF;
    IF TG_OP = 'UPDATE' AND (
        NEW.quantity <> OLD.quantity
        OR NEW.tenant_id <> OLD.tenant_id
        OR NEW.part_id <> OLD.part_id
        OR NEW.location_id <> OLD.location_id
        OR NEW.lot_id <> OLD.lot_id
    ) THEN
        RAISE EXCEPTION 'lot balances change only through stock_movements'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_stock_lot_balances_through_ledger';
    END IF;
    IF TG_OP = 'DELETE' THEN
        IF OLD.quantity <> 0 THEN
            RAISE EXCEPTION 'lot balances change only through stock_movements'
                USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_stock_lot_balances_through_ledger';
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
    part_tracking text;
    new_balance numeric(12, 3);
    new_lot_balance numeric(12, 3);
    lot_negative boolean := false;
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

    -- The services hold the part's row lock, so its tracking cannot change
    -- while the movement is written.
    SELECT tracking INTO part_tracking
      FROM parts
     WHERE id = NEW.part_id AND tenant_id = NEW.tenant_id;
    IF NEW.kind <> 'tracking_change' THEN
        IF part_tracking IN ('batch', 'serial') AND NEW.lot_id IS NULL THEN
            RAISE EXCEPTION 'part % is tracked per %: the movement must name a lot', NEW.part_id, part_tracking
                USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_stock_movements_lot_required';
        END IF;
        IF part_tracking = 'none' AND NEW.lot_id IS NOT NULL THEN
            RAISE EXCEPTION 'part % is not tracked per lot', NEW.part_id
                USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_stock_movements_lot_untracked';
        END IF;
    END IF;

    IF NEW.lot_id IS NOT NULL THEN
        INSERT INTO stock_lot_balances AS lb
            (tenant_id, part_id, location_id, lot_id, quantity, updated_at)
        VALUES
            (NEW.tenant_id, NEW.part_id, NEW.location_id, NEW.lot_id, NEW.quantity, NEW.created_at)
        ON CONFLICT (tenant_id, part_id, location_id, lot_id) DO UPDATE
            SET quantity = lb.quantity + EXCLUDED.quantity,
                updated_at = EXCLUDED.updated_at
        RETURNING lb.quantity INTO new_lot_balance;

        IF part_tracking = 'serial' AND new_lot_balance > 1 THEN
            RAISE EXCEPTION 'serial number % would be at location % more than once', NEW.lot_id, NEW.location_id
                USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_stock_lot_balances_serial_single';
        END IF;
        lot_negative := new_lot_balance < 0;
    END IF;

    INSERT INTO stock_balances AS b
        (tenant_id, part_id, location_id, quantity, needs_count, updated_at)
    VALUES
        (NEW.tenant_id, NEW.part_id, NEW.location_id, NEW.quantity,
         NEW.quantity < 0 OR lot_negative, NEW.created_at)
    ON CONFLICT (tenant_id, part_id, location_id) DO UPDATE
        SET quantity = b.quantity + EXCLUDED.quantity,
            needs_count = b.needs_count OR (b.quantity + EXCLUDED.quantity < 0) OR lot_negative,
            updated_at = EXCLUDED.updated_at
    RETURNING b.quantity INTO new_balance;

    NEW.balance_after := new_balance;
    RETURN NEW;
END;
$$
"""

# The function as migration a3c9e5f17b42 created it, for the downgrade.
OLD_APPLY_MOVEMENT_FUNCTION = """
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


def _kind_check(kinds: tuple[str, ...]) -> str:
    return 'kind IN ({})'.format(', '.join(f"'{kind}'" for kind in kinds))


def _replace_check(name: str, condition: str) -> None:
    op.drop_constraint(name, 'stock_movements', type_='check')
    op.create_check_constraint(name, 'stock_movements', condition)


def upgrade() -> None:
    bind = op.get_bind()

    if 'stock_lots' in sa.inspect(bind).get_table_names():
        raise RuntimeError("Preflight failed: table stock_lots already exists. Nothing was changed.")

    op.add_column('parts', sa.Column('tracking', sa.String(length=10), server_default='none', nullable=False))
    op.add_column('parts', sa.Column('tracks_best_before', sa.Boolean(), server_default='false', nullable=False))
    op.create_check_constraint(
        'ck_parts_tracking', 'parts',
        'tracking IN ({})'.format(', '.join(f"'{kind}'" for kind in TRACKING_KINDS)),
    )
    op.create_check_constraint('ck_parts_serial_whole_units', 'parts', "tracking <> 'serial' OR whole_units")
    op.create_check_constraint(
        'ck_parts_best_before_tracked', 'parts', "NOT tracks_best_before OR tracking <> 'none'",
    )

    op.create_table(
        'stock_lots',
        sa.Column('id', sa.UUID(), nullable=False),
        sa.Column('tenant_id', sa.UUID(), nullable=False),
        sa.Column('part_id', sa.UUID(), nullable=False),
        sa.Column('number', sa.String(length=100), nullable=False),
        sa.Column(
            'normalized_number', sa.String(length=100),
            sa.Computed('upper(btrim(number))', persisted=True), nullable=False,
        ),
        sa.Column('best_before', sa.Date(), nullable=True),
        sa.Column('created_by', sa.UUID(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("btrim(number) <> '' AND number = btrim(number)", name='ck_stock_lots_number_trimmed'),
        sa.CheckConstraint(f"number !~ '{FORBIDDEN_POSTGRES_CLASS}'", name='ck_stock_lots_allowed_characters'),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_stock_lots_tenant_id_tenants'),
        sa.ForeignKeyConstraint(
            ['part_id', 'tenant_id'], ['parts.id', 'parts.tenant_id'], name='fk_stock_lots_part_same_tenant',
        ),
        sa.ForeignKeyConstraint(['created_by'], ['users.id'], name='fk_stock_lots_created_by_users'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('tenant_id', 'part_id', 'normalized_number', name='uq_stock_lots_part_number'),
        sa.UniqueConstraint('id', 'tenant_id', 'part_id', name='uq_stock_lots_id_tenant_part'),
    )
    op.create_index('ix_stock_lots_tenant_number', 'stock_lots', ['tenant_id', 'normalized_number'])

    op.create_table(
        'stock_lot_balances',
        sa.Column('tenant_id', sa.UUID(), nullable=False),
        sa.Column('part_id', sa.UUID(), nullable=False),
        sa.Column('location_id', sa.UUID(), nullable=False),
        sa.Column('lot_id', sa.UUID(), nullable=False),
        sa.Column('quantity', sa.Numeric(12, 3), server_default='0', nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_stock_lot_balances_tenant_id_tenants'),
        sa.ForeignKeyConstraint(
            ['lot_id', 'tenant_id', 'part_id'], ['stock_lots.id', 'stock_lots.tenant_id', 'stock_lots.part_id'],
            name='fk_stock_lot_balances_lot_same_part',
        ),
        sa.ForeignKeyConstraint(
            ['location_id', 'tenant_id'], ['stock_locations.id', 'stock_locations.tenant_id'],
            name='fk_stock_lot_balances_location_same_tenant',
        ),
        sa.PrimaryKeyConstraint('tenant_id', 'part_id', 'location_id', 'lot_id'),
    )
    op.create_index('ix_stock_lot_balances_lot_id', 'stock_lot_balances', ['lot_id'])
    op.create_index('ix_stock_lot_balances_location_id', 'stock_lot_balances', ['location_id'])

    op.create_table(
        'part_tracking_changes',
        sa.Column('id', sa.UUID(), nullable=False),
        sa.Column('tenant_id', sa.UUID(), nullable=False),
        sa.Column('part_id', sa.UUID(), nullable=False),
        sa.Column('from_tracking', sa.String(length=10), nullable=False),
        sa.Column('to_tracking', sa.String(length=10), nullable=False),
        sa.Column('user_id', sa.UUID(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "from_tracking IN ({0}) AND to_tracking IN ({0}) AND from_tracking <> to_tracking".format(
                ', '.join(f"'{kind}'" for kind in TRACKING_KINDS)
            ),
            name='ck_part_tracking_changes_tracking',
        ),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_part_tracking_changes_tenant_id_tenants'),
        sa.ForeignKeyConstraint(
            ['part_id', 'tenant_id'], ['parts.id', 'parts.tenant_id'],
            name='fk_part_tracking_changes_part_same_tenant',
        ),
        sa.ForeignKeyConstraint(['user_id'], ['users.id'], name='fk_part_tracking_changes_user_id_users'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('id', 'tenant_id', name='uq_part_tracking_changes_id_tenant'),
    )

    op.add_column('stock_movements', sa.Column('tracking_change_id', sa.UUID(), nullable=True))
    op.add_column('stock_movements', sa.Column('lot_id', sa.UUID(), nullable=True))
    op.create_foreign_key(
        'fk_stock_movements_tracking_change_same_tenant', 'stock_movements', 'part_tracking_changes',
        ['tracking_change_id', 'tenant_id'], ['id', 'tenant_id'],
    )
    op.create_foreign_key(
        'fk_stock_movements_lot_same_part', 'stock_movements', 'stock_lots',
        ['lot_id', 'tenant_id', 'part_id'], ['id', 'tenant_id', 'part_id'],
    )
    op.create_index(
        'ix_stock_movements_lot_sequence', 'stock_movements', ['tenant_id', 'lot_id', 'sequence'],
        postgresql_where=sa.text('lot_id IS NOT NULL'),
    )
    _replace_check('ck_stock_movements_kind', _kind_check(MOVEMENT_KINDS))
    _replace_check('ck_stock_movements_quantity_sign', QUANTITY_SIGN)
    _replace_check('ck_stock_movements_document', DOCUMENT_CHECK)

    op.add_column('reconciliations', sa.Column('lot_id', sa.UUID(), nullable=True))
    op.create_foreign_key(
        'fk_reconciliations_lot_same_part', 'reconciliations', 'stock_lots',
        ['lot_id', 'tenant_id', 'part_id'], ['id', 'tenant_id', 'part_id'],
    )

    op.execute(LOT_BALANCE_GUARD_FUNCTION)
    op.execute(
        "CREATE TRIGGER stock_lot_balances_guard BEFORE INSERT OR UPDATE OR DELETE ON stock_lot_balances "
        "FOR EACH ROW EXECUTE FUNCTION stock_lot_balances_guard()"
    )
    op.execute(APPLY_MOVEMENT_FUNCTION)


def downgrade() -> None:
    bind = op.get_bind()

    pending = bind.execute(sa.text(
        "SELECT count(*) FROM reconciliations WHERE lot_id IS NOT NULL AND status = 'pending'"
    )).scalar()
    if pending:
        raise RuntimeError(
            f"Downgrade refused: {pending} counts of a batch or serial number are pending. "
            "Approve or reject them first. Nothing was changed."
        )

    op.execute(OLD_APPLY_MOVEMENT_FUNCTION)

    # The rows of tracking changes add up to zero at every location, so
    # removing them leaves every balance as it is. The ledger is otherwise
    # append-only; its guard is lifted for this statement only.
    op.execute("ALTER TABLE stock_movements DISABLE TRIGGER stock_movements_append_only")
    op.execute("DELETE FROM stock_movements WHERE kind = 'tracking_change'")
    op.execute("ALTER TABLE stock_movements ENABLE TRIGGER stock_movements_append_only")

    op.drop_constraint('fk_reconciliations_lot_same_part', 'reconciliations', type_='foreignkey')
    op.drop_column('reconciliations', 'lot_id')

    _replace_check('ck_stock_movements_document', OLD_DOCUMENT_CHECK)
    _replace_check('ck_stock_movements_quantity_sign', OLD_QUANTITY_SIGN)
    _replace_check('ck_stock_movements_kind', _kind_check(OLD_MOVEMENT_KINDS))
    op.drop_index('ix_stock_movements_lot_sequence', table_name='stock_movements')
    op.drop_constraint('fk_stock_movements_lot_same_part', 'stock_movements', type_='foreignkey')
    op.drop_constraint('fk_stock_movements_tracking_change_same_tenant', 'stock_movements', type_='foreignkey')
    op.drop_column('stock_movements', 'lot_id')
    op.drop_column('stock_movements', 'tracking_change_id')

    op.drop_table('part_tracking_changes')

    op.execute("DROP TRIGGER IF EXISTS stock_lot_balances_guard ON stock_lot_balances")
    op.drop_index('ix_stock_lot_balances_location_id', table_name='stock_lot_balances')
    op.drop_index('ix_stock_lot_balances_lot_id', table_name='stock_lot_balances')
    op.drop_table('stock_lot_balances')
    op.execute("DROP FUNCTION IF EXISTS stock_lot_balances_guard()")

    op.drop_index('ix_stock_lots_tenant_number', table_name='stock_lots')
    op.drop_table('stock_lots')

    op.drop_constraint('ck_parts_best_before_tracked', 'parts', type_='check')
    op.drop_constraint('ck_parts_serial_whole_units', 'parts', type_='check')
    op.drop_constraint('ck_parts_tracking', 'parts', type_='check')
    op.drop_column('parts', 'tracks_best_before')
    op.drop_column('parts', 'tracking')
