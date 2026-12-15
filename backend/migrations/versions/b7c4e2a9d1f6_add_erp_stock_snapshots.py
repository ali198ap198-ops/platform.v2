"""add ERP stock snapshots: integration runs may read stock balances

An import of the ERP's stock balances (entity 'stock') is kept as an
integration run; its changes hold one {"action": "balance", "key": article
number, "quantity": "..."} per row. The assistant and the warehouse compare
Fältkoll's balances with the latest one. Nothing else reads or changes it.

Changed: ck_integration_runs_entity also allows 'stock'. No new table or
column.

Preflight: none needed; the constraint is replaced in one transaction.

Downgrade: **permanently deletes every stock balance import** (they would
break the old constraint), then restores the old constraint.

Revision ID: b7c4e2a9d1f6
Revises: 558f30400d5f
Create Date: 2026-12-15 02:30:00.000000

"""
from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'b7c4e2a9d1f6'
down_revision: Union[str, Sequence[str], None] = '558f30400d5f'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

OLD = "entity IN ('customers', 'parts', 'invoices')"
NEW = "entity IN ('customers', 'parts', 'invoices', 'stock')"


def upgrade() -> None:
    op.drop_constraint('ck_integration_runs_entity', 'integration_runs', type_='check')
    op.create_check_constraint('ck_integration_runs_entity', 'integration_runs', NEW)


def downgrade() -> None:
    op.execute("DELETE FROM integration_runs WHERE entity = 'stock'")
    op.drop_constraint('ck_integration_runs_entity', 'integration_runs', type_='check')
    op.create_check_constraint('ck_integration_runs_entity', 'integration_runs', OLD)
