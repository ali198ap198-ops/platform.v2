"""drop redundant single-column workshop foreign keys

Revision ID: d81f3a6c5e20
Revises: c4a7e1d9b2f3
Create Date: 2026-11-27 12:00:00.000000

The composite (part_id, tenant_id) and (work_order_id, tenant_id) foreign
keys added in c4a7e1d9b2f3 already enforce both existence and same-tenant
ownership, so the original single-column foreign keys are redundant.

Tenant and user foreign keys are kept.
"""
from typing import Sequence, Union

from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'd81f3a6c5e20'
down_revision: Union[str, Sequence[str], None] = 'c4a7e1d9b2f3'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.drop_constraint(
        'part_withdrawals_part_id_fkey',
        'part_withdrawals', type_='foreignkey',
    )
    op.drop_constraint(
        'part_withdrawals_work_order_id_fkey',
        'part_withdrawals', type_='foreignkey',
    )
    op.drop_constraint(
        'reconciliations_part_id_fkey',
        'reconciliations', type_='foreignkey',
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.create_foreign_key(
        'reconciliations_part_id_fkey',
        'reconciliations', 'parts',
        ['part_id'], ['id'],
    )
    op.create_foreign_key(
        'part_withdrawals_work_order_id_fkey',
        'part_withdrawals', 'work_orders',
        ['work_order_id'], ['id'],
    )
    op.create_foreign_key(
        'part_withdrawals_part_id_fkey',
        'part_withdrawals', 'parts',
        ['part_id'], ['id'],
    )
