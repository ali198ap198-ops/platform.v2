"""add the ERP integration (Pyramid): customer numbers, settings, runs and exported orders

New tables:
- integration_settings: one row per company with the file format and the
  field mapping for the ERP files (JSON, checked by the application), and
  from which invoicing date orders are exported.
- integration_runs: every import and export (also trial imports): who,
  when, which file (name, size, SHA-256), the outcome, the counts, every
  row error and every change, and for an export the file itself so that
  it can be downloaded again.
- integration_run_orders: the invoiced work orders an export of invoice
  bases contained. An order is exported once; a new file for the same
  orders is made only on request.

Changed tables:
- customers: customer_number (the customer's number in the ERP), unique
  per company without regard to case or surrounding spaces, and the
  generated customer_number_key that the unique index uses.

Existing data is not changed: every customer gets an empty number.

Preflight: aborts without changes if integration_settings already exists
or if customers already has a customer_number column.

Downgrade: **permanently deletes the integration settings, the log of
every import and export with the exported files, the record of which
orders were exported, and the customers' numbers.** The customers, parts
and work orders that imports created or changed stay as they are.

Revision ID: a6d1f3b8c2e9
Revises: f2b8d4c6a1e3
Create Date: 2026-12-06 02:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = 'a6d1f3b8c2e9'
down_revision: Union[str, Sequence[str], None] = 'f2b8d4c6a1e3'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# Written out here, not imported, so the migration never changes with the code.
SYSTEMS = ('pyramid',)
DIRECTIONS = ('import', 'export')
ENTITIES = ('customers', 'parts', 'invoices')
FILE_FORMATS = ('csv', 'xml')
STATUSES = ('succeeded', 'failed')


def _in(column: str, values: tuple[str, ...]) -> str:
    return "{} IN ({})".format(column, ", ".join(f"'{value}'" for value in values))


def _uuid(name: str, nullable: bool = False) -> sa.Column:
    return sa.Column(name, postgresql.UUID(as_uuid=True), nullable=nullable)


def _timestamp(name: str, nullable: bool = False) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=nullable)


def _json(name: str, default: str) -> sa.Column:
    return sa.Column(name, postgresql.JSONB(), nullable=False, server_default=sa.text(f"'{default}'::jsonb"))


def _preflight(bind) -> None:
    inspector = sa.inspect(bind)
    if inspector.has_table('integration_settings'):
        raise RuntimeError("Preflight failed: integration_settings already exists. Nothing was changed.")
    if any(column['name'] == 'customer_number' for column in inspector.get_columns('customers')):
        raise RuntimeError("Preflight failed: customers.customer_number already exists. Nothing was changed.")


def upgrade() -> None:
    _preflight(op.get_bind())

    op.add_column('customers', sa.Column('customer_number', sa.String(50), nullable=True))
    op.add_column('customers', sa.Column(
        'customer_number_key', sa.String(50),
        sa.Computed('upper(btrim(customer_number))', persisted=True), nullable=True,
    ))
    op.create_check_constraint(
        'ck_customers_customer_number', 'customers',
        "customer_number IS NULL OR (customer_number = btrim(customer_number) AND customer_number <> '')",
    )
    op.create_index(
        'uq_customers_tenant_customer_number', 'customers', ['tenant_id', 'customer_number_key'],
        unique=True, postgresql_where=sa.text('customer_number IS NOT NULL'),
    )

    op.create_table(
        'integration_settings',
        _uuid('tenant_id'),
        sa.Column('system', sa.String(20), nullable=False, server_default='pyramid'),
        _json('config', '{}'),
        sa.Column('export_invoices_from', sa.Date(), nullable=True),
        _timestamp('updated_at'),
        _uuid('updated_by', nullable=True),
        sa.PrimaryKeyConstraint('tenant_id'),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_integration_settings_tenant_id_tenants'),
        sa.ForeignKeyConstraint(['updated_by'], ['users.id'], name='fk_integration_settings_updated_by_users'),
        sa.CheckConstraint(_in('system', SYSTEMS), name='ck_integration_settings_system'),
    )

    op.create_table(
        'integration_runs',
        _uuid('id'),
        _uuid('tenant_id'),
        sa.Column('system', sa.String(20), nullable=False),
        sa.Column('direction', sa.String(10), nullable=False),
        sa.Column('entity', sa.String(20), nullable=False),
        sa.Column('file_format', sa.String(10), nullable=False),
        sa.Column('dry_run', sa.Boolean(), nullable=False, server_default='false'),
        sa.Column('status', sa.String(20), nullable=False),
        sa.Column('file_name', sa.String(255), nullable=False),
        sa.Column('file_size', sa.Integer(), nullable=False),
        sa.Column('file_sha256', sa.String(64), nullable=False),
        _json('summary', '{}'),
        _json('errors', '[]'),
        _json('changes', '[]'),
        sa.Column('content', sa.LargeBinary(), nullable=True),
        sa.Column('media_type', sa.String(100), nullable=True),
        _uuid('repeat_of', nullable=True),
        _uuid('created_by'),
        _timestamp('created_at'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('id', 'tenant_id', name='uq_integration_runs_id_tenant'),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_integration_runs_tenant_id_tenants'),
        sa.ForeignKeyConstraint(['created_by'], ['users.id'], name='fk_integration_runs_created_by_users'),
        sa.ForeignKeyConstraint(
            ['repeat_of', 'tenant_id'], ['integration_runs.id', 'integration_runs.tenant_id'],
            name='fk_integration_runs_repeat_of_same_tenant',
        ),
        sa.CheckConstraint(_in('system', SYSTEMS), name='ck_integration_runs_system'),
        sa.CheckConstraint(_in('direction', DIRECTIONS), name='ck_integration_runs_direction'),
        sa.CheckConstraint(_in('entity', ENTITIES), name='ck_integration_runs_entity'),
        sa.CheckConstraint(_in('file_format', FILE_FORMATS), name='ck_integration_runs_file_format'),
        sa.CheckConstraint(_in('status', STATUSES), name='ck_integration_runs_status'),
        sa.CheckConstraint('file_size >= 0', name='ck_integration_runs_file_size'),
        # Only an import can be a trial; only a successful export has a file.
        sa.CheckConstraint("direction = 'import' OR NOT dry_run", name='ck_integration_runs_dry_run'),
        sa.CheckConstraint(
            "(content IS NULL) = (media_type IS NULL)", name='ck_integration_runs_content_media_type',
        ),
        sa.CheckConstraint(
            "content IS NULL OR (direction = 'export' AND status = 'succeeded')",
            name='ck_integration_runs_content',
        ),
        sa.CheckConstraint("entity <> 'invoices' OR direction = 'export'", name='ck_integration_runs_invoices'),
    )
    op.create_index('ix_integration_runs_tenant_created_at', 'integration_runs', ['tenant_id', 'created_at'])

    op.create_table(
        'integration_run_orders',
        _uuid('run_id'),
        _uuid('work_order_id'),
        _uuid('tenant_id'),
        sa.PrimaryKeyConstraint('run_id', 'work_order_id'),
        sa.ForeignKeyConstraint(
            ['run_id', 'tenant_id'], ['integration_runs.id', 'integration_runs.tenant_id'],
            name='fk_integration_run_orders_run_same_tenant', ondelete='CASCADE',
        ),
        sa.ForeignKeyConstraint(
            ['work_order_id', 'tenant_id'], ['work_orders.id', 'work_orders.tenant_id'],
            name='fk_integration_run_orders_work_order_same_tenant',
        ),
    )
    op.create_index(
        'ix_integration_run_orders_tenant_work_order', 'integration_run_orders', ['tenant_id', 'work_order_id'],
    )


def downgrade() -> None:
    op.drop_index('ix_integration_run_orders_tenant_work_order', table_name='integration_run_orders')
    op.drop_table('integration_run_orders')
    op.drop_index('ix_integration_runs_tenant_created_at', table_name='integration_runs')
    op.drop_table('integration_runs')
    op.drop_table('integration_settings')
    op.drop_index('uq_customers_tenant_customer_number', table_name='customers')
    op.drop_constraint('ck_customers_customer_number', 'customers', type_='check')
    op.drop_column('customers', 'customer_number_key')
    op.drop_column('customers', 'customer_number')
