"""add feedback: problems, ideas and questions for the developer

New table:
- feedback: one message sent with "Skicka feedback" in the app, by any
  signed-in user, with the page, role, app version, browser and screen
  size it was sent from, an optional picture (a WebP file under
  STORAGE_DIR/feedback/), and whether it has been handled, when, by whom,
  with a note to the sender. tenant_id is NULL for a platform
  administrator's own feedback.

Existing tables are not changed.

Preflight: aborts without changes if the feedback table already exists.

Downgrade: **permanently deletes all feedback** (the picture files stay
on disk).

Revision ID: d3f8b1a6e4c2
Revises: c7e2a9f4b1d8
Create Date: 2026-12-07 12:30:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = 'd3f8b1a6e4c2'
down_revision: Union[str, Sequence[str], None] = 'c7e2a9f4b1d8'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# Written out here, not imported, so the migration never changes with the code.
FEEDBACK_KINDS = ('problem', 'idea', 'question')
FEEDBACK_STATUSES = ('new', 'done')


def _in(column: str, values: tuple[str, ...]) -> str:
    return "{} IN ({})".format(column, ", ".join(f"'{value}'" for value in values))


def _uuid(name: str, nullable: bool = False) -> sa.Column:
    return sa.Column(name, postgresql.UUID(as_uuid=True), nullable=nullable)


def _timestamp(name: str, nullable: bool = False) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=nullable)


def upgrade() -> None:
    if sa.inspect(op.get_bind()).has_table('feedback'):
        raise RuntimeError("Preflight failed: feedback already exists. Nothing was changed.")

    op.create_table(
        'feedback',
        _uuid('id'),
        _uuid('tenant_id', nullable=True),
        _uuid('user_id'),
        _timestamp('created_at'),
        sa.Column('kind', sa.String(16), nullable=False),
        sa.Column('message', sa.Text(), nullable=False),
        sa.Column('page', sa.String(300), nullable=True),
        sa.Column('role', sa.String(32), nullable=False),
        sa.Column('app_version', sa.String(64), nullable=True),
        sa.Column('user_agent', sa.String(500), nullable=True),
        sa.Column('screen', sa.String(32), nullable=True),
        sa.Column('image_file', sa.String(100), nullable=True),
        sa.Column('image_width', sa.Integer(), nullable=True),
        sa.Column('image_height', sa.Integer(), nullable=True),
        sa.Column('status', sa.String(16), nullable=False, server_default='new'),
        _timestamp('handled_at', nullable=True),
        _uuid('handled_by', nullable=True),
        sa.Column('note', sa.Text(), nullable=True),
        sa.PrimaryKeyConstraint('id'),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_feedback_tenant_id_tenants'),
        sa.ForeignKeyConstraint(['user_id'], ['users.id'], name='fk_feedback_user_id_users'),
        sa.ForeignKeyConstraint(['handled_by'], ['users.id'], name='fk_feedback_handled_by_users'),
        sa.CheckConstraint(_in('kind', FEEDBACK_KINDS), name='ck_feedback_kind'),
        sa.CheckConstraint(_in('status', FEEDBACK_STATUSES), name='ck_feedback_status'),
    )
    op.create_index('ix_feedback_tenant_id_created_at', 'feedback', ['tenant_id', 'created_at'])
    op.create_index('ix_feedback_created_at', 'feedback', ['created_at'])


def downgrade() -> None:
    op.drop_index('ix_feedback_created_at', table_name='feedback')
    op.drop_index('ix_feedback_tenant_id_created_at', table_name='feedback')
    op.drop_table('feedback')
