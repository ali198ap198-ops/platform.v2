"""add van levels and planned parts: refilling service vans and pick lists

New tables:
- location_part_levels: how much of a part a location (typically a
  service van) should hold: below min_level it is refilled up to
  max_level. A target only; the stock stays in stock_balances.
- work_order_planned_parts: parts the office expects a job to need, so
  the warehouse can pick them before the planned day. Planning only;
  what is used is still withdrawn on the job.

Existing tables are not changed.

Preflight: aborts without changes if location_part_levels already exists.

Downgrade: **permanently deletes every van level and every planned part**.
Stock, withdrawals and transfers are not touched.

Revision ID: a43507b2f531
Revises: dda550f4fb15
Create Date: 2026-12-11 01:04:23.935563

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'a43507b2f531'
down_revision: Union[str, Sequence[str], None] = 'dda550f4fb15'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    if sa.inspect(op.get_bind()).has_table('location_part_levels'):
        raise RuntimeError("Preflight failed: location_part_levels already exists. Nothing was changed.")

    op.create_table('location_part_levels',
    sa.Column('tenant_id', sa.UUID(), nullable=False),
    sa.Column('location_id', sa.UUID(), nullable=False),
    sa.Column('part_id', sa.UUID(), nullable=False),
    sa.Column('min_level', sa.Numeric(precision=12, scale=3), nullable=False),
    sa.Column('max_level', sa.Numeric(precision=12, scale=3), nullable=False),
    sa.Column('updated_by', sa.UUID(), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
    sa.CheckConstraint('max_level >= min_level AND max_level > 0', name='ck_location_part_levels_max'),
    sa.CheckConstraint('min_level >= 0', name='ck_location_part_levels_min'),
    sa.ForeignKeyConstraint(['location_id', 'tenant_id'], ['stock_locations.id', 'stock_locations.tenant_id'], name='fk_location_part_levels_location_same_tenant', ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['part_id', 'tenant_id'], ['parts.id', 'parts.tenant_id'], name='fk_location_part_levels_part_same_tenant', ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_location_part_levels_tenant_id_tenants'),
    sa.ForeignKeyConstraint(['updated_by'], ['users.id'], name='fk_location_part_levels_updated_by_users'),
    sa.PrimaryKeyConstraint('tenant_id', 'location_id', 'part_id')
    )
    op.create_index('ix_location_part_levels_part', 'location_part_levels', ['part_id'], unique=False)
    op.create_table('work_order_planned_parts',
    sa.Column('tenant_id', sa.UUID(), nullable=False),
    sa.Column('work_order_id', sa.UUID(), nullable=False),
    sa.Column('part_id', sa.UUID(), nullable=False),
    sa.Column('quantity', sa.Numeric(precision=12, scale=3), nullable=False),
    sa.Column('created_by', sa.UUID(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.CheckConstraint('quantity > 0', name='ck_work_order_planned_parts_quantity_positive'),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], name='fk_work_order_planned_parts_created_by_users'),
    sa.ForeignKeyConstraint(['part_id', 'tenant_id'], ['parts.id', 'parts.tenant_id'], name='fk_work_order_planned_parts_part_same_tenant'),
    sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_work_order_planned_parts_tenant_id_tenants'),
    sa.ForeignKeyConstraint(['work_order_id', 'tenant_id'], ['work_orders.id', 'work_orders.tenant_id'], name='fk_work_order_planned_parts_order_same_tenant', ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('tenant_id', 'work_order_id', 'part_id')
    )
    op.create_index('ix_work_order_planned_parts_part', 'work_order_planned_parts', ['part_id'], unique=False)


def downgrade() -> None:
    op.drop_index('ix_work_order_planned_parts_part', table_name='work_order_planned_parts')
    op.drop_table('work_order_planned_parts')
    op.drop_index('ix_location_part_levels_part', table_name='location_part_levels')
    op.drop_table('location_part_levels')
