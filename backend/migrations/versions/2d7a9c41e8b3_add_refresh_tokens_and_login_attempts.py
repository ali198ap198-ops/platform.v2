"""add refresh tokens and login attempts

refresh_tokens: one row per refresh token, holding only its SHA-256 hash
and the token that replaced it. login_attempts: recent logins per e-mail
address and IP address, for throttling repeated failures.

Both tables are new; no existing table changes. The preflight aborts if
either already exists.

Downgrade drops both tables: every user is signed out once their access
token expires, and the login throttling history is lost.

Revision ID: 2d7a9c41e8b3
Revises: 1c6e0b7d4a52
Create Date: 2026-12-05 11:32:14

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = '2d7a9c41e8b3'
down_revision: Union[str, Sequence[str], None] = '1c6e0b7d4a52'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    existing = set(sa.inspect(op.get_bind()).get_table_names())
    clash = existing & {"refresh_tokens", "login_attempts"}
    if clash:
        raise RuntimeError(
            f"Preflight failed: table(s) {sorted(clash)} already exist. Nothing was changed."
        )

    op.create_table(
        'login_attempts',
        sa.Column('id', sa.UUID(), nullable=False),
        sa.Column('email', sa.String(length=255), nullable=False),
        sa.Column('ip_address', sa.String(length=45), nullable=False),
        sa.Column('succeeded', sa.Boolean(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_login_attempts_created_at', 'login_attempts', ['created_at'])
    op.create_index('ix_login_attempts_email_created_at', 'login_attempts', ['email', 'created_at'])
    op.create_index('ix_login_attempts_ip_created_at', 'login_attempts', ['ip_address', 'created_at'])

    op.create_table(
        'refresh_tokens',
        sa.Column('id', sa.UUID(), nullable=False),
        sa.Column('user_id', sa.UUID(), nullable=False),
        sa.Column('token_hash', sa.String(length=64), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('revoked_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('replaced_by_id', sa.UUID(), nullable=True),
        sa.ForeignKeyConstraint(
            ['user_id'], ['users.id'],
            name='fk_refresh_tokens_user_id_users', ondelete='CASCADE',
        ),
        sa.ForeignKeyConstraint(
            ['replaced_by_id'], ['refresh_tokens.id'],
            name='fk_refresh_tokens_replaced_by_id_refresh_tokens', ondelete='SET NULL',
        ),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('token_hash', name='uq_refresh_tokens_token_hash'),
    )
    op.create_index('ix_refresh_tokens_user_id', 'refresh_tokens', ['user_id'])
    op.create_index('ix_refresh_tokens_expires_at', 'refresh_tokens', ['expires_at'])


def downgrade() -> None:
    op.drop_index('ix_refresh_tokens_expires_at', table_name='refresh_tokens')
    op.drop_index('ix_refresh_tokens_user_id', table_name='refresh_tokens')
    op.drop_table('refresh_tokens')
    op.drop_index('ix_login_attempts_ip_created_at', table_name='login_attempts')
    op.drop_index('ix_login_attempts_email_created_at', table_name='login_attempts')
    op.drop_index('ix_login_attempts_created_at', table_name='login_attempts')
    op.drop_table('login_attempts')
