"""add contact requests: forms sent from the public website

New table:
- contact_requests: a demo request, a company registration or a question
  sent from havra.se, with status new/done and a note. Not tenant data.
  The sender's IP address is kept for a day, only to limit how many
  requests one address sends.

Existing tables are not changed.

Preflight: aborts without changes if contact_requests already exists.

Downgrade: **permanently deletes every request sent from the website**.

Revision ID: 558f30400d5f
Revises: a43507b2f531
Create Date: 2026-12-11 01:11:53.787447

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = '558f30400d5f'
down_revision: Union[str, Sequence[str], None] = 'a43507b2f531'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    if sa.inspect(op.get_bind()).has_table('contact_requests'):
        raise RuntimeError("Preflight failed: contact_requests already exists. Nothing was changed.")

    op.create_table('contact_requests',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('kind', sa.String(length=16), nullable=False),
    sa.Column('company', sa.String(length=200), nullable=True),
    sa.Column('name', sa.String(length=200), nullable=False),
    sa.Column('email', sa.String(length=255), nullable=False),
    sa.Column('phone', sa.String(length=50), nullable=True),
    sa.Column('message', sa.Text(), nullable=True),
    sa.Column('details', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('ip_address', sa.String(length=45), nullable=True),
    sa.Column('status', sa.String(length=16), server_default='new', nullable=False),
    sa.Column('handled_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('handled_by', sa.UUID(), nullable=True),
    sa.Column('note', sa.Text(), nullable=True),
    sa.CheckConstraint("kind IN ('demo', 'register', 'contact')", name='ck_contact_requests_kind'),
    sa.CheckConstraint("status IN ('new', 'done')", name='ck_contact_requests_status'),
    sa.ForeignKeyConstraint(['handled_by'], ['users.id'], name='fk_contact_requests_handled_by_users'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index('ix_contact_requests_created_at', 'contact_requests', ['created_at'], unique=False)
    op.create_index('ix_contact_requests_ip_created_at', 'contact_requests', ['ip_address', 'created_at'], unique=False)


def downgrade() -> None:
    op.drop_index('ix_contact_requests_ip_created_at', table_name='contact_requests')
    op.drop_index('ix_contact_requests_created_at', table_name='contact_requests')
    op.drop_table('contact_requests')
