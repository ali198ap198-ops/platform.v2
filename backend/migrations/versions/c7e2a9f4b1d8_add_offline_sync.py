"""add offline sync: idempotency keys for every write, and concurrent work texts

New tables:
- idempotency_records: every change made with an Idempotency-Key header,
  per user and key, with a hash of the request and the answer it got, so
  that a change sent again (the phone's sync queue, a retry after a lost
  answer) is made once and answered the same. Kept for 30 days.
- work_order_text_versions: a work text that lost to a concurrent one
  (two people, or a phone that was offline): the later edit wins and the
  other is kept here.

Changed tables:
- work_orders: work_text_edited_at and work_text_edited_by, when and by
  whom the work text was written. Existing orders get no time and no
  author; a later edit wins over them.

Existing data is not changed otherwise.

Preflight: aborts without changes if idempotency_records or
work_order_text_versions already exists, or if work_orders already has a
work_text_edited_at column.

Downgrade: **permanently deletes the recorded idempotency keys (a change
sent again after the downgrade is made again), every kept text version,
and when and by whom each work text was written.** The work texts
themselves stay.

Revision ID: c7e2a9f4b1d8
Revises: a6d1f3b8c2e9
Create Date: 2026-12-06 12:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = 'c7e2a9f4b1d8'
down_revision: Union[str, Sequence[str], None] = 'a6d1f3b8c2e9'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# Written out here, not imported, so the migration never changes with the code.
TEXT_VERSION_REASONS = ('replaced', 'older_edit')


def _in(column: str, values: tuple[str, ...]) -> str:
    return "{} IN ({})".format(column, ", ".join(f"'{value}'" for value in values))


def _uuid(name: str, nullable: bool = False) -> sa.Column:
    return sa.Column(name, postgresql.UUID(as_uuid=True), nullable=nullable)


def _timestamp(name: str, nullable: bool = False) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=nullable)


def _preflight(bind) -> None:
    inspector = sa.inspect(bind)
    for table in ('idempotency_records', 'work_order_text_versions'):
        if inspector.has_table(table):
            raise RuntimeError(f"Preflight failed: {table} already exists. Nothing was changed.")
    if any(column['name'] == 'work_text_edited_at' for column in inspector.get_columns('work_orders')):
        raise RuntimeError("Preflight failed: work_orders.work_text_edited_at already exists. Nothing was changed.")


def upgrade() -> None:
    _preflight(op.get_bind())

    op.create_table(
        'idempotency_records',
        _uuid('id'),
        _uuid('user_id'),
        _uuid('tenant_id', nullable=True),
        _uuid('key'),
        sa.Column('method', sa.String(8), nullable=False),
        sa.Column('path', sa.String(500), nullable=False),
        sa.Column('request_hash', sa.String(64), nullable=False),
        _timestamp('created_at'),
        sa.Column('status_code', sa.Integer(), nullable=True),
        sa.Column('response_body', sa.LargeBinary(), nullable=True),
        sa.Column('response_media_type', sa.String(100), nullable=True),
        _timestamp('completed_at', nullable=True),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('user_id', 'key', name='uq_idempotency_records_user_key'),
        sa.ForeignKeyConstraint(
            ['user_id'], ['users.id'], name='fk_idempotency_records_user_id_users', ondelete='CASCADE',
        ),
        sa.ForeignKeyConstraint(
            ['tenant_id'], ['tenants.id'], name='fk_idempotency_records_tenant_id_tenants', ondelete='CASCADE',
        ),
    )
    op.create_index('ix_idempotency_records_created_at', 'idempotency_records', ['created_at'])

    op.add_column('work_orders', _timestamp('work_text_edited_at', nullable=True))
    op.add_column('work_orders', _uuid('work_text_edited_by', nullable=True))
    op.create_foreign_key(
        'fk_work_orders_work_text_edited_by_users', 'work_orders', 'users', ['work_text_edited_by'], ['id'],
    )

    op.create_table(
        'work_order_text_versions',
        _uuid('id'),
        _uuid('tenant_id'),
        _uuid('work_order_id'),
        sa.Column('text', sa.Text(), nullable=False),
        sa.Column('reason', sa.String(20), nullable=False),
        _uuid('written_by', nullable=True),
        _timestamp('written_at', nullable=True),
        _timestamp('saved_at'),
        sa.PrimaryKeyConstraint('id'),
        sa.ForeignKeyConstraint(
            ['tenant_id'], ['tenants.id'], name='fk_work_order_text_versions_tenant_id_tenants',
        ),
        sa.ForeignKeyConstraint(
            ['work_order_id', 'tenant_id'], ['work_orders.id', 'work_orders.tenant_id'],
            name='fk_work_order_text_versions_work_order_same_tenant',
        ),
        sa.ForeignKeyConstraint(
            ['written_by'], ['users.id'], name='fk_work_order_text_versions_written_by_users',
        ),
        sa.CheckConstraint(_in('reason', TEXT_VERSION_REASONS), name='ck_work_order_text_versions_reason'),
    )
    op.create_index('ix_work_order_text_versions_work_order', 'work_order_text_versions', ['work_order_id'])


def downgrade() -> None:
    op.drop_index('ix_work_order_text_versions_work_order', table_name='work_order_text_versions')
    op.drop_table('work_order_text_versions')
    op.drop_constraint('fk_work_orders_work_text_edited_by_users', 'work_orders', type_='foreignkey')
    op.drop_column('work_orders', 'work_text_edited_by')
    op.drop_column('work_orders', 'work_text_edited_at')
    op.drop_index('ix_idempotency_records_created_at', table_name='idempotency_records')
    op.drop_table('idempotency_records')
