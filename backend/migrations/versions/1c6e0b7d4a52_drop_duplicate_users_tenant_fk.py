"""drop duplicate users tenant foreign key

Databases created with the old create_tables.py got two identical foreign
keys from users.tenant_id to tenants.id: the unnamed one from create_all
(users_tenant_id_fkey) and fk_users_tenant_id_tenants from d92cfda30ac9.
This drops the unnamed duplicate, so every database has the same schema.
On a database built by migrations only, it does not exist and nothing
changes.

Downgrade does nothing: the constraint was an exact duplicate, so the
schema before and after this revision enforces the same rule.

Revision ID: 1c6e0b7d4a52
Revises: e4b7c2a9d1f6
Create Date: 2026-12-05 12:10:00

"""
from typing import Sequence, Union

from alembic import op


revision: str = '1c6e0b7d4a52'
down_revision: Union[str, Sequence[str], None] = 'e4b7c2a9d1f6'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("ALTER TABLE users DROP CONSTRAINT IF EXISTS users_tenant_id_fkey")


def downgrade() -> None:
    pass
