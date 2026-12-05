"""add field service: work sessions, travel and call-outs, photos, priority and planned date

New tables:
- work_sessions: one stretch of work on a work order, from start to pause
  or completion, by one user. A running session has no end; a user has at
  most one running session and a work order at most one. The time worked
  is the sum of the sessions.
- work_order_charges: travel time (hours), call-outs and mileage
  (kilometres) registered on a work order besides the clock.
- work_order_photos: photos taken on a job (damage, nameplate, finished
  work, other), linked to the work order and to its machine. The files
  live under STORAGE_DIR/work-order-photos/<tenant id>/.

Changed tables:
- work_orders: priority (low, normal, high, urgent; existing orders get
  normal) and planned_date. timer_started_at and worked_seconds are
  replaced by work sessions:
  - the time already worked on an order becomes one session without user
    or start ("before sessions were recorded");
  - a running clock becomes a running session of the order's assignee.

Preflight: aborts without changes if work_sessions already exists, if a
running clock has no assignee, or if one user has clocks running on more
than one work order.

Downgrade puts the time worked back on the work order (the sum of the
finished sessions, and the start of a running one). **Who worked when,
travel, call-outs, mileage, photo records, priorities and planned dates
are lost**; photo files stay on disk.

Revision ID: e5c3a9d7b1f4
Revises: d4e8a2c6f1b3
Create Date: 2026-12-05 20:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = 'e5c3a9d7b1f4'
down_revision: Union[str, Sequence[str], None] = 'd4e8a2c6f1b3'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# Written out here, not imported, so the migration never changes with the code.
PRIORITIES = ('low', 'normal', 'high', 'urgent')
CHARGE_KINDS = ('travel_time', 'callout', 'mileage')
PHOTO_KINDS = ('damage', 'nameplate', 'finished', 'other')
RUNNING = "started_at IS NOT NULL AND ended_at IS NULL"


def _in(column: str, values: tuple[str, ...]) -> str:
    return "{} IN ({})".format(column, ", ".join(f"'{value}'" for value in values))


def _preflight(bind) -> None:
    if sa.inspect(bind).has_table('work_sessions'):
        raise RuntimeError("Preflight failed: work_sessions already exists. Nothing was changed.")
    unassigned = bind.execute(sa.text(
        "SELECT count(*) FROM work_orders WHERE timer_started_at IS NOT NULL AND assigned_to IS NULL"
    )).scalar()
    if unassigned:
        raise RuntimeError(
            f"Preflight failed: {unassigned} work orders have a running clock and no assignee. "
            "Pause them or assign them first. Nothing was changed."
        )
    doubled = bind.execute(sa.text(
        "SELECT count(*) FROM (SELECT assigned_to FROM work_orders WHERE timer_started_at IS NOT NULL"
        " GROUP BY tenant_id, assigned_to HAVING count(*) > 1) AS users"
    )).scalar()
    if doubled:
        raise RuntimeError(
            f"Preflight failed: {doubled} users have clocks running on more than one work order. "
            "Pause all but one first. Nothing was changed."
        )


def upgrade() -> None:
    bind = op.get_bind()
    _preflight(bind)

    op.add_column('work_orders', sa.Column(
        'priority', sa.String(length=10), server_default='normal', nullable=False,
    ))
    op.add_column('work_orders', sa.Column('planned_date', sa.Date(), nullable=True))
    op.create_check_constraint('ck_work_orders_priority', 'work_orders', _in('priority', PRIORITIES))

    op.create_table(
        'work_sessions',
        sa.Column('id', sa.UUID(), nullable=False),
        sa.Column('tenant_id', sa.UUID(), nullable=False),
        sa.Column('work_order_id', sa.UUID(), nullable=False),
        sa.Column('user_id', sa.UUID(), nullable=True),
        sa.Column('started_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('ended_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('seconds', sa.Integer(), server_default='0', nullable=False),
        sa.CheckConstraint('seconds >= 0', name='ck_work_sessions_seconds'),
        sa.CheckConstraint('(started_at IS NULL) = (user_id IS NULL)', name='ck_work_sessions_recorded'),
        sa.CheckConstraint(
            'started_at IS NOT NULL OR (ended_at IS NULL AND seconds > 0)',
            name='ck_work_sessions_before_recording',
        ),
        sa.CheckConstraint(
            'ended_at IS NULL OR (started_at IS NOT NULL AND ended_at >= started_at)',
            name='ck_work_sessions_order',
        ),
        sa.CheckConstraint(
            'started_at IS NULL OR ended_at IS NOT NULL OR seconds = 0',
            name='ck_work_sessions_running',
        ),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_work_sessions_tenant_id_tenants'),
        sa.ForeignKeyConstraint(['user_id'], ['users.id'], name='fk_work_sessions_user_id_users'),
        sa.ForeignKeyConstraint(
            ['work_order_id', 'tenant_id'], ['work_orders.id', 'work_orders.tenant_id'],
            name='fk_work_sessions_work_order_same_tenant',
        ),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_work_sessions_work_order', 'work_sessions', ['work_order_id'])
    op.create_index(
        'uq_work_sessions_running_work_order', 'work_sessions', ['work_order_id'],
        unique=True, postgresql_where=sa.text(RUNNING),
    )
    op.create_index(
        'uq_work_sessions_running_user', 'work_sessions', ['tenant_id', 'user_id'],
        unique=True, postgresql_where=sa.text(RUNNING),
    )

    op.create_table(
        'work_order_charges',
        sa.Column('id', sa.UUID(), nullable=False),
        sa.Column('tenant_id', sa.UUID(), nullable=False),
        sa.Column('work_order_id', sa.UUID(), nullable=False),
        sa.Column('kind', sa.String(length=20), nullable=False),
        sa.Column('quantity', sa.Numeric(precision=8, scale=2), nullable=False),
        sa.Column('note', sa.Text(), nullable=True),
        sa.Column('user_id', sa.UUID(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(_in('kind', CHARGE_KINDS), name='ck_work_order_charges_kind'),
        sa.CheckConstraint('quantity > 0', name='ck_work_order_charges_quantity'),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_work_order_charges_tenant_id_tenants'),
        sa.ForeignKeyConstraint(['user_id'], ['users.id'], name='fk_work_order_charges_user_id_users'),
        sa.ForeignKeyConstraint(
            ['work_order_id', 'tenant_id'], ['work_orders.id', 'work_orders.tenant_id'],
            name='fk_work_order_charges_work_order_same_tenant',
        ),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_work_order_charges_work_order', 'work_order_charges', ['work_order_id'])

    op.create_table(
        'work_order_photos',
        sa.Column('id', sa.UUID(), nullable=False),
        sa.Column('tenant_id', sa.UUID(), nullable=False),
        sa.Column('work_order_id', sa.UUID(), nullable=False),
        sa.Column('machine_id', sa.UUID(), nullable=True),
        sa.Column('kind', sa.String(length=20), nullable=False),
        sa.Column('caption', sa.Text(), nullable=True),
        sa.Column('file_name', sa.String(length=100), nullable=False),
        sa.Column('width', sa.Integer(), nullable=False),
        sa.Column('height', sa.Integer(), nullable=False),
        sa.Column('user_id', sa.UUID(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(_in('kind', PHOTO_KINDS), name='ck_work_order_photos_kind'),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_work_order_photos_tenant_id_tenants'),
        sa.ForeignKeyConstraint(['user_id'], ['users.id'], name='fk_work_order_photos_user_id_users'),
        sa.ForeignKeyConstraint(
            ['work_order_id', 'tenant_id'], ['work_orders.id', 'work_orders.tenant_id'],
            name='fk_work_order_photos_work_order_same_tenant',
        ),
        sa.ForeignKeyConstraint(
            ['machine_id', 'tenant_id'], ['machines.id', 'machines.tenant_id'],
            name='fk_work_order_photos_machine_same_tenant',
        ),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('tenant_id', 'file_name', name='uq_work_order_photos_file'),
    )
    op.create_index('ix_work_order_photos_work_order', 'work_order_photos', ['work_order_id'])
    op.create_index('ix_work_order_photos_machine', 'work_order_photos', ['machine_id'])

    # The time worked so far: one session before sessions were recorded,
    # and a running session for a running clock.
    op.execute("""
        INSERT INTO work_sessions (id, tenant_id, work_order_id, user_id, started_at, ended_at, seconds)
        SELECT gen_random_uuid(), tenant_id, id, NULL, NULL, NULL, worked_seconds
          FROM work_orders
         WHERE worked_seconds > 0
    """)
    op.execute("""
        INSERT INTO work_sessions (id, tenant_id, work_order_id, user_id, started_at, ended_at, seconds)
        SELECT gen_random_uuid(), tenant_id, id, assigned_to, timer_started_at, NULL, 0
          FROM work_orders
         WHERE timer_started_at IS NOT NULL
    """)

    op.drop_constraint('ck_work_orders_worked_seconds_nonnegative', 'work_orders', type_='check')
    op.drop_column('work_orders', 'timer_started_at')
    op.drop_column('work_orders', 'worked_seconds')


def downgrade() -> None:
    op.add_column('work_orders', sa.Column(
        'timer_started_at', postgresql.TIMESTAMP(timezone=True), nullable=True,
    ))
    op.add_column('work_orders', sa.Column(
        'worked_seconds', sa.Integer(), server_default='0', nullable=False,
    ))
    op.create_check_constraint(
        'ck_work_orders_worked_seconds_nonnegative', 'work_orders', 'worked_seconds >= 0',
    )
    op.execute(f"""
        UPDATE work_orders w
           SET worked_seconds = COALESCE((
                   SELECT sum(s.seconds) FROM work_sessions s
                    WHERE s.work_order_id = w.id AND NOT ({RUNNING})
               ), 0),
               timer_started_at = (
                   SELECT s.started_at FROM work_sessions s
                    WHERE s.work_order_id = w.id AND {RUNNING}
               )
    """)

    op.drop_index('ix_work_order_photos_machine', table_name='work_order_photos')
    op.drop_index('ix_work_order_photos_work_order', table_name='work_order_photos')
    op.drop_table('work_order_photos')
    op.drop_index('ix_work_order_charges_work_order', table_name='work_order_charges')
    op.drop_table('work_order_charges')
    op.drop_index('uq_work_sessions_running_user', table_name='work_sessions')
    op.drop_index('uq_work_sessions_running_work_order', table_name='work_sessions')
    op.drop_index('ix_work_sessions_work_order', table_name='work_sessions')
    op.drop_table('work_sessions')

    op.drop_constraint('ck_work_orders_priority', 'work_orders', type_='check')
    op.drop_column('work_orders', 'planned_date')
    op.drop_column('work_orders', 'priority')
