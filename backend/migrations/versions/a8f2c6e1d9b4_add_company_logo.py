"""add company logo: the workshop's logo on its documents

Changed: workshop_settings gets logo_png (bytea, nullable), the company's
logo as a PNG of at most 600 x 600 pixels that the server wrote itself, and
logo_updated_at (timestamptz, nullable). The logo is printed at the top of
service reports and invoice bases and shown on the Företaget page. Kept in
the database, not on disk, so the daily database backup holds it. Existing
companies get NULL (no logo).

Preflight: aborts without changes if either column already exists.

Downgrade: **permanently deletes every company's logo**.

Revision ID: a8f2c6e1d9b4
Revises: d4e1a7c9b3f5
Create Date: 2026-12-20 18:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision: str = 'a8f2c6e1d9b4'
down_revision: Union[str, Sequence[str], None] = 'd4e1a7c9b3f5'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    columns = {column['name'] for column in sa.inspect(op.get_bind()).get_columns('workshop_settings')}
    if {'logo_png', 'logo_updated_at'} & columns:
        raise RuntimeError("Preflight failed: workshop_settings already has a logo column. Nothing was changed.")
    op.add_column('workshop_settings', sa.Column('logo_png', sa.LargeBinary(), nullable=True))
    op.add_column('workshop_settings', sa.Column('logo_updated_at', sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column('workshop_settings', 'logo_updated_at')
    op.drop_column('workshop_settings', 'logo_png')
