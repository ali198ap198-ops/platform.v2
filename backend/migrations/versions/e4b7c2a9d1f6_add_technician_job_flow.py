"""add technician job flow

Revision ID: e4b7c2a9d1f6
Revises: c8f3a6d2e7b1
Create Date: 2026-12-05 10:23:20.192818

The technician's mobile work order:

- new tables customers, machines (machine cards with an MK number and an
  owner) and part_returns (unused material back to stock);
- work_orders gets a machine, an assignee, the work text for the invoice,
  time tracking (timer_started_at, worked_seconds), billed hours and who
  completed and invoiced it, plus a CHECK on the status values;
- parts gets a unit price, a storage location and a needs_count flag;
- part_withdrawals gets shortfall (taken beyond the recorded stock);
- stock_receipts gets an optional work order (goods for a repair).

Every new column is nullable or has a server default, so existing rows stay
valid. Existing work orders all have the status 'open', which the new CHECK
allows; the preflight aborts without changes if any other value exists.

WARNING: downgrade drops the new tables and columns and permanently loses
customers, machine cards, returns, time tracking, work texts and prices.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'e4b7c2a9d1f6'
down_revision: Union[str, Sequence[str], None] = 'c8f3a6d2e7b1'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


NEW_TABLES = ("customers", "machines", "part_returns")
STATUSES = ("open", "in_progress", "paused", "completed", "invoiced")


def _preflight(bind) -> None:
    """Abort without changes unless the schema is the expected one."""
    inspector = sa.inspect(bind)
    for table in NEW_TABLES:
        if inspector.has_table(table):
            raise RuntimeError(
                f"Table {table} already exists. The database does not match "
                "the expected schema; nothing was changed."
            )
    if "machine_id" in {c["name"] for c in inspector.get_columns("work_orders")}:
        raise RuntimeError(
            "work_orders.machine_id already exists. The database does not "
            "match the expected schema; nothing was changed."
        )
    unknown = bind.execute(
        sa.text("SELECT DISTINCT status FROM work_orders WHERE status <> ALL(:allowed)"),
        {"allowed": list(STATUSES)},
    ).scalars().all()
    if unknown:
        raise RuntimeError(
            f"work_orders has unexpected status values {unknown}; nothing was changed."
        )


def upgrade() -> None:
    """Upgrade schema."""
    _preflight(op.get_bind())

    op.create_table('customers',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('tenant_id', sa.UUID(), nullable=False),
    sa.Column('name', sa.String(length=255), nullable=False),
    sa.Column('phone', sa.String(length=50), nullable=True),
    sa.Column('address', sa.String(length=255), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], ),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('id', 'tenant_id', name='uq_customers_id_tenant')
    )
    op.create_index(op.f('ix_customers_tenant_id'), 'customers', ['tenant_id'], unique=False)
    op.create_table('machines',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('tenant_id', sa.UUID(), nullable=False),
    sa.Column('machine_number', sa.String(length=50), nullable=False),
    sa.Column('model', sa.String(length=255), nullable=False),
    sa.Column('registration_number', sa.String(length=30), nullable=True),
    sa.Column('year', sa.Integer(), nullable=True),
    sa.Column('customer_id', sa.UUID(), nullable=False),
    sa.Column('notes', sa.Text(), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['customer_id', 'tenant_id'], ['customers.id', 'customers.tenant_id'], name='fk_machines_customer_same_tenant'),
    sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], ),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('id', 'tenant_id', name='uq_machines_id_tenant'),
    sa.UniqueConstraint('tenant_id', 'machine_number', name='uq_machines_tenant_machine_number')
    )
    op.create_index(op.f('ix_machines_tenant_id'), 'machines', ['tenant_id'], unique=False)
    op.create_table('part_returns',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('tenant_id', sa.UUID(), nullable=False),
    sa.Column('part_id', sa.UUID(), nullable=False),
    sa.Column('work_order_id', sa.UUID(), nullable=False),
    sa.Column('user_id', sa.UUID(), nullable=False),
    sa.Column('quantity', sa.Integer(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.CheckConstraint('quantity > 0', name='ck_part_returns_quantity_positive'),
    sa.ForeignKeyConstraint(['part_id', 'tenant_id'], ['parts.id', 'parts.tenant_id'], name='fk_part_returns_part_same_tenant'),
    sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], ),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ),
    sa.ForeignKeyConstraint(['work_order_id', 'tenant_id'], ['work_orders.id', 'work_orders.tenant_id'], name='fk_part_returns_work_order_same_tenant'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index(op.f('ix_part_returns_tenant_id'), 'part_returns', ['tenant_id'], unique=False)
    op.add_column('part_withdrawals', sa.Column('shortfall', sa.Integer(), server_default='0', nullable=False))
    op.add_column('parts', sa.Column('unit_price', sa.Numeric(precision=10, scale=2), server_default='0', nullable=False))
    op.add_column('parts', sa.Column('location', sa.String(length=30), nullable=True))
    op.add_column('parts', sa.Column('needs_count', sa.Boolean(), server_default='false', nullable=False))
    op.add_column('stock_receipts', sa.Column('work_order_id', sa.UUID(), nullable=True))
    op.create_foreign_key('fk_stock_receipts_work_order_same_tenant', 'stock_receipts', 'work_orders', ['work_order_id', 'tenant_id'], ['id', 'tenant_id'])
    op.add_column('work_orders', sa.Column('machine_id', sa.UUID(), nullable=True))
    op.add_column('work_orders', sa.Column('assigned_to', sa.UUID(), nullable=True))
    op.add_column('work_orders', sa.Column('work_text', sa.Text(), nullable=True))
    op.add_column('work_orders', sa.Column('timer_started_at', sa.DateTime(timezone=True), nullable=True))
    op.add_column('work_orders', sa.Column('worked_seconds', sa.Integer(), server_default='0', nullable=False))
    op.add_column('work_orders', sa.Column('billed_hours', sa.Numeric(precision=6, scale=2), nullable=True))
    op.add_column('work_orders', sa.Column('completed_at', sa.DateTime(timezone=True), nullable=True))
    op.add_column('work_orders', sa.Column('completed_by', sa.UUID(), nullable=True))
    op.add_column('work_orders', sa.Column('invoiced_at', sa.DateTime(timezone=True), nullable=True))
    op.add_column('work_orders', sa.Column('invoiced_by', sa.UUID(), nullable=True))
    op.create_foreign_key('fk_work_orders_assigned_to_users', 'work_orders', 'users', ['assigned_to'], ['id'])
    op.create_foreign_key('fk_work_orders_machine_same_tenant', 'work_orders', 'machines', ['machine_id', 'tenant_id'], ['id', 'tenant_id'])
    op.create_foreign_key('fk_work_orders_completed_by_users', 'work_orders', 'users', ['completed_by'], ['id'])
    op.create_foreign_key('fk_work_orders_invoiced_by_users', 'work_orders', 'users', ['invoiced_by'], ['id'])
    op.create_check_constraint(
        'ck_work_orders_status', 'work_orders',
        "status IN ('open', 'in_progress', 'paused', 'completed', 'invoiced')",
    )
    op.create_check_constraint(
        'ck_work_orders_worked_seconds_nonnegative', 'work_orders', 'worked_seconds >= 0',
    )
    op.create_check_constraint(
        'ck_work_orders_billed_hours_nonnegative', 'work_orders',
        'billed_hours IS NULL OR billed_hours >= 0',
    )
    op.create_check_constraint(
        'ck_parts_unit_price_nonnegative', 'parts', 'unit_price >= 0',
    )


def downgrade() -> None:
    """Downgrade schema. Permanently loses the job data (see docstring)."""
    op.drop_constraint('ck_parts_unit_price_nonnegative', 'parts', type_='check')
    op.drop_constraint('ck_work_orders_billed_hours_nonnegative', 'work_orders', type_='check')
    op.drop_constraint('ck_work_orders_worked_seconds_nonnegative', 'work_orders', type_='check')
    op.drop_constraint('ck_work_orders_status', 'work_orders', type_='check')
    op.drop_constraint('fk_work_orders_invoiced_by_users', 'work_orders', type_='foreignkey')
    op.drop_constraint('fk_work_orders_completed_by_users', 'work_orders', type_='foreignkey')
    op.drop_constraint('fk_work_orders_machine_same_tenant', 'work_orders', type_='foreignkey')
    op.drop_constraint('fk_work_orders_assigned_to_users', 'work_orders', type_='foreignkey')
    op.drop_column('work_orders', 'invoiced_by')
    op.drop_column('work_orders', 'invoiced_at')
    op.drop_column('work_orders', 'completed_by')
    op.drop_column('work_orders', 'completed_at')
    op.drop_column('work_orders', 'billed_hours')
    op.drop_column('work_orders', 'worked_seconds')
    op.drop_column('work_orders', 'timer_started_at')
    op.drop_column('work_orders', 'work_text')
    op.drop_column('work_orders', 'assigned_to')
    op.drop_column('work_orders', 'machine_id')
    op.drop_constraint('fk_stock_receipts_work_order_same_tenant', 'stock_receipts', type_='foreignkey')
    op.drop_column('stock_receipts', 'work_order_id')
    op.drop_column('parts', 'needs_count')
    op.drop_column('parts', 'location')
    op.drop_column('parts', 'unit_price')
    op.drop_column('part_withdrawals', 'shortfall')
    op.drop_index(op.f('ix_part_returns_tenant_id'), table_name='part_returns')
    op.drop_table('part_returns')
    op.drop_index(op.f('ix_machines_tenant_id'), table_name='machines')
    op.drop_table('machines')
    op.drop_index(op.f('ix_customers_tenant_id'), table_name='customers')
    op.drop_table('customers')
