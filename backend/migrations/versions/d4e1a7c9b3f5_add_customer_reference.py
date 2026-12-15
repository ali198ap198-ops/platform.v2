"""add customer reference: the customer's "Er referens" on a work order

Changed: work_orders gets customer_reference (varchar 100, nullable): who
or what at the customer the job is for (a name, a requisition or PO
number). Shown on the invoice basis and its PDF and exported to the ERP.
Existing orders get NULL.

Preflight: aborts without changes if the column already exists.

Downgrade: **permanently deletes every order's customer reference**.

Revision ID: d4e1a7c9b3f5
Revises: c3d8f1a7e5b2
Create Date: 2026-12-15 12:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision: str = 'd4e1a7c9b3f5'
down_revision: Union[str, Sequence[str], None] = 'c3d8f1a7e5b2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    columns = {column['name'] for column in sa.inspect(op.get_bind()).get_columns('work_orders')}
    if 'customer_reference' in columns:
        raise RuntimeError("Preflight failed: work_orders.customer_reference already exists. Nothing was changed.")
    op.add_column('work_orders', sa.Column('customer_reference', sa.String(length=100), nullable=True))


def downgrade() -> None:
    op.drop_column('work_orders', 'customer_reference')
