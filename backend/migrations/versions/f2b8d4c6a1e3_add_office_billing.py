"""add office billing: company prices, customer terms, archiving, price adjustments, frozen invoice bases

New tables:
- workshop_settings: one row per company with its hourly rate, travel
  rate, call-out fee, mileage rate (per km) and VAT rate. Without a row
  the defaults from the configuration apply, as before.
- work_order_part_prices: the office's price of a part on one work order.
- invoice_bases and invoice_basis_lines: the invoice basis of a work order
  as it was when the office marked it invoiced: customer and terms,
  machine, work text, rows with quantity, price and discount (and whether
  the office set the price), net amount, VAT and total. A trigger
  refuses every UPDATE and DELETE.

Changed tables:
- customers: email, org_number, hourly_rate (NULL: the company's),
  parts_discount_percent (0 for existing customers), terms, archived_at,
  archived_by.
- machines: archived_at, archived_by.
- work_orders: hourly_rate (NULL: the customer's, else the company's).
- work_order_charges: unit_price (NULL: the company's price for the kind).

Existing data is not changed: every new column is empty or 0. Orders that
were invoiced before this migration have no frozen basis and keep being
priced as before.

Preflight: aborts without changes if workshop_settings already exists.

Downgrade: **permanently deletes the companies' prices, the customers'
e-mail, organisation numbers, rates, discounts and terms, the archive
marks, every price adjustment on work orders and travel rows, and every
frozen invoice basis.** The work orders, their hours and statuses stay.

Revision ID: f2b8d4c6a1e3
Revises: e5c3a9d7b1f4
Create Date: 2026-12-05 21:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = 'f2b8d4c6a1e3'
down_revision: Union[str, Sequence[str], None] = 'e5c3a9d7b1f4'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# Written out here, not imported, so the migration never changes with the code.
LINE_KINDS = ('labor', 'travel_time', 'callout', 'mileage', 'part')
FROZEN_TABLES = ('invoice_bases', 'invoice_basis_lines')

FROZEN_FUNCTION = """
CREATE OR REPLACE FUNCTION invoice_bases_frozen() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION '% is frozen once invoiced: % is not allowed', TG_TABLE_NAME, TG_OP;
END;
$$
"""


def _in(column: str, values: tuple[str, ...]) -> str:
    return "{} IN ({})".format(column, ", ".join(f"'{value}'" for value in values))


def _uuid(name: str, nullable: bool = False) -> sa.Column:
    return sa.Column(name, postgresql.UUID(as_uuid=True), nullable=nullable)


def _timestamp(name: str, nullable: bool = False) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=nullable)


def _preflight(bind) -> None:
    if sa.inspect(bind).has_table('workshop_settings'):
        raise RuntimeError("Preflight failed: workshop_settings already exists. Nothing was changed.")


def upgrade() -> None:
    _preflight(op.get_bind())

    op.create_table(
        'workshop_settings',
        sa.Column('tenant_id', postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column('hourly_rate', sa.Numeric(10, 2), nullable=False),
        sa.Column('travel_rate', sa.Numeric(10, 2), nullable=True),
        sa.Column('callout_fee', sa.Numeric(10, 2), nullable=True),
        sa.Column('mileage_rate', sa.Numeric(10, 2), nullable=True),
        sa.Column('vat_percent', sa.Numeric(5, 2), nullable=False),
        _timestamp('updated_at'),
        _uuid('updated_by', nullable=True),
        sa.PrimaryKeyConstraint('tenant_id'),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_workshop_settings_tenant_id_tenants'),
        sa.ForeignKeyConstraint(['updated_by'], ['users.id'], name='fk_workshop_settings_updated_by_users'),
        sa.CheckConstraint('hourly_rate >= 0', name='ck_workshop_settings_hourly_rate'),
        sa.CheckConstraint('travel_rate IS NULL OR travel_rate >= 0', name='ck_workshop_settings_travel_rate'),
        sa.CheckConstraint('callout_fee IS NULL OR callout_fee >= 0', name='ck_workshop_settings_callout_fee'),
        sa.CheckConstraint('mileage_rate IS NULL OR mileage_rate >= 0', name='ck_workshop_settings_mileage_rate'),
        sa.CheckConstraint('vat_percent >= 0 AND vat_percent <= 100', name='ck_workshop_settings_vat_percent'),
    )

    op.add_column('customers', sa.Column('email', sa.String(255), nullable=True))
    op.add_column('customers', sa.Column('org_number', sa.String(20), nullable=True))
    op.add_column('customers', sa.Column('hourly_rate', sa.Numeric(10, 2), nullable=True))
    op.add_column('customers', sa.Column(
        'parts_discount_percent', sa.Numeric(5, 2), nullable=False, server_default='0',
    ))
    op.add_column('customers', sa.Column('terms', sa.Text(), nullable=True))
    op.add_column('customers', _timestamp('archived_at', nullable=True))
    op.add_column('customers', _uuid('archived_by', nullable=True))
    op.create_foreign_key('fk_customers_archived_by_users', 'customers', 'users', ['archived_by'], ['id'])
    op.create_check_constraint(
        'ck_customers_hourly_rate', 'customers', 'hourly_rate IS NULL OR hourly_rate >= 0',
    )
    op.create_check_constraint(
        'ck_customers_parts_discount_percent', 'customers',
        'parts_discount_percent >= 0 AND parts_discount_percent <= 100',
    )

    op.add_column('machines', _timestamp('archived_at', nullable=True))
    op.add_column('machines', _uuid('archived_by', nullable=True))
    op.create_foreign_key('fk_machines_archived_by_users', 'machines', 'users', ['archived_by'], ['id'])

    op.add_column('work_orders', sa.Column('hourly_rate', sa.Numeric(10, 2), nullable=True))
    op.create_check_constraint(
        'ck_work_orders_hourly_rate', 'work_orders', 'hourly_rate IS NULL OR hourly_rate >= 0',
    )

    op.add_column('work_order_charges', sa.Column('unit_price', sa.Numeric(10, 2), nullable=True))
    op.create_check_constraint(
        'ck_work_order_charges_unit_price', 'work_order_charges', 'unit_price IS NULL OR unit_price >= 0',
    )

    op.create_table(
        'work_order_part_prices',
        _uuid('id'),
        _uuid('tenant_id'),
        _uuid('work_order_id'),
        _uuid('part_id'),
        sa.Column('unit_price', sa.Numeric(10, 2), nullable=False),
        _uuid('set_by'),
        _timestamp('set_at'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('work_order_id', 'part_id', name='uq_work_order_part_prices_part'),
        sa.CheckConstraint('unit_price >= 0', name='ck_work_order_part_prices_unit_price'),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_work_order_part_prices_tenant_id_tenants'),
        sa.ForeignKeyConstraint(
            ['work_order_id', 'tenant_id'], ['work_orders.id', 'work_orders.tenant_id'],
            name='fk_work_order_part_prices_work_order_same_tenant',
        ),
        sa.ForeignKeyConstraint(
            ['part_id', 'tenant_id'], ['parts.id', 'parts.tenant_id'],
            name='fk_work_order_part_prices_part_same_tenant',
        ),
        sa.ForeignKeyConstraint(['set_by'], ['users.id'], name='fk_work_order_part_prices_set_by_users'),
    )

    op.create_table(
        'invoice_bases',
        _uuid('id'),
        _uuid('tenant_id'),
        _uuid('work_order_id'),
        sa.Column('order_number', sa.String(100), nullable=False),
        _uuid('customer_id', nullable=True),
        sa.Column('customer_name', sa.String(255), nullable=True),
        sa.Column('customer_org_number', sa.String(20), nullable=True),
        sa.Column('customer_address', sa.String(255), nullable=True),
        sa.Column('customer_email', sa.String(255), nullable=True),
        sa.Column('customer_terms', sa.Text(), nullable=True),
        sa.Column('machine', sa.String(400), nullable=True),
        sa.Column('work_text', sa.Text(), nullable=True),
        sa.Column('vat_percent', sa.Numeric(5, 2), nullable=False),
        sa.Column('net_amount', sa.Numeric(12, 2), nullable=False),
        sa.Column('vat_amount', sa.Numeric(12, 2), nullable=False),
        sa.Column('total_amount', sa.Numeric(12, 2), nullable=False),
        _timestamp('created_at'),
        _uuid('created_by'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('work_order_id', name='uq_invoice_bases_work_order'),
        sa.UniqueConstraint('id', 'tenant_id', name='uq_invoice_bases_id_tenant'),
        sa.CheckConstraint('vat_percent >= 0 AND vat_percent <= 100', name='ck_invoice_bases_vat_percent'),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_invoice_bases_tenant_id_tenants'),
        sa.ForeignKeyConstraint(
            ['work_order_id', 'tenant_id'], ['work_orders.id', 'work_orders.tenant_id'],
            name='fk_invoice_bases_work_order_same_tenant',
        ),
        sa.ForeignKeyConstraint(
            ['customer_id', 'tenant_id'], ['customers.id', 'customers.tenant_id'],
            name='fk_invoice_bases_customer_same_tenant',
        ),
        sa.ForeignKeyConstraint(['created_by'], ['users.id'], name='fk_invoice_bases_created_by_users'),
    )

    op.create_table(
        'invoice_basis_lines',
        _uuid('id'),
        _uuid('tenant_id'),
        _uuid('basis_id'),
        sa.Column('position', sa.Integer(), nullable=False),
        sa.Column('kind', sa.String(20), nullable=False),
        _uuid('ref_id', nullable=True),
        sa.Column('article_number', sa.String(100), nullable=True),
        sa.Column('description', sa.Text(), nullable=False),
        sa.Column('quantity', sa.Numeric(12, 3), nullable=False),
        sa.Column('unit', sa.String(20), nullable=False),
        sa.Column('unit_price', sa.Numeric(10, 2), nullable=False),
        sa.Column('discount_percent', sa.Numeric(5, 2), nullable=False),
        sa.Column('amount', sa.Numeric(12, 2), nullable=False),
        sa.Column('price_adjusted', sa.Boolean(), server_default='false', nullable=False),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('basis_id', 'position', name='uq_invoice_basis_lines_position'),
        sa.CheckConstraint(_in('kind', LINE_KINDS), name='ck_invoice_basis_lines_kind'),
        sa.CheckConstraint(
            'discount_percent >= 0 AND discount_percent <= 100',
            name='ck_invoice_basis_lines_discount_percent',
        ),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_invoice_basis_lines_tenant_id_tenants'),
        sa.ForeignKeyConstraint(
            ['basis_id', 'tenant_id'], ['invoice_bases.id', 'invoice_bases.tenant_id'],
            name='fk_invoice_basis_lines_basis_same_tenant',
        ),
    )

    op.execute(FROZEN_FUNCTION)
    for table in FROZEN_TABLES:
        op.execute(
            f"CREATE TRIGGER {table}_frozen BEFORE UPDATE OR DELETE ON {table} "
            "FOR EACH ROW EXECUTE FUNCTION invoice_bases_frozen()"
        )


def downgrade() -> None:
    for table in FROZEN_TABLES:
        op.execute(f"DROP TRIGGER IF EXISTS {table}_frozen ON {table}")
    op.execute("DROP FUNCTION IF EXISTS invoice_bases_frozen()")
    op.drop_table('invoice_basis_lines')
    op.drop_table('invoice_bases')
    op.drop_table('work_order_part_prices')

    op.drop_constraint('ck_work_order_charges_unit_price', 'work_order_charges', type_='check')
    op.drop_column('work_order_charges', 'unit_price')

    op.drop_constraint('ck_work_orders_hourly_rate', 'work_orders', type_='check')
    op.drop_column('work_orders', 'hourly_rate')

    op.drop_constraint('fk_machines_archived_by_users', 'machines', type_='foreignkey')
    op.drop_column('machines', 'archived_by')
    op.drop_column('machines', 'archived_at')

    op.drop_constraint('ck_customers_parts_discount_percent', 'customers', type_='check')
    op.drop_constraint('ck_customers_hourly_rate', 'customers', type_='check')
    op.drop_constraint('fk_customers_archived_by_users', 'customers', type_='foreignkey')
    for column in ('archived_by', 'archived_at', 'terms', 'parts_discount_percent', 'hourly_rate',
                   'org_number', 'email'):
        op.drop_column('customers', column)

    op.drop_table('workshop_settings')
