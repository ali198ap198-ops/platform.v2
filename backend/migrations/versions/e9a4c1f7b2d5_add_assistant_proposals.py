"""add assistant proposals: actions the assistant prepared, waiting for approval

New table:
- assistant_proposals: one action the business assistant prepared for a
  user (a targeted stock count, a work order draft, a new work text),
  with the preview the user saw and exactly what will be done. Status
  pending until the user approves it (executed, with what was created)
  or cancels it. Making a proposal changes no workshop data.

Existing tables are not changed.

Preflight: aborts without changes if the table already exists.

Downgrade: **permanently deletes all proposals**. What approved proposals
created stays, and so do their entries in the audit log.

Revision ID: e9a4c1f7b2d5
Revises: d3f8b1a6e4c2
Create Date: 2026-12-09 11:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = 'e9a4c1f7b2d5'
down_revision: Union[str, Sequence[str], None] = 'd3f8b1a6e4c2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# Written out here, not imported, so the migration never changes with the code.
PROPOSAL_KINDS = ('stock_count', 'work_order', 'work_text')
PROPOSAL_STATUSES = ('pending', 'executed', 'cancelled')


def _in(column: str, values: tuple[str, ...]) -> str:
    return "{} IN ({})".format(column, ", ".join(f"'{value}'" for value in values))


def _uuid(name: str, nullable: bool = False) -> sa.Column:
    return sa.Column(name, postgresql.UUID(as_uuid=True), nullable=nullable)


def _timestamp(name: str, nullable: bool = False) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=nullable)


def _json(name: str, nullable: bool = False) -> sa.Column:
    return sa.Column(name, postgresql.JSONB(astext_type=sa.Text()), nullable=nullable)


def upgrade() -> None:
    if sa.inspect(op.get_bind()).has_table('assistant_proposals'):
        raise RuntimeError("Preflight failed: assistant_proposals already exists. Nothing was changed.")

    op.create_table(
        'assistant_proposals',
        _uuid('id'),
        _uuid('tenant_id'),
        _uuid('user_id'),
        sa.Column('kind', sa.String(20), nullable=False),
        sa.Column('status', sa.String(10), nullable=False),
        sa.Column('title', sa.String(200), nullable=False),
        sa.Column('summary', sa.Text(), nullable=False),
        _json('preview'),
        _json('params'),
        _json('sources'),
        _timestamp('created_at'),
        _timestamp('expires_at'),
        _timestamp('executed_at', nullable=True),
        _timestamp('cancelled_at', nullable=True),
        _json('result', nullable=True),
        sa.PrimaryKeyConstraint('id'),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_assistant_proposals_tenant_id_tenants'),
        sa.ForeignKeyConstraint(['user_id'], ['users.id'], name='fk_assistant_proposals_user_id_users'),
        sa.CheckConstraint(_in('kind', PROPOSAL_KINDS), name='ck_assistant_proposals_kind'),
        sa.CheckConstraint(_in('status', PROPOSAL_STATUSES), name='ck_assistant_proposals_status'),
        sa.CheckConstraint("(status = 'executed') = (executed_at IS NOT NULL)",
                           name='ck_assistant_proposals_executed'),
    )
    op.create_index('ix_assistant_proposals_tenant_id_created_at', 'assistant_proposals',
                    ['tenant_id', 'created_at'])


def downgrade() -> None:
    op.drop_index('ix_assistant_proposals_tenant_id_created_at', table_name='assistant_proposals')
    op.drop_table('assistant_proposals')
