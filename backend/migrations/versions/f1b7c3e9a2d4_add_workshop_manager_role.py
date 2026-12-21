"""add workshop manager role: Verkmästare

Changed: the CHECK constraint ck_users_role on users.role also accepts
'workshop_manager'. A workshop manager leads the office, the store and the
technicians and adds the company's users below them, but does not see the
audit log or the problem reports (app/security/permissions.py). No rows
change.

Preflight: aborts without changes if a user has a role outside the seven
roles the new constraint allows.

Downgrade: aborts without changes while any user is a workshop manager;
make them something else first. Then the constraint is back to six roles.

Revision ID: f1b7c3e9a2d4
Revises: a8f2c6e1d9b4
Create Date: 2026-12-21 16:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision: str = 'f1b7c3e9a2d4'
down_revision: Union[str, Sequence[str], None] = 'a8f2c6e1d9b4'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

OLD_ROLES = ('platform_admin', 'customer_admin', 'office', 'warehouse', 'technician', 'viewer')
NEW_ROLES = ('platform_admin', 'customer_admin', 'workshop_manager', 'office', 'warehouse', 'technician', 'viewer')


def _check(roles: tuple[str, ...]) -> str:
    return "role IN ({})".format(", ".join(f"'{role}'" for role in roles))


def upgrade() -> None:
    bind = op.get_bind()
    other = bind.execute(sa.text(f"SELECT count(*) FROM users WHERE NOT ({_check(NEW_ROLES)})")).scalar()
    if other:
        raise RuntimeError(f"Preflight failed: {other} user(s) have an unknown role. Nothing was changed.")
    op.drop_constraint('ck_users_role', 'users', type_='check')
    op.create_check_constraint('ck_users_role', 'users', _check(NEW_ROLES))


def downgrade() -> None:
    bind = op.get_bind()
    managers = bind.execute(sa.text("SELECT count(*) FROM users WHERE role = 'workshop_manager'")).scalar()
    if managers:
        raise RuntimeError(
            f"{managers} user(s) are workshop managers; give them another role first. Nothing was changed."
        )
    op.drop_constraint('ck_users_role', 'users', type_='check')
    op.create_check_constraint('ck_users_role', 'users', _check(OLD_ROLES))
