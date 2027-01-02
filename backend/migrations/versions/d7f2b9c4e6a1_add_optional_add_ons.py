"""add optional add-ons

The tables of the add-ons (app/workshop/addons), all named addon_*. No
existing table is changed and nothing is moved into them: with every add-on
off, which is how each company starts, none of them has a row.

Downgrade: aborts while a company has an add-on turned on or anything stored
in one, since that would be lost.

Revision ID: d7f2b9c4e6a1
Revises: c6e1a4b8d2f7
Create Date: 2027-01-02 21:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'd7f2b9c4e6a1'
down_revision: Union[str, Sequence[str], None] = 'c6e1a4b8d2f7'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# Dropped in this order.
TABLES = (
    'addon_warranty_events',
    'addon_return_links',
    'addon_quote_lines',
    'addon_basis_document_lines',
    'addon_warranty_claims',
    'addon_quotes',
    'addon_questions',
    'addon_payers',
    'addon_order_kits',
    'addon_basis_documents',
    'addon_basis_decisions',
    'addon_shipment_lines',
    'addon_machine_facts',
    'addon_kit_lines',
    'addon_identifications',
    'addon_favorites',
    'addon_transit_locations',
    'addon_shipments',
    'addon_switches',
    'addon_kits',
)


def upgrade() -> None:
    op.create_table('addon_kits',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('tenant_id', sa.UUID(), nullable=False),
    sa.Column('family', sa.UUID(), nullable=False),
    sa.Column('version', sa.Integer(), nullable=False),
    sa.Column('status', sa.String(length=10), nullable=False),
    sa.Column('name', sa.String(length=150), nullable=False),
    sa.Column('model', sa.String(length=255), nullable=False),
    sa.Column('serial_from', sa.String(length=100), nullable=True),
    sa.Column('serial_to', sa.String(length=100), nullable=True),
    sa.Column('interval_hours', sa.Integer(), nullable=True),
    sa.Column('source', sa.String(length=300), nullable=True),
    sa.Column('created_by', sa.UUID(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.CheckConstraint("btrim(name) <> '' AND btrim(model) <> ''", name='ck_addon_kits_texts'),
    sa.CheckConstraint("status IN ('draft', 'active', 'retired')", name='ck_addon_kits_status'),
    sa.CheckConstraint('interval_hours IS NULL OR interval_hours > 0', name='ck_addon_kits_interval'),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], name='fk_addon_kits_created_by_users'),
    sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_addon_kits_tenant_id_tenants'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('id', 'tenant_id', name='uq_addon_kits_id_tenant'),
    sa.UniqueConstraint('tenant_id', 'family', 'version', name='uq_addon_kits_family_version')
    )
    op.create_table('addon_switches',
    sa.Column('tenant_id', sa.UUID(), nullable=False),
    sa.Column('key', sa.String(length=40), nullable=False),
    sa.Column('enabled', sa.Boolean(), server_default=sa.text('false'), nullable=False),
    sa.Column('changed_by', sa.UUID(), nullable=False),
    sa.Column('changed_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['changed_by'], ['users.id'], name='fk_addon_switches_changed_by_users'),
    sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_addon_switches_tenant_id_tenants'),
    sa.PrimaryKeyConstraint('tenant_id', 'key')
    )
    op.create_table('addon_shipments',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('tenant_id', sa.UUID(), nullable=False),
    sa.Column('from_location_id', sa.UUID(), nullable=False),
    sa.Column('to_location_id', sa.UUID(), nullable=False),
    sa.Column('status', sa.String(length=20), nullable=False),
    sa.Column('note', sa.Text(), nullable=True),
    sa.Column('sent_by', sa.UUID(), nullable=False),
    sa.Column('sent_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('closed_by', sa.UUID(), nullable=True),
    sa.Column('closed_at', sa.DateTime(timezone=True), nullable=True),
    sa.CheckConstraint("status IN ('sent', 'partly_received', 'received', 'cancelled')", name='ck_addon_shipments_status'),
    sa.CheckConstraint('from_location_id <> to_location_id', name='ck_addon_shipments_places'),
    sa.ForeignKeyConstraint(['closed_by'], ['users.id'], name='fk_addon_shipments_closed_by_users'),
    sa.ForeignKeyConstraint(['from_location_id', 'tenant_id'], ['stock_locations.id', 'stock_locations.tenant_id'], name='fk_addon_shipments_from_location_same_tenant'),
    sa.ForeignKeyConstraint(['sent_by'], ['users.id'], name='fk_addon_shipments_sent_by_users'),
    sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_addon_shipments_tenant_id_tenants'),
    sa.ForeignKeyConstraint(['to_location_id', 'tenant_id'], ['stock_locations.id', 'stock_locations.tenant_id'], name='fk_addon_shipments_to_location_same_tenant'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('id', 'tenant_id', name='uq_addon_shipments_id_tenant')
    )
    op.create_index('ix_addon_shipments_tenant_status', 'addon_shipments', ['tenant_id', 'status'], unique=False)
    op.create_table('addon_transit_locations',
    sa.Column('tenant_id', sa.UUID(), nullable=False),
    sa.Column('location_id', sa.UUID(), nullable=False),
    sa.ForeignKeyConstraint(['location_id', 'tenant_id'], ['stock_locations.id', 'stock_locations.tenant_id'], name='fk_addon_transit_locations_location_same_tenant'),
    sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_addon_transit_locations_tenant_id_tenants'),
    sa.PrimaryKeyConstraint('tenant_id')
    )
    op.create_table('addon_favorites',
    sa.Column('user_id', sa.UUID(), nullable=False),
    sa.Column('part_id', sa.UUID(), nullable=False),
    sa.Column('tenant_id', sa.UUID(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['part_id', 'tenant_id'], ['parts.id', 'parts.tenant_id'], name='fk_addon_favorites_part_same_tenant'),
    sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_addon_favorites_tenant_id_tenants'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], name='fk_addon_favorites_user_id_users'),
    sa.PrimaryKeyConstraint('user_id', 'part_id')
    )
    op.create_table('addon_identifications',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('tenant_id', sa.UUID(), nullable=False),
    sa.Column('file_name', sa.String(length=100), nullable=False),
    sa.Column('label_text', sa.Text(), nullable=True),
    sa.Column('measures', sa.String(length=200), nullable=True),
    sa.Column('location_id', sa.UUID(), nullable=True),
    sa.Column('status', sa.String(length=15), nullable=False),
    sa.Column('part_id', sa.UUID(), nullable=True),
    sa.Column('comment', sa.Text(), nullable=True),
    sa.Column('created_by', sa.UUID(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('decided_by', sa.UUID(), nullable=True),
    sa.Column('decided_at', sa.DateTime(timezone=True), nullable=True),
    sa.CheckConstraint("(status = 'linked') = (part_id IS NOT NULL)", name='ck_addon_identifications_linked'),
    sa.CheckConstraint("status IN ('open', 'linked', 'unidentified')", name='ck_addon_identifications_status'),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], name='fk_addon_identifications_created_by_users'),
    sa.ForeignKeyConstraint(['decided_by'], ['users.id'], name='fk_addon_identifications_decided_by_users'),
    sa.ForeignKeyConstraint(['location_id', 'tenant_id'], ['stock_locations.id', 'stock_locations.tenant_id'], name='fk_addon_identifications_location_same_tenant'),
    sa.ForeignKeyConstraint(['part_id', 'tenant_id'], ['parts.id', 'parts.tenant_id'], name='fk_addon_identifications_part_same_tenant'),
    sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_addon_identifications_tenant_id_tenants'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('id', 'tenant_id', name='uq_addon_identifications_id_tenant')
    )
    op.create_index('ix_addon_identifications_tenant_status', 'addon_identifications', ['tenant_id', sa.literal_column('created_at DESC')], unique=False)
    op.create_table('addon_kit_lines',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('tenant_id', sa.UUID(), nullable=False),
    sa.Column('kit_id', sa.UUID(), nullable=False),
    sa.Column('position', sa.Integer(), nullable=False),
    sa.Column('part_id', sa.UUID(), nullable=False),
    sa.Column('quantity', sa.Numeric(precision=12, scale=3), nullable=False),
    sa.Column('substitute_for', sa.UUID(), nullable=True),
    sa.CheckConstraint('quantity > 0', name='ck_addon_kit_lines_quantity'),
    sa.ForeignKeyConstraint(['kit_id', 'tenant_id'], ['addon_kits.id', 'addon_kits.tenant_id'], name='fk_addon_kit_lines_kit_same_tenant'),
    sa.ForeignKeyConstraint(['part_id', 'tenant_id'], ['parts.id', 'parts.tenant_id'], name='fk_addon_kit_lines_part_same_tenant'),
    sa.ForeignKeyConstraint(['substitute_for', 'tenant_id'], ['parts.id', 'parts.tenant_id'], name='fk_addon_kit_lines_substitute_same_tenant'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('kit_id', 'part_id', name='uq_addon_kit_lines_part')
    )
    op.create_table('addon_machine_facts',
    sa.Column('machine_id', sa.UUID(), nullable=False),
    sa.Column('tenant_id', sa.UUID(), nullable=False),
    sa.Column('serial_number', sa.String(length=100), nullable=True),
    sa.Column('meter_hours', sa.Integer(), nullable=True),
    sa.Column('updated_by', sa.UUID(), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
    sa.CheckConstraint('meter_hours IS NULL OR meter_hours >= 0', name='ck_addon_machine_facts_meter'),
    sa.ForeignKeyConstraint(['machine_id', 'tenant_id'], ['machines.id', 'machines.tenant_id'], name='fk_addon_machine_facts_machine_same_tenant'),
    sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_addon_machine_facts_tenant_id_tenants'),
    sa.ForeignKeyConstraint(['updated_by'], ['users.id'], name='fk_addon_machine_facts_updated_by_users'),
    sa.PrimaryKeyConstraint('machine_id')
    )
    op.create_table('addon_shipment_lines',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('tenant_id', sa.UUID(), nullable=False),
    sa.Column('shipment_id', sa.UUID(), nullable=False),
    sa.Column('part_id', sa.UUID(), nullable=False),
    sa.Column('quantity', sa.Numeric(precision=12, scale=3), nullable=False),
    sa.Column('received', sa.Numeric(precision=12, scale=3), server_default='0', nullable=False),
    sa.Column('lots', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.CheckConstraint('quantity > 0 AND received >= 0 AND received <= quantity', name='ck_addon_shipment_lines_quantity'),
    sa.ForeignKeyConstraint(['part_id', 'tenant_id'], ['parts.id', 'parts.tenant_id'], name='fk_addon_shipment_lines_part_same_tenant'),
    sa.ForeignKeyConstraint(['shipment_id', 'tenant_id'], ['addon_shipments.id', 'addon_shipments.tenant_id'], name='fk_addon_shipment_lines_shipment_same_tenant'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('id', 'tenant_id', name='uq_addon_shipment_lines_id_tenant'),
    sa.UniqueConstraint('shipment_id', 'part_id', name='uq_addon_shipment_lines_part')
    )
    op.create_table('addon_basis_decisions',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('tenant_id', sa.UUID(), nullable=False),
    sa.Column('work_order_id', sa.UUID(), nullable=False),
    sa.Column('part_id', sa.UUID(), nullable=False),
    sa.Column('kind', sa.String(length=12), nullable=False),
    sa.Column('quantity', sa.Numeric(precision=12, scale=3), nullable=False),
    sa.Column('unit', sa.String(length=10), nullable=False),
    sa.Column('unit_price', sa.Numeric(precision=10, scale=2), nullable=True),
    sa.Column('discount_percent', sa.Numeric(precision=5, scale=2), nullable=True),
    sa.Column('vat_percent', sa.Numeric(precision=5, scale=2), nullable=True),
    sa.Column('amount', sa.Numeric(precision=12, scale=2), nullable=True),
    sa.Column('separate', sa.Boolean(), nullable=False),
    sa.Column('sources', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('calculation', sa.Text(), nullable=False),
    sa.Column('reason', sa.Text(), nullable=True),
    sa.Column('created_by', sa.UUID(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('reversed_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('reversed_by', sa.UUID(), nullable=True),
    sa.Column('reversed_reason', sa.Text(), nullable=True),
    sa.CheckConstraint("(kind = 'supplement') = (amount IS NOT NULL)", name='ck_addon_basis_decisions_amount'),
    sa.CheckConstraint("kind = 'supplement' OR btrim(coalesce(reason, '')) <> ''", name='ck_addon_basis_decisions_reason'),
    sa.CheckConstraint("kind IN ('supplement', 'included', 'rejected')", name='ck_addon_basis_decisions_kind'),
    sa.CheckConstraint('(reversed_at IS NULL) = (reversed_by IS NULL)', name='ck_addon_basis_decisions_reversed'),
    sa.CheckConstraint('quantity > 0', name='ck_addon_basis_decisions_quantity'),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], name='fk_addon_basis_decisions_created_by_users'),
    sa.ForeignKeyConstraint(['part_id', 'tenant_id'], ['parts.id', 'parts.tenant_id'], name='fk_addon_basis_decisions_part_same_tenant'),
    sa.ForeignKeyConstraint(['reversed_by'], ['users.id'], name='fk_addon_basis_decisions_reversed_by_users'),
    sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_addon_basis_decisions_tenant_id_tenants'),
    sa.ForeignKeyConstraint(['work_order_id', 'tenant_id'], ['work_orders.id', 'work_orders.tenant_id'], name='fk_addon_basis_decisions_work_order_same_tenant'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('id', 'tenant_id', name='uq_addon_basis_decisions_id_tenant')
    )
    op.create_index('ix_addon_basis_decisions_order', 'addon_basis_decisions', ['work_order_id', 'part_id'], unique=False)
    op.create_table('addon_basis_documents',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('tenant_id', sa.UUID(), nullable=False),
    sa.Column('work_order_id', sa.UUID(), nullable=False),
    sa.Column('kind', sa.String(length=10), nullable=False),
    sa.Column('system', sa.String(length=50), nullable=False),
    sa.Column('reference', sa.String(length=100), nullable=False),
    sa.Column('document_date', sa.Date(), nullable=True),
    sa.Column('net_amount', sa.Numeric(precision=12, scale=2), nullable=True),
    sa.Column('note', sa.Text(), nullable=True),
    sa.Column('created_by', sa.UUID(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('withdrawn_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('withdrawn_by', sa.UUID(), nullable=True),
    sa.Column('withdrawn_reason', sa.Text(), nullable=True),
    sa.CheckConstraint("btrim(reference) <> ''", name='ck_addon_basis_documents_reference'),
    sa.CheckConstraint("kind IN ('received', 'invoice', 'credit')", name='ck_addon_basis_documents_kind'),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], name='fk_addon_basis_documents_created_by_users'),
    sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_addon_basis_documents_tenant_id_tenants'),
    sa.ForeignKeyConstraint(['withdrawn_by'], ['users.id'], name='fk_addon_basis_documents_withdrawn_by_users'),
    sa.ForeignKeyConstraint(['work_order_id', 'tenant_id'], ['work_orders.id', 'work_orders.tenant_id'], name='fk_addon_basis_documents_work_order_same_tenant'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('id', 'tenant_id', name='uq_addon_basis_documents_id_tenant'),
    sa.UniqueConstraint('tenant_id', 'system', 'kind', 'reference', name='uq_addon_basis_documents_reference')
    )
    op.create_index('ix_addon_basis_documents_order', 'addon_basis_documents', ['work_order_id'], unique=False)
    op.create_table('addon_order_kits',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('tenant_id', sa.UUID(), nullable=False),
    sa.Column('work_order_id', sa.UUID(), nullable=False),
    sa.Column('kit_id', sa.UUID(), nullable=False),
    sa.Column('contents', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('created_by', sa.UUID(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], name='fk_addon_order_kits_created_by_users'),
    sa.ForeignKeyConstraint(['kit_id', 'tenant_id'], ['addon_kits.id', 'addon_kits.tenant_id'], name='fk_addon_order_kits_kit_same_tenant'),
    sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_addon_order_kits_tenant_id_tenants'),
    sa.ForeignKeyConstraint(['work_order_id', 'tenant_id'], ['work_orders.id', 'work_orders.tenant_id'], name='fk_addon_order_kits_work_order_same_tenant'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('work_order_id', 'kit_id', name='uq_addon_order_kits_kit')
    )
    op.create_table('addon_payers',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('tenant_id', sa.UUID(), nullable=False),
    sa.Column('work_order_id', sa.UUID(), nullable=False),
    sa.Column('scope', sa.String(length=10), nullable=False),
    sa.Column('payer', sa.String(length=10), nullable=False),
    sa.Column('percent', sa.Numeric(precision=5, scale=2), nullable=False),
    sa.Column('rule', sa.String(length=300), nullable=False),
    sa.Column('created_by', sa.UUID(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.CheckConstraint("btrim(rule) <> ''", name='ck_addon_payers_rule'),
    sa.CheckConstraint("payer IN ('customer', 'warranty', 'agreement', 'internal')", name='ck_addon_payers_payer'),
    sa.CheckConstraint("scope IN ('labor', 'external', 'travel', 'material')", name='ck_addon_payers_scope'),
    sa.CheckConstraint('percent > 0 AND percent <= 100', name='ck_addon_payers_percent'),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], name='fk_addon_payers_created_by_users'),
    sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_addon_payers_tenant_id_tenants'),
    sa.ForeignKeyConstraint(['work_order_id', 'tenant_id'], ['work_orders.id', 'work_orders.tenant_id'], name='fk_addon_payers_work_order_same_tenant'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('work_order_id', 'scope', 'payer', name='uq_addon_payers_scope_payer')
    )
    op.create_table('addon_questions',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('tenant_id', sa.UUID(), nullable=False),
    sa.Column('work_order_id', sa.UUID(), nullable=False),
    sa.Column('part_id', sa.UUID(), nullable=True),
    sa.Column('question', sa.Text(), nullable=False),
    sa.Column('asked_to', sa.UUID(), nullable=True),
    sa.Column('asked_by', sa.UUID(), nullable=False),
    sa.Column('asked_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('answer', sa.String(length=20), nullable=True),
    sa.Column('quantity', sa.Numeric(precision=12, scale=3), nullable=True),
    sa.Column('comment', sa.Text(), nullable=True),
    sa.Column('answered_by', sa.UUID(), nullable=True),
    sa.Column('answered_at', sa.DateTime(timezone=True), nullable=True),
    sa.CheckConstraint("answer IS NULL OR answer IN ('used', 'not_used', 'customer_supplied', 'other_order', 'unsure')", name='ck_addon_questions_answer'),
    sa.CheckConstraint("btrim(question) <> ''", name='ck_addon_questions_question'),
    sa.CheckConstraint('(answer IS NULL) = (answered_at IS NULL)', name='ck_addon_questions_answered'),
    sa.ForeignKeyConstraint(['answered_by'], ['users.id'], name='fk_addon_questions_answered_by_users'),
    sa.ForeignKeyConstraint(['asked_by'], ['users.id'], name='fk_addon_questions_asked_by_users'),
    sa.ForeignKeyConstraint(['asked_to'], ['users.id'], name='fk_addon_questions_asked_to_users'),
    sa.ForeignKeyConstraint(['part_id', 'tenant_id'], ['parts.id', 'parts.tenant_id'], name='fk_addon_questions_part_same_tenant'),
    sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_addon_questions_tenant_id_tenants'),
    sa.ForeignKeyConstraint(['work_order_id', 'tenant_id'], ['work_orders.id', 'work_orders.tenant_id'], name='fk_addon_questions_work_order_same_tenant'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('id', 'tenant_id', name='uq_addon_questions_id_tenant')
    )
    op.create_index('ix_addon_questions_order', 'addon_questions', ['work_order_id'], unique=False)
    op.create_table('addon_quotes',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('tenant_id', sa.UUID(), nullable=False),
    sa.Column('work_order_id', sa.UUID(), nullable=False),
    sa.Column('version', sa.Integer(), nullable=False),
    sa.Column('status', sa.String(length=12), nullable=False),
    sa.Column('note', sa.Text(), nullable=True),
    sa.Column('vat_percent', sa.Numeric(precision=5, scale=2), nullable=False),
    sa.Column('created_by', sa.UUID(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('sent_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('decided_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('decided_name', sa.String(length=200), nullable=True),
    sa.Column('decided_how', sa.Text(), nullable=True),
    sa.Column('decided_by', sa.UUID(), nullable=True),
    sa.CheckConstraint("(status IN ('approved', 'rejected')) <= (decided_at IS NOT NULL)", name='ck_addon_quotes_decided'),
    sa.CheckConstraint("status IN ('draft', 'sent', 'approved', 'rejected', 'superseded')", name='ck_addon_quotes_status'),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], name='fk_addon_quotes_created_by_users'),
    sa.ForeignKeyConstraint(['decided_by'], ['users.id'], name='fk_addon_quotes_decided_by_users'),
    sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_addon_quotes_tenant_id_tenants'),
    sa.ForeignKeyConstraint(['work_order_id', 'tenant_id'], ['work_orders.id', 'work_orders.tenant_id'], name='fk_addon_quotes_work_order_same_tenant'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('id', 'tenant_id', name='uq_addon_quotes_id_tenant'),
    sa.UniqueConstraint('work_order_id', 'version', name='uq_addon_quotes_version')
    )
    op.create_table('addon_warranty_claims',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('tenant_id', sa.UUID(), nullable=False),
    sa.Column('work_order_id', sa.UUID(), nullable=False),
    sa.Column('supplier', sa.String(length=200), nullable=False),
    sa.Column('reference', sa.String(length=100), nullable=True),
    sa.Column('grounds', sa.Text(), nullable=False),
    sa.Column('status', sa.String(length=20), nullable=False),
    sa.Column('requested_amount', sa.Numeric(precision=12, scale=2), nullable=False),
    sa.Column('approved_amount', sa.Numeric(precision=12, scale=2), nullable=True),
    sa.Column('created_by', sa.UUID(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.CheckConstraint("btrim(supplier) <> '' AND btrim(grounds) <> ''", name='ck_addon_warranty_claims_texts'),
    sa.CheckConstraint("status IN ('draft', 'sent', 'approved', 'partly_approved', 'rejected', 'closed')", name='ck_addon_warranty_claims_status'),
    sa.CheckConstraint('approved_amount IS NULL OR (approved_amount >= 0 AND approved_amount <= requested_amount)', name='ck_addon_warranty_claims_approved'),
    sa.CheckConstraint('requested_amount > 0', name='ck_addon_warranty_claims_requested'),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], name='fk_addon_warranty_claims_created_by_users'),
    sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_addon_warranty_claims_tenant_id_tenants'),
    sa.ForeignKeyConstraint(['work_order_id', 'tenant_id'], ['work_orders.id', 'work_orders.tenant_id'], name='fk_addon_warranty_claims_work_order_same_tenant'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('id', 'tenant_id', name='uq_addon_warranty_claims_id_tenant')
    )
    op.create_index('ix_addon_warranty_claims_order', 'addon_warranty_claims', ['work_order_id'], unique=False)
    op.create_table('addon_basis_document_lines',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('tenant_id', sa.UUID(), nullable=False),
    sa.Column('document_id', sa.UUID(), nullable=False),
    sa.Column('part_id', sa.UUID(), nullable=False),
    sa.Column('quantity', sa.Numeric(precision=12, scale=3), nullable=False),
    sa.Column('unit', sa.String(length=10), nullable=False),
    sa.CheckConstraint('quantity > 0', name='ck_addon_basis_document_lines_quantity'),
    sa.ForeignKeyConstraint(['document_id', 'tenant_id'], ['addon_basis_documents.id', 'addon_basis_documents.tenant_id'], name='fk_addon_basis_document_lines_document_same_tenant'),
    sa.ForeignKeyConstraint(['part_id', 'tenant_id'], ['parts.id', 'parts.tenant_id'], name='fk_addon_basis_document_lines_part_same_tenant'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index('ix_addon_basis_document_lines_document', 'addon_basis_document_lines', ['document_id'], unique=False)
    op.create_table('addon_quote_lines',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('tenant_id', sa.UUID(), nullable=False),
    sa.Column('quote_id', sa.UUID(), nullable=False),
    sa.Column('position', sa.Integer(), nullable=False),
    sa.Column('kind', sa.String(length=10), nullable=False),
    sa.Column('part_id', sa.UUID(), nullable=True),
    sa.Column('replaces_part_id', sa.UUID(), nullable=True),
    sa.Column('description', sa.String(length=300), nullable=False),
    sa.Column('quantity', sa.Numeric(precision=12, scale=3), nullable=False),
    sa.Column('unit', sa.String(length=10), nullable=False),
    sa.Column('unit_price', sa.Numeric(precision=10, scale=2), nullable=False),
    sa.Column('amount', sa.Numeric(precision=12, scale=2), nullable=False),
    sa.CheckConstraint("(kind = 'part') = (part_id IS NOT NULL)", name='ck_addon_quote_lines_part'),
    sa.CheckConstraint("kind IN ('labor', 'part', 'other')", name='ck_addon_quote_lines_kind'),
    sa.CheckConstraint('quantity > 0 AND unit_price >= 0', name='ck_addon_quote_lines_amounts'),
    sa.ForeignKeyConstraint(['part_id', 'tenant_id'], ['parts.id', 'parts.tenant_id'], name='fk_addon_quote_lines_part_same_tenant'),
    sa.ForeignKeyConstraint(['quote_id', 'tenant_id'], ['addon_quotes.id', 'addon_quotes.tenant_id'], name='fk_addon_quote_lines_quote_same_tenant'),
    sa.ForeignKeyConstraint(['replaces_part_id', 'tenant_id'], ['parts.id', 'parts.tenant_id'], name='fk_addon_quote_lines_replaces_same_tenant'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index('ix_addon_quote_lines_quote', 'addon_quote_lines', ['quote_id', 'position'], unique=False)
    op.create_table('addon_return_links',
    sa.Column('return_id', sa.UUID(), nullable=False),
    sa.Column('withdrawal_id', sa.UUID(), nullable=False),
    sa.Column('tenant_id', sa.UUID(), nullable=False),
    sa.Column('quantity', sa.Numeric(precision=12, scale=3), nullable=False),
    sa.Column('reason', sa.Text(), nullable=False),
    sa.CheckConstraint('quantity > 0', name='ck_addon_return_links_quantity'),
    sa.ForeignKeyConstraint(['return_id', 'tenant_id'], ['part_returns.id', 'part_returns.tenant_id'], name='fk_addon_return_links_return_same_tenant'),
    sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_addon_return_links_tenant_id_tenants'),
    sa.ForeignKeyConstraint(['withdrawal_id', 'tenant_id'], ['part_withdrawals.id', 'part_withdrawals.tenant_id'], name='fk_addon_return_links_withdrawal_same_tenant'),
    sa.PrimaryKeyConstraint('return_id')
    )
    op.create_index('ix_addon_return_links_withdrawal', 'addon_return_links', ['withdrawal_id'], unique=False)
    op.create_table('addon_warranty_events',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('tenant_id', sa.UUID(), nullable=False),
    sa.Column('claim_id', sa.UUID(), nullable=False),
    sa.Column('kind', sa.String(length=20), nullable=False),
    sa.Column('amount', sa.Numeric(precision=12, scale=2), nullable=True),
    sa.Column('comment', sa.Text(), nullable=True),
    sa.Column('created_by', sa.UUID(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.CheckConstraint('amount IS NULL OR amount > 0', name='ck_addon_warranty_events_amount'),
    sa.ForeignKeyConstraint(['claim_id', 'tenant_id'], ['addon_warranty_claims.id', 'addon_warranty_claims.tenant_id'], name='fk_addon_warranty_events_claim_same_tenant'),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], name='fk_addon_warranty_events_created_by_users'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index('ix_addon_warranty_events_claim', 'addon_warranty_events', ['claim_id'], unique=False)


def downgrade() -> None:
    connection = op.get_bind()
    used = [table for table in TABLES
            if connection.execute(sa.text(f'SELECT EXISTS (SELECT 1 FROM {table})')).scalar()]
    if used:
        raise RuntimeError(f"There is something stored in {', '.join(used)}; nothing was changed.")
    for table in TABLES:
        op.drop_table(table)
