"""workshop integrity constraints and reconciliation review

Revision ID: c4a7e1d9b2f3
Revises: eb3682d869d8
Create Date: 2026-11-27 10:00:00.000000

Adds:
- reconciliations.reviewed_at
- CHECK constraints on reconciliation status and quantities
- UNIQUE (id, tenant_id) on parts and work_orders, used as targets for
  composite foreign keys so the database itself rejects withdrawals and
  reconciliations that reference another tenant's parts or work orders.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'c4a7e1d9b2f3'
down_revision: Union[str, Sequence[str], None] = 'eb3682d869d8'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column(
        'reconciliations',
        sa.Column('reviewed_at', sa.DateTime(timezone=True), nullable=True),
    )

    op.create_check_constraint(
        'ck_reconciliations_status',
        'reconciliations',
        "status IN ('pending', 'approved', 'rejected')",
    )
    op.create_check_constraint(
        'ck_reconciliations_expected_nonnegative',
        'reconciliations',
        'expected_quantity >= 0',
    )
    op.create_check_constraint(
        'ck_reconciliations_actual_nonnegative',
        'reconciliations',
        'actual_quantity >= 0',
    )

    op.create_unique_constraint(
        'uq_parts_id_tenant', 'parts', ['id', 'tenant_id'],
    )
    op.create_unique_constraint(
        'uq_work_orders_id_tenant', 'work_orders', ['id', 'tenant_id'],
    )

    op.create_foreign_key(
        'fk_part_withdrawals_part_same_tenant',
        'part_withdrawals', 'parts',
        ['part_id', 'tenant_id'], ['id', 'tenant_id'],
    )
    op.create_foreign_key(
        'fk_part_withdrawals_work_order_same_tenant',
        'part_withdrawals', 'work_orders',
        ['work_order_id', 'tenant_id'], ['id', 'tenant_id'],
    )
    op.create_foreign_key(
        'fk_reconciliations_part_same_tenant',
        'reconciliations', 'parts',
        ['part_id', 'tenant_id'], ['id', 'tenant_id'],
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_constraint(
        'fk_reconciliations_part_same_tenant',
        'reconciliations', type_='foreignkey',
    )
    op.drop_constraint(
        'fk_part_withdrawals_work_order_same_tenant',
        'part_withdrawals', type_='foreignkey',
    )
    op.drop_constraint(
        'fk_part_withdrawals_part_same_tenant',
        'part_withdrawals', type_='foreignkey',
    )

    op.drop_constraint('uq_work_orders_id_tenant', 'work_orders', type_='unique')
    op.drop_constraint('uq_parts_id_tenant', 'parts', type_='unique')

    op.drop_constraint(
        'ck_reconciliations_actual_nonnegative', 'reconciliations', type_='check',
    )
    op.drop_constraint(
        'ck_reconciliations_expected_nonnegative', 'reconciliations', type_='check',
    )
    op.drop_constraint('ck_reconciliations_status', 'reconciliations', type_='check')

    op.drop_column('reconciliations', 'reviewed_at')
