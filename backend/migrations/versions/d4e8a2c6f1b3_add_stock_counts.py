"""add stock counts: counts of many balances by many people, reviewed as a whole

New tables:
- stock_counts: one count (inventering): full, rolling or of the flagged
  balances, optionally blind, of a location with everything in it or of
  every location. counting -> review -> approved, or cancelled; a recount
  sends it from review back to counting.
- stock_count_lines: the balances to count (a lot of a part at a location
  for a part with batch or serial numbers). The expected quantity and the
  ledger sequence it was read at are recorded at the first entry of each
  round. One line per balance in a count (NULLS NOT DISTINCT on the lot).
- stock_count_entries: what one person counted of a line at one time,
  signed; the entries of the line's current round add up to the counted
  quantity. Append-only (trigger stock_count_entries_append_only).
- stock_count_unknowns: goods found that are not in the article register;
  linked to a part (their quantity then becomes an entry) or dismissed
  before the count is approved.

The trigger stock_counts_locked refuses any change of an approved or
cancelled count, of its lines and of its unknown goods, and any new
entry in it.

Changed tables:
- stock_movements: stock_count_id and the new kind stock_count, the
  difference of a line posted when its count is approved.

No existing data changes.

Preflight: aborts without changes if stock_counts already exists.

Downgrade refuses, without changes, while a count is counting or in
review. Otherwise every ledger row of an approved count becomes an
approved reconciliation of that balance (expected and counted as the
count recorded them) and the row a count_adjustment of it, so every
balance and the history of every change stays. **The counts themselves,
their entries and their unknown goods are lost.**

Revision ID: d4e8a2c6f1b3
Revises: b6f1d3a8c2e9
Create Date: 2026-12-06 14:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'd4e8a2c6f1b3'
down_revision: Union[str, Sequence[str], None] = 'b6f1d3a8c2e9'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# Written out here, not imported, so the migration never changes with the code.
STOCK_COUNT_KINDS = ('full', 'rolling', 'flagged')
STOCK_COUNT_STATUSES = ('counting', 'review', 'approved', 'cancelled')
COUNT_REASONS = ('damaged', 'expired', 'shrinkage', 'misplaced', 'registration_error', 'found', 'other')

OLD_MOVEMENT_KINDS = (
    'opening_balance', 'receipt', 'withdrawal', 'return',
    'transfer_out', 'transfer_in', 'count_adjustment', 'tracking_change',
)
MOVEMENT_KINDS = OLD_MOVEMENT_KINDS + ('stock_count',)

OLD_QUANTITY_SIGN = (
    "(kind IN ('opening_balance', 'receipt', 'return', 'transfer_in') AND quantity > 0)"
    " OR (kind IN ('withdrawal', 'transfer_out') AND quantity < 0)"
    " OR (kind IN ('count_adjustment', 'tracking_change') AND quantity <> 0)"
)
QUANTITY_SIGN = (
    "(kind IN ('opening_balance', 'receipt', 'return', 'transfer_in') AND quantity > 0)"
    " OR (kind IN ('withdrawal', 'transfer_out') AND quantity < 0)"
    " OR (kind IN ('count_adjustment', 'tracking_change', 'stock_count') AND quantity <> 0)"
)
OLD_DOCUMENT_CHECK = (
    "(kind IN ('receipt')) = (receipt_id IS NOT NULL)"
    " AND (kind IN ('count_adjustment')) = (reconciliation_id IS NOT NULL)"
    " AND (kind IN ('return')) = (return_id IS NOT NULL)"
    " AND (kind IN ('tracking_change')) = (tracking_change_id IS NOT NULL)"
    " AND (kind IN ('transfer_out', 'transfer_in')) = (transfer_id IS NOT NULL)"
    " AND (kind IN ('withdrawal')) = (withdrawal_id IS NOT NULL)"
)
DOCUMENT_CHECK = (
    "(kind IN ('receipt')) = (receipt_id IS NOT NULL)"
    " AND (kind IN ('count_adjustment')) = (reconciliation_id IS NOT NULL)"
    " AND (kind IN ('return')) = (return_id IS NOT NULL)"
    " AND (kind IN ('stock_count')) = (stock_count_id IS NOT NULL)"
    " AND (kind IN ('tracking_change')) = (tracking_change_id IS NOT NULL)"
    " AND (kind IN ('transfer_out', 'transfer_in')) = (transfer_id IS NOT NULL)"
    " AND (kind IN ('withdrawal')) = (withdrawal_id IS NOT NULL)"
)

ENTRIES_APPEND_ONLY_FUNCTION = """
CREATE OR REPLACE FUNCTION stock_count_entries_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'stock_count_entries can only be added to: % is not allowed', TG_OP
        USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_stock_count_entries_append_only';
END;
$$
"""

# A closed count (approved or cancelled) is a record: nothing in it
# changes any more. The count row itself may still be closed, once.
LOCKED_FUNCTION = """
CREATE OR REPLACE FUNCTION stock_counts_locked() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    count_status text;
BEGIN
    IF TG_TABLE_NAME = 'stock_counts' THEN
        IF OLD.status IN ('approved', 'cancelled') THEN
            RAISE EXCEPTION 'stock count % is closed', OLD.id
                USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_stock_counts_closed';
        END IF;
        IF TG_OP = 'DELETE' THEN
            RETURN OLD;
        END IF;
        RETURN NEW;
    END IF;

    SELECT status INTO count_status
      FROM stock_counts
     WHERE id = (CASE WHEN TG_OP = 'DELETE' THEN OLD.count_id ELSE NEW.count_id END);
    IF count_status IN ('approved', 'cancelled') THEN
        RAISE EXCEPTION 'stock count % is closed', CASE WHEN TG_OP = 'DELETE' THEN OLD.count_id ELSE NEW.count_id END
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_stock_counts_closed';
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.count_id <> OLD.count_id THEN
        RAISE EXCEPTION 'a line or unknown item stays in its count'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_stock_counts_closed';
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$
"""


def _in(column: str, values: tuple[str, ...]) -> str:
    return '{} IN ({})'.format(column, ', '.join(f"'{value}'" for value in values))


def _replace_check(name: str, condition: str) -> None:
    op.drop_constraint(name, 'stock_movements', type_='check')
    op.create_check_constraint(name, 'stock_movements', condition)


def upgrade() -> None:
    bind = op.get_bind()

    if 'stock_counts' in sa.inspect(bind).get_table_names():
        raise RuntimeError("Preflight failed: table stock_counts already exists. Nothing was changed.")

    op.create_table(
        'stock_counts',
        sa.Column('id', sa.UUID(), nullable=False),
        sa.Column('tenant_id', sa.UUID(), nullable=False),
        sa.Column('name', sa.String(length=100), nullable=False),
        sa.Column('kind', sa.String(length=10), nullable=False),
        sa.Column('blind', sa.Boolean(), nullable=False),
        sa.Column('location_id', sa.UUID(), nullable=True),
        sa.Column('status', sa.String(length=10), nullable=False),
        sa.Column('notes', sa.Text(), nullable=True),
        sa.Column('created_by', sa.UUID(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('submitted_by', sa.UUID(), nullable=True),
        sa.Column('submitted_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('approved_by', sa.UUID(), nullable=True),
        sa.Column('approved_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('cancelled_by', sa.UUID(), nullable=True),
        sa.Column('cancelled_at', sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(_in('kind', STOCK_COUNT_KINDS), name='ck_stock_counts_kind'),
        sa.CheckConstraint(_in('status', STOCK_COUNT_STATUSES), name='ck_stock_counts_status'),
        sa.CheckConstraint(
            "(status = 'approved') = (approved_by IS NOT NULL)"
            " AND (status = 'approved') = (approved_at IS NOT NULL)",
            name='ck_stock_counts_approved',
        ),
        sa.CheckConstraint(
            "(status = 'cancelled') = (cancelled_by IS NOT NULL)"
            " AND (status = 'cancelled') = (cancelled_at IS NOT NULL)",
            name='ck_stock_counts_cancelled',
        ),
        sa.CheckConstraint(
            "(submitted_by IS NULL) = (submitted_at IS NULL)"
            " AND (status <> 'approved' OR submitted_at IS NOT NULL)",
            name='ck_stock_counts_submitted',
        ),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_stock_counts_tenant_id_tenants'),
        sa.ForeignKeyConstraint(
            ['location_id', 'tenant_id'], ['stock_locations.id', 'stock_locations.tenant_id'],
            name='fk_stock_counts_location_same_tenant',
        ),
        sa.ForeignKeyConstraint(['created_by'], ['users.id'], name='fk_stock_counts_created_by_users'),
        sa.ForeignKeyConstraint(['submitted_by'], ['users.id'], name='fk_stock_counts_submitted_by_users'),
        sa.ForeignKeyConstraint(['approved_by'], ['users.id'], name='fk_stock_counts_approved_by_users'),
        sa.ForeignKeyConstraint(['cancelled_by'], ['users.id'], name='fk_stock_counts_cancelled_by_users'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('id', 'tenant_id', name='uq_stock_counts_id_tenant'),
    )
    op.create_index('ix_stock_counts_tenant_created_at', 'stock_counts', ['tenant_id', 'created_at'])

    op.create_table(
        'stock_count_lines',
        sa.Column('id', sa.UUID(), nullable=False),
        sa.Column('tenant_id', sa.UUID(), nullable=False),
        sa.Column('count_id', sa.UUID(), nullable=False),
        sa.Column('part_id', sa.UUID(), nullable=False),
        sa.Column('location_id', sa.UUID(), nullable=False),
        sa.Column('lot_id', sa.UUID(), nullable=True),
        sa.Column('expected_quantity', sa.Numeric(12, 3), nullable=True),
        sa.Column('expected_sequence', sa.BigInteger(), nullable=True),
        sa.Column('round', sa.Integer(), nullable=False),
        sa.Column('found', sa.Boolean(), nullable=False),
        sa.Column('recount', sa.Boolean(), nullable=False),
        sa.Column('reason', sa.String(length=20), nullable=True),
        sa.Column('note', sa.Text(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint('round >= 1', name='ck_stock_count_lines_round'),
        sa.CheckConstraint(
            '(expected_quantity IS NULL) = (expected_sequence IS NULL)',
            name='ck_stock_count_lines_snapshot',
        ),
        sa.CheckConstraint(
            f"reason IS NULL OR {_in('reason', COUNT_REASONS)}", name='ck_stock_count_lines_reason',
        ),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_stock_count_lines_tenant_id_tenants'),
        sa.ForeignKeyConstraint(
            ['count_id', 'tenant_id'], ['stock_counts.id', 'stock_counts.tenant_id'],
            name='fk_stock_count_lines_count_same_tenant',
        ),
        sa.ForeignKeyConstraint(
            ['part_id', 'tenant_id'], ['parts.id', 'parts.tenant_id'], name='fk_stock_count_lines_part_same_tenant',
        ),
        sa.ForeignKeyConstraint(
            ['location_id', 'tenant_id'], ['stock_locations.id', 'stock_locations.tenant_id'],
            name='fk_stock_count_lines_location_same_tenant',
        ),
        sa.ForeignKeyConstraint(
            ['lot_id', 'tenant_id', 'part_id'], ['stock_lots.id', 'stock_lots.tenant_id', 'stock_lots.part_id'],
            name='fk_stock_count_lines_lot_same_part',
        ),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint(
            'count_id', 'part_id', 'location_id', 'lot_id',
            name='uq_stock_count_lines_balance', postgresql_nulls_not_distinct=True,
        ),
        sa.UniqueConstraint('id', 'tenant_id', 'count_id', name='uq_stock_count_lines_id_tenant_count'),
    )
    op.create_index(
        'ix_stock_count_lines_tenant_part_location', 'stock_count_lines', ['tenant_id', 'part_id', 'location_id'],
    )

    op.create_table(
        'stock_count_entries',
        sa.Column('id', sa.UUID(), nullable=False),
        sa.Column('tenant_id', sa.UUID(), nullable=False),
        sa.Column('count_id', sa.UUID(), nullable=False),
        sa.Column('line_id', sa.UUID(), nullable=False),
        sa.Column('round', sa.Integer(), nullable=False),
        sa.Column('quantity', sa.Numeric(12, 3), nullable=False),
        sa.Column('comment', sa.Text(), nullable=True),
        sa.Column('user_id', sa.UUID(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint('round >= 1', name='ck_stock_count_entries_round'),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_stock_count_entries_tenant_id_tenants'),
        sa.ForeignKeyConstraint(
            ['line_id', 'tenant_id', 'count_id'],
            ['stock_count_lines.id', 'stock_count_lines.tenant_id', 'stock_count_lines.count_id'],
            name='fk_stock_count_entries_line_same_count',
        ),
        sa.ForeignKeyConstraint(['user_id'], ['users.id'], name='fk_stock_count_entries_user_id_users'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_stock_count_entries_line', 'stock_count_entries', ['line_id', 'round'])
    op.create_index('ix_stock_count_entries_count_user', 'stock_count_entries', ['count_id', 'user_id'])

    op.create_table(
        'stock_count_unknowns',
        sa.Column('id', sa.UUID(), nullable=False),
        sa.Column('tenant_id', sa.UUID(), nullable=False),
        sa.Column('count_id', sa.UUID(), nullable=False),
        sa.Column('location_id', sa.UUID(), nullable=False),
        sa.Column('description', sa.String(length=255), nullable=False),
        sa.Column('code', sa.String(length=100), nullable=True),
        sa.Column('quantity', sa.Numeric(12, 3), nullable=False),
        sa.Column('user_id', sa.UUID(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('resolution', sa.String(length=10), nullable=True),
        sa.Column('line_id', sa.UUID(), nullable=True),
        sa.Column('resolved_by', sa.UUID(), nullable=True),
        sa.Column('resolved_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('resolution_comment', sa.Text(), nullable=True),
        sa.CheckConstraint('quantity > 0', name='ck_stock_count_unknowns_quantity'),
        sa.CheckConstraint(
            "resolution IS NULL OR resolution IN ('linked', 'dismissed')",
            name='ck_stock_count_unknowns_resolution',
        ),
        sa.CheckConstraint(
            "(resolution IS NULL) = (resolved_by IS NULL)"
            " AND (resolution IS NULL) = (resolved_at IS NULL)"
            " AND COALESCE(resolution = 'linked', false) = (line_id IS NOT NULL)",
            name='ck_stock_count_unknowns_resolved',
        ),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_stock_count_unknowns_tenant_id_tenants'),
        sa.ForeignKeyConstraint(
            ['count_id', 'tenant_id'], ['stock_counts.id', 'stock_counts.tenant_id'],
            name='fk_stock_count_unknowns_count_same_tenant',
        ),
        sa.ForeignKeyConstraint(
            ['location_id', 'tenant_id'], ['stock_locations.id', 'stock_locations.tenant_id'],
            name='fk_stock_count_unknowns_location_same_tenant',
        ),
        sa.ForeignKeyConstraint(
            ['line_id', 'tenant_id', 'count_id'],
            ['stock_count_lines.id', 'stock_count_lines.tenant_id', 'stock_count_lines.count_id'],
            name='fk_stock_count_unknowns_line_same_count',
        ),
        sa.ForeignKeyConstraint(['user_id'], ['users.id'], name='fk_stock_count_unknowns_user_id_users'),
        sa.ForeignKeyConstraint(['resolved_by'], ['users.id'], name='fk_stock_count_unknowns_resolved_by_users'),
        sa.PrimaryKeyConstraint('id'),
    )

    op.add_column('stock_movements', sa.Column('stock_count_id', sa.UUID(), nullable=True))
    op.create_foreign_key(
        'fk_stock_movements_stock_count_same_tenant', 'stock_movements', 'stock_counts',
        ['stock_count_id', 'tenant_id'], ['id', 'tenant_id'],
    )
    _replace_check('ck_stock_movements_kind', _in('kind', MOVEMENT_KINDS))
    _replace_check('ck_stock_movements_quantity_sign', QUANTITY_SIGN)
    _replace_check('ck_stock_movements_document', DOCUMENT_CHECK)

    op.execute(ENTRIES_APPEND_ONLY_FUNCTION)
    op.execute(
        "CREATE TRIGGER stock_count_entries_append_only BEFORE UPDATE OR DELETE ON stock_count_entries "
        "FOR EACH ROW EXECUTE FUNCTION stock_count_entries_append_only()"
    )
    op.execute(LOCKED_FUNCTION)
    op.execute(
        "CREATE TRIGGER stock_counts_locked BEFORE UPDATE OR DELETE ON stock_counts "
        "FOR EACH ROW EXECUTE FUNCTION stock_counts_locked()"
    )
    for table in ('stock_count_lines', 'stock_count_entries', 'stock_count_unknowns'):
        op.execute(
            f"CREATE TRIGGER stock_counts_locked BEFORE INSERT OR UPDATE OR DELETE ON {table} "
            "FOR EACH ROW EXECUTE FUNCTION stock_counts_locked()"
        )


def downgrade() -> None:
    bind = op.get_bind()

    open_counts = bind.execute(sa.text(
        "SELECT count(*) FROM stock_counts WHERE status IN ('counting', 'review')"
    )).scalar()
    if open_counts:
        raise RuntimeError(
            f"Downgrade refused: {open_counts} stock counts are counting or in review. "
            "Approve or cancel them first. Nothing was changed."
        )

    # Every ledger row of an approved count becomes the count_adjustment of
    # an approved reconciliation of that balance. A count has one line per
    # balance, so the line's id serves as the reconciliation's.
    op.execute("""
        INSERT INTO reconciliations
            (id, tenant_id, part_id, location_id, lot_id, expected_quantity, actual_quantity,
             status, notes, created_by, reviewed_by, reviewed_at, created_at)
        SELECT l.id, l.tenant_id, l.part_id, l.location_id, l.lot_id, l.expected_quantity,
               l.expected_quantity + m.quantity, 'approved',
               concat_ws(' ', 'Inventering: ' || c.name, l.note),
               c.submitted_by, c.approved_by, c.approved_at, c.created_at
          FROM stock_movements m
          JOIN stock_count_lines l
            ON l.count_id = m.stock_count_id AND l.part_id = m.part_id
           AND l.location_id = m.location_id AND l.lot_id IS NOT DISTINCT FROM m.lot_id
          JOIN stock_counts c ON c.id = l.count_id
         WHERE m.kind = 'stock_count'
    """)
    # The ledger is otherwise append-only; its guard is lifted for this
    # statement only. Neither quantity nor balance_after changes.
    op.execute("ALTER TABLE stock_movements DISABLE TRIGGER stock_movements_append_only")
    op.execute("""
        UPDATE stock_movements m
           SET kind = 'count_adjustment', reconciliation_id = l.id, stock_count_id = NULL
          FROM stock_count_lines l
         WHERE m.kind = 'stock_count'
           AND l.count_id = m.stock_count_id AND l.part_id = m.part_id
           AND l.location_id = m.location_id AND l.lot_id IS NOT DISTINCT FROM m.lot_id
    """)
    op.execute("ALTER TABLE stock_movements ENABLE TRIGGER stock_movements_append_only")

    _replace_check('ck_stock_movements_document', OLD_DOCUMENT_CHECK)
    _replace_check('ck_stock_movements_quantity_sign', OLD_QUANTITY_SIGN)
    _replace_check('ck_stock_movements_kind', _in('kind', OLD_MOVEMENT_KINDS))
    op.drop_constraint('fk_stock_movements_stock_count_same_tenant', 'stock_movements', type_='foreignkey')
    op.drop_column('stock_movements', 'stock_count_id')

    op.drop_table('stock_count_unknowns')
    op.drop_index('ix_stock_count_entries_count_user', table_name='stock_count_entries')
    op.drop_index('ix_stock_count_entries_line', table_name='stock_count_entries')
    op.drop_table('stock_count_entries')
    op.drop_index('ix_stock_count_lines_tenant_part_location', table_name='stock_count_lines')
    op.drop_table('stock_count_lines')
    op.drop_index('ix_stock_counts_tenant_created_at', table_name='stock_counts')
    op.drop_table('stock_counts')
    op.execute("DROP FUNCTION IF EXISTS stock_counts_locked()")
    op.execute("DROP FUNCTION IF EXISTS stock_count_entries_append_only()")
