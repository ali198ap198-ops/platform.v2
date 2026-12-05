"""add stock_receipts

Revision ID: c8f3a6d2e7b1
Revises: b5e2d8c4f1a9
Create Date: 2026-11-30 21:00:00.000000

Adds the stock_receipts table for goods receipts. A receipt records part,
quantity, user, time and an optional free-text reference (e.g. delivery
note or purchase order number), and increases the part's stock in the
same transaction. There is no supplier or purchase order model.

idempotency_key (from the Idempotency-Key request header) is unique per
tenant, so a repeated request cannot register the same receipt twice.

Existing tables and data are not changed.

WARNING: downgrade drops stock_receipts and permanently loses the record
of every receipt. The stock they added stays in parts.stock_quantity, but
can then no longer be traced.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'c8f3a6d2e7b1'
down_revision: Union[str, Sequence[str], None] = 'b5e2d8c4f1a9'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _preflight(bind) -> None:
    """Abort without changes unless the schema is the expected one."""
    if sa.inspect(bind).has_table("stock_receipts"):
        raise RuntimeError(
            "Table stock_receipts already exists. The database does not "
            "match the expected schema; nothing was changed."
        )


def upgrade() -> None:
    """Upgrade schema."""
    _preflight(op.get_bind())

    op.create_table(
        'stock_receipts',
        sa.Column('id', sa.UUID(), nullable=False),
        sa.Column('tenant_id', sa.UUID(), nullable=False),
        sa.Column('part_id', sa.UUID(), nullable=False),
        sa.Column('user_id', sa.UUID(), nullable=False),
        sa.Column('quantity', sa.Integer(), nullable=False),
        sa.Column('reference', sa.String(length=100), nullable=True),
        sa.Column('idempotency_key', sa.UUID(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            'quantity > 0',
            name='ck_stock_receipts_quantity_positive',
        ),
        sa.CheckConstraint(
            "reference IS NULL OR (btrim(reference) <> '' "
            "AND reference = btrim(reference))",
            name='ck_stock_receipts_reference_trimmed',
        ),
        sa.ForeignKeyConstraint(
            ['part_id', 'tenant_id'],
            ['parts.id', 'parts.tenant_id'],
            name='fk_stock_receipts_part_same_tenant',
        ),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id']),
        sa.ForeignKeyConstraint(['user_id'], ['users.id']),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint(
            'tenant_id',
            'idempotency_key',
            name='uq_stock_receipts_tenant_idempotency_key',
        ),
    )
    op.create_index(
        op.f('ix_stock_receipts_tenant_id'),
        'stock_receipts',
        ['tenant_id'],
        unique=False,
    )


def downgrade() -> None:
    """Downgrade schema. Permanently loses all receipts (see docstring)."""
    op.drop_index(
        op.f('ix_stock_receipts_tenant_id'),
        table_name='stock_receipts',
    )
    op.drop_table('stock_receipts')
