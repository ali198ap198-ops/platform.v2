"""add part register fields, barcodes and decimal quantities

parts gets:
- unit (text, default 'st') and whole_units (default true): parts sold by
  the litre, metre or kilogram set whole_units to false;
- purchase_price (NULL: not known) and min_level (NULL: no minimum);
- image_file: the file name of the part's image, NULL without one.

part_barcodes: any number of barcodes per part, each with its symbology,
the package it is printed on and the number of units one scan means
(factor). A code is unique per tenant.

Every quantity column becomes numeric(12, 3), so litres and metres can be
taken with up to three decimals: parts.stock_quantity,
part_withdrawals.quantity and .shortfall, part_returns.quantity,
stock_receipts.quantity, reconciliations.expected_quantity and
.actual_quantity. Existing whole numbers are kept exactly.

Preflight: aborts without changes if part_barcodes already exists.

Downgrade refuses, without changes, while any quantity has decimals (the
old integer columns cannot hold them). Otherwise it turns the quantities
back into integers and drops part_barcodes and the new parts columns:
**barcodes, units, purchase prices, minimum levels and the link to part
images are lost** (the image files stay in STORAGE_DIR/part-images).

Revision ID: 8c1d5a7e3f20
Revises: 6b3e0f2c9a71
Create Date: 2026-12-05 15:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = '8c1d5a7e3f20'
down_revision: Union[str, Sequence[str], None] = '6b3e0f2c9a71'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# Written out here, not imported, so the migration never changes with the code.
QUANTITY_COLUMNS = (
    ('parts', 'stock_quantity'),
    ('part_withdrawals', 'quantity'),
    ('part_withdrawals', 'shortfall'),
    ('part_returns', 'quantity'),
    ('stock_receipts', 'quantity'),
    ('reconciliations', 'expected_quantity'),
    ('reconciliations', 'actual_quantity'),
)
SYMBOLOGIES = ('ean13', 'ean8', 'upca', 'code128', 'code39', 'qr', 'datamatrix', 'other')
# The same class as app/workshop/part_number_rules.py FORBIDDEN_POSTGRES_CLASS
# at the time of this migration (checked by a test).
FORBIDDEN_POSTGRES_CLASS = (
    r"[\u0001-\u001F\u007F-\u00A0\u00AD\u0600-\u0605\u061C\u06DD"
    r"\u070F\u0890-\u0891\u08E2\u1680\u180E\u2000-\u200F\u2028-"
    r"\u202F\u205F-\u2064\u2066-\u206F\u3000\uFEFF\uFFF9-\uFFFB"
    r"\U000110BD\U000110CD\U00013430-\U0001343F\U0001BCA0-\U0001BCA3"
    r"\U0001D173-\U0001D17A\U000E0001\U000E0020-\U000E007F]"
)


def upgrade() -> None:
    bind = op.get_bind()

    if 'part_barcodes' in sa.inspect(bind).get_table_names():
        raise RuntimeError("Preflight failed: table part_barcodes already exists. Nothing was changed.")

    for table, column in QUANTITY_COLUMNS:
        op.alter_column(
            table, column,
            type_=sa.Numeric(12, 3),
            existing_type=sa.Integer(),
            postgresql_using=f'{column}::numeric(12, 3)',
        )

    op.add_column('parts', sa.Column('unit', sa.String(length=10), server_default='st', nullable=False))
    op.add_column('parts', sa.Column('whole_units', sa.Boolean(), server_default='true', nullable=False))
    op.add_column('parts', sa.Column('purchase_price', sa.Numeric(10, 2), nullable=True))
    op.add_column('parts', sa.Column('min_level', sa.Numeric(12, 3), nullable=True))
    op.add_column('parts', sa.Column('image_file', sa.String(length=100), nullable=True))
    op.create_check_constraint(
        'ck_parts_purchase_price_nonnegative', 'parts', 'purchase_price IS NULL OR purchase_price >= 0',
    )
    op.create_check_constraint('ck_parts_min_level_nonnegative', 'parts', 'min_level IS NULL OR min_level >= 0')
    op.create_check_constraint('ck_parts_unit_trimmed', 'parts', "unit <> '' AND unit = btrim(unit)")

    op.create_table(
        'part_barcodes',
        sa.Column('id', sa.UUID(), nullable=False),
        sa.Column('tenant_id', sa.UUID(), nullable=False),
        sa.Column('part_id', sa.UUID(), nullable=False),
        sa.Column('code', sa.String(length=100), nullable=False),
        sa.Column(
            'normalized_code', sa.String(length=100),
            sa.Computed('upper(btrim(code))', persisted=True), nullable=False,
        ),
        sa.Column('symbology', sa.String(length=20), nullable=False),
        sa.Column('package', sa.String(length=30), nullable=True),
        sa.Column('factor', sa.Numeric(12, 3), server_default='1', nullable=False),
        sa.Column('created_by', sa.UUID(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            'symbology IN ({})'.format(', '.join(f"'{name}'" for name in SYMBOLOGIES)),
            name='ck_part_barcodes_symbology',
        ),
        sa.CheckConstraint("code <> '' AND code = btrim(code)", name='ck_part_barcodes_code_trimmed'),
        sa.CheckConstraint(f"code !~ '{FORBIDDEN_POSTGRES_CLASS}'", name='ck_part_barcodes_allowed_characters'),
        sa.CheckConstraint(
            "package IS NULL OR (package <> '' AND package = btrim(package))",
            name='ck_part_barcodes_package_trimmed',
        ),
        sa.CheckConstraint('factor > 0', name='ck_part_barcodes_factor_positive'),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_part_barcodes_tenant_id_tenants'),
        sa.ForeignKeyConstraint(
            ['part_id', 'tenant_id'], ['parts.id', 'parts.tenant_id'],
            name='fk_part_barcodes_part_same_tenant',
        ),
        sa.ForeignKeyConstraint(['created_by'], ['users.id'], name='fk_part_barcodes_created_by_users'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('uq_part_barcodes_tenant_code', 'part_barcodes', ['tenant_id', 'normalized_code'], unique=True)
    op.create_index('ix_part_barcodes_part_id', 'part_barcodes', ['part_id'])


def downgrade() -> None:
    bind = op.get_bind()

    with_decimals = [
        f'{table}.{column}'
        for table, column in QUANTITY_COLUMNS
        if bind.execute(sa.text(
            f'SELECT EXISTS (SELECT 1 FROM {table} WHERE {column} <> trunc({column}))'
        )).scalar()
    ]
    if with_decimals:
        raise RuntimeError(
            f"Downgrade refused: quantities with decimals in {', '.join(with_decimals)}. "
            "The earlier schema holds whole numbers only. Nothing was changed."
        )

    op.drop_index('ix_part_barcodes_part_id', table_name='part_barcodes')
    op.drop_index('uq_part_barcodes_tenant_code', table_name='part_barcodes')
    op.drop_table('part_barcodes')

    op.drop_constraint('ck_parts_unit_trimmed', 'parts', type_='check')
    op.drop_constraint('ck_parts_min_level_nonnegative', 'parts', type_='check')
    op.drop_constraint('ck_parts_purchase_price_nonnegative', 'parts', type_='check')
    op.drop_column('parts', 'image_file')
    op.drop_column('parts', 'min_level')
    op.drop_column('parts', 'purchase_price')
    op.drop_column('parts', 'whole_units')
    op.drop_column('parts', 'unit')

    for table, column in QUANTITY_COLUMNS:
        op.alter_column(
            table, column,
            type_=sa.Integer(),
            existing_type=sa.Numeric(12, 3),
            postgresql_using=f'{column}::integer',
        )
