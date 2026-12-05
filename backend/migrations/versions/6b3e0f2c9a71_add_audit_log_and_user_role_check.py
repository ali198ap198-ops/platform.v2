"""add audit log and user role check

audit_log: one row per change to users, roles, passwords, prices, work
order hours, invoicing and stock count approvals, written in the same
transaction as the change. A trigger refuses UPDATE and DELETE, so the log
can only grow.

users.role gets the CHECK constraint ck_users_role with the six roles of
the application.

Preflight: aborts without changes if audit_log already exists or if a user
has a role outside the six.

Downgrade drops the trigger, its function, audit_log (**every audit entry
is lost**) and the CHECK constraint.

Revision ID: 6b3e0f2c9a71
Revises: 2d7a9c41e8b3
Create Date: 2026-12-05 13:30:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = '6b3e0f2c9a71'
down_revision: Union[str, Sequence[str], None] = '2d7a9c41e8b3'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# Written out here, not imported, so the migration never changes with the code.
ROLES = (
    'platform_admin', 'customer_admin', 'office', 'warehouse', 'technician', 'viewer',
)
ROLE_CHECK = "role IN ({})".format(", ".join(f"'{role}'" for role in ROLES))


def upgrade() -> None:
    bind = op.get_bind()

    if 'audit_log' in sa.inspect(bind).get_table_names():
        raise RuntimeError("Preflight failed: table audit_log already exists. Nothing was changed.")

    unknown = bind.execute(
        sa.text("SELECT DISTINCT role FROM users WHERE NOT (" + ROLE_CHECK + ") ORDER BY role")
    ).scalars().all()
    if unknown:
        raise RuntimeError(
            f"Preflight failed: users have unknown role(s) {unknown}. "
            "Give them one of the application's roles first. Nothing was changed."
        )

    op.create_check_constraint('ck_users_role', 'users', ROLE_CHECK)

    op.create_table(
        'audit_log',
        sa.Column('id', sa.UUID(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('tenant_id', sa.UUID(), nullable=True),
        sa.Column('actor_id', sa.UUID(), nullable=True),
        sa.Column('action', sa.String(length=64), nullable=False),
        sa.Column('entity_type', sa.String(length=32), nullable=False),
        sa.Column('entity_id', sa.UUID(), nullable=True),
        sa.Column(
            'details', postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"), nullable=False,
        ),
        sa.Column('request_id', sa.String(length=64), nullable=True),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], name='fk_audit_log_tenant_id_tenants'),
        sa.ForeignKeyConstraint(['actor_id'], ['users.id'], name='fk_audit_log_actor_id_users'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_audit_log_created_at', 'audit_log', ['created_at'])
    op.create_index('ix_audit_log_entity', 'audit_log', ['entity_type', 'entity_id'])
    op.create_index('ix_audit_log_tenant_id_created_at', 'audit_log', ['tenant_id', 'created_at'])

    op.execute("""
        CREATE OR REPLACE FUNCTION audit_log_append_only() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
            RAISE EXCEPTION 'audit_log can only be added to: % is not allowed', TG_OP;
        END;
        $$
    """)
    op.execute("""
        CREATE TRIGGER audit_log_append_only
        BEFORE UPDATE OR DELETE ON audit_log
        FOR EACH ROW EXECUTE FUNCTION audit_log_append_only()
    """)


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS audit_log_append_only ON audit_log")
    op.execute("DROP FUNCTION IF EXISTS audit_log_append_only()")
    op.drop_index('ix_audit_log_tenant_id_created_at', table_name='audit_log')
    op.drop_index('ix_audit_log_entity', table_name='audit_log')
    op.drop_index('ix_audit_log_created_at', table_name='audit_log')
    op.drop_table('audit_log')
    op.drop_constraint('ck_users_role', 'users', type_='check')
