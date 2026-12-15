"""add company details: the seller on service reports and invoice bases

Changed: workshop_settings gets company_details (JSONB, nullable): the
company's legal name, org.nr, VAT number, F-skatt, address, phone, e-mail,
bankgiro and payment terms. NULL means not given; the PDFs then show
"[FYLL I: ...]" placeholders. Existing rows are not changed.

Preflight: aborts without changes if the column already exists.

Downgrade: **permanently deletes every company's saved details**.

Revision ID: c3d8f1a7e5b2
Revises: b7c4e2a9d1f6
Create Date: 2026-12-15 03:10:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'c3d8f1a7e5b2'
down_revision: Union[str, Sequence[str], None] = 'b7c4e2a9d1f6'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    columns = {column['name'] for column in sa.inspect(op.get_bind()).get_columns('workshop_settings')}
    if 'company_details' in columns:
        raise RuntimeError("Preflight failed: workshop_settings.company_details already exists. Nothing was changed.")
    op.add_column('workshop_settings',
                  sa.Column('company_details', postgresql.JSONB(astext_type=sa.Text()), nullable=True))


def downgrade() -> None:
    op.drop_column('workshop_settings', 'company_details')
