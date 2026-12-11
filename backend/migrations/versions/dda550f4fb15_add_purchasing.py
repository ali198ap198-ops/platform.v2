"""add purchasing: suppliers, purchase orders and receipts against them

New tables:
- suppliers: who parts are bought from (name unique per company without
  regard to case, our customer number there, e-mail for orders).
- purchase_orders: an order to a supplier, numbered 1, 2, 3 ... per
  company; draft, ordered, received or cancelled.
- purchase_order_lines: a part on an order, ordered and received quantity.

Changed tables (new nullable columns, nothing existing is rewritten):
- parts: max_level (what a purchase suggestion fills up to), supplier_id,
  supplier_article_number and lead_time_days.
- stock_receipts: purchase_order_line_id, the order line a delivery is for.

Preflight: aborts without changes if the suppliers table already exists.

Downgrade: **permanently deletes all suppliers and purchase orders** and the
parts' supplier, maximum level and lead time. Receipts stay, without the
link to the order line.

Revision ID: dda550f4fb15
Revises: e9a4c1f7b2d5
Create Date: 2026-12-11 00:36:15

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'dda550f4fb15'
down_revision: Union[str, Sequence[str], None] = 'e9a4c1f7b2d5'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    if sa.inspect(op.get_bind()).has_table('suppliers'):
        raise RuntimeError("Preflight failed: suppliers already exists. Nothing was changed.")

    op.create_table('suppliers',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('tenant_id', sa.UUID(), nullable=False),
    sa.Column('name', sa.String(length=255), nullable=False),
    sa.Column('name_key', sa.String(length=255), sa.Computed('upper(btrim(name))', persisted=True), nullable=False),
    sa.Column('customer_number', sa.String(length=50), nullable=True),
    sa.Column('email', sa.String(length=255), nullable=True),
    sa.Column('phone', sa.String(length=50), nullable=True),
    sa.Column('notes', sa.Text(), nullable=True),
    sa.Column('archived_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.CheckConstraint("btrim(name) <> '' AND name = btrim(name)", name='ck_suppliers_name_trimmed'),
    sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], ),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('id', 'tenant_id', name='uq_suppliers_id_tenant')
    )
    op.create_index(op.f('ix_suppliers_tenant_id'), 'suppliers', ['tenant_id'], unique=False)
    op.create_index('uq_suppliers_tenant_name', 'suppliers', ['tenant_id', 'name_key'], unique=True)
    op.create_table('purchase_orders',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('tenant_id', sa.UUID(), nullable=False),
    sa.Column('number', sa.Integer(), nullable=False),
    sa.Column('supplier_id', sa.UUID(), nullable=False),
    sa.Column('status', sa.String(length=20), nullable=False),
    sa.Column('note', sa.Text(), nullable=True),
    sa.Column('expected_date', sa.Date(), nullable=True),
    sa.Column('created_by', sa.UUID(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('ordered_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('ordered_by', sa.UUID(), nullable=True),
    sa.Column('closed_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('closed_by', sa.UUID(), nullable=True),
    sa.CheckConstraint("status = 'draft' OR ordered_at IS NOT NULL OR status = 'cancelled'", name='ck_purchase_orders_ordered_at'),
    sa.CheckConstraint("status IN ('draft', 'ordered', 'received', 'cancelled')", name='ck_purchase_orders_status'),
    sa.CheckConstraint('number > 0', name='ck_purchase_orders_number_positive'),
    sa.ForeignKeyConstraint(['closed_by'], ['users.id'], name='fk_purchase_orders_closed_by_users'),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], name='fk_purchase_orders_created_by_users'),
    sa.ForeignKeyConstraint(['ordered_by'], ['users.id'], name='fk_purchase_orders_ordered_by_users'),
    sa.ForeignKeyConstraint(['supplier_id', 'tenant_id'], ['suppliers.id', 'suppliers.tenant_id'], name='fk_purchase_orders_supplier_same_tenant'),
    sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], ),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('id', 'tenant_id', name='uq_purchase_orders_id_tenant'),
    sa.UniqueConstraint('tenant_id', 'number', name='uq_purchase_orders_tenant_number')
    )
    op.create_index(op.f('ix_purchase_orders_tenant_id'), 'purchase_orders', ['tenant_id'], unique=False)
    op.create_table('purchase_order_lines',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('tenant_id', sa.UUID(), nullable=False),
    sa.Column('purchase_order_id', sa.UUID(), nullable=False),
    sa.Column('position', sa.Integer(), nullable=False),
    sa.Column('part_id', sa.UUID(), nullable=False),
    sa.Column('quantity', sa.Numeric(precision=12, scale=3), nullable=False),
    sa.Column('received_quantity', sa.Numeric(precision=12, scale=3), server_default='0', nullable=False),
    sa.Column('unit_price', sa.Numeric(precision=10, scale=2), nullable=True),
    sa.CheckConstraint('quantity > 0', name='ck_purchase_order_lines_quantity_positive'),
    sa.CheckConstraint('received_quantity >= 0', name='ck_purchase_order_lines_received_nonnegative'),
    sa.CheckConstraint('unit_price IS NULL OR unit_price >= 0', name='ck_purchase_order_lines_unit_price'),
    sa.ForeignKeyConstraint(['part_id', 'tenant_id'], ['parts.id', 'parts.tenant_id'], name='fk_purchase_order_lines_part_same_tenant'),
    sa.ForeignKeyConstraint(['purchase_order_id', 'tenant_id'], ['purchase_orders.id', 'purchase_orders.tenant_id'], name='fk_purchase_order_lines_order_same_tenant', ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('id', 'tenant_id', name='uq_purchase_order_lines_id_tenant'),
    sa.UniqueConstraint('purchase_order_id', 'part_id', name='uq_purchase_order_lines_order_part')
    )
    op.create_index('ix_purchase_order_lines_part', 'purchase_order_lines', ['part_id'], unique=False)
    op.add_column('parts', sa.Column('max_level', sa.Numeric(precision=12, scale=3), nullable=True))
    op.add_column('parts', sa.Column('supplier_id', sa.UUID(), nullable=True))
    op.add_column('parts', sa.Column('supplier_article_number', sa.String(length=100), nullable=True))
    op.add_column('parts', sa.Column('lead_time_days', sa.Integer(), nullable=True))
    op.create_foreign_key('fk_parts_supplier_same_tenant', 'parts', 'suppliers', ['supplier_id', 'tenant_id'], ['id', 'tenant_id'])
    op.create_check_constraint(
        'ck_parts_max_level', 'parts',
        "max_level IS NULL OR (max_level >= 0 AND (min_level IS NULL OR max_level >= min_level))",
    )
    op.create_check_constraint(
        'ck_parts_lead_time_days', 'parts', "lead_time_days IS NULL OR lead_time_days BETWEEN 0 AND 365",
    )
    op.create_check_constraint(
        'ck_parts_supplier_article_number', 'parts',
        "supplier_article_number IS NULL OR (supplier_article_number = btrim(supplier_article_number) "
        "AND supplier_article_number <> '')",
    )
    op.add_column('stock_receipts', sa.Column('purchase_order_line_id', sa.UUID(), nullable=True))
    op.create_index('ix_stock_receipts_purchase_order_line', 'stock_receipts', ['purchase_order_line_id'], unique=False)
    op.create_foreign_key('fk_stock_receipts_purchase_order_line_same_tenant', 'stock_receipts', 'purchase_order_lines', ['purchase_order_line_id', 'tenant_id'], ['id', 'tenant_id'])


def downgrade() -> None:
    op.drop_constraint('fk_stock_receipts_purchase_order_line_same_tenant', 'stock_receipts', type_='foreignkey')
    op.drop_index('ix_stock_receipts_purchase_order_line', table_name='stock_receipts')
    op.drop_column('stock_receipts', 'purchase_order_line_id')
    op.drop_constraint('ck_parts_supplier_article_number', 'parts', type_='check')
    op.drop_constraint('ck_parts_lead_time_days', 'parts', type_='check')
    op.drop_constraint('ck_parts_max_level', 'parts', type_='check')
    op.drop_constraint('fk_parts_supplier_same_tenant', 'parts', type_='foreignkey')
    op.drop_column('parts', 'lead_time_days')
    op.drop_column('parts', 'supplier_article_number')
    op.drop_column('parts', 'supplier_id')
    op.drop_column('parts', 'max_level')
    op.drop_index('ix_purchase_order_lines_part', table_name='purchase_order_lines')
    op.drop_table('purchase_order_lines')
    op.drop_index(op.f('ix_purchase_orders_tenant_id'), table_name='purchase_orders')
    op.drop_table('purchase_orders')
    op.drop_index('uq_suppliers_tenant_name', table_name='suppliers')
    op.drop_index(op.f('ix_suppliers_tenant_id'), table_name='suppliers')
    op.drop_table('suppliers')
