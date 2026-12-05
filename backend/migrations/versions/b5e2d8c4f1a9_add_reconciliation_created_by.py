"""add reconciliations.created_by

Revision ID: b5e2d8c4f1a9
Revises: a7c3e5f1b2d4
Create Date: 2026-11-30 12:00:00.000000

Adds a nullable created_by column (foreign key to users.id) to
reconciliations, so a reconciliation records who registered the count as
well as who reviewed it (reviewed_by).

Existing reconciliations keep created_by = NULL: who registered them was
never stored, and it is not inferred from other columns. New
reconciliations always get created_by from the logged-in user.

Adding a nullable column without a default does not rewrite the table.
No existing data is changed.

WARNING: downgrade drops the column and permanently loses who registered
every reconciliation created after this migration.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'b5e2d8c4f1a9'
down_revision: Union[str, Sequence[str], None] = 'a7c3e5f1b2d4'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _preflight(bind) -> None:
    """Abort without changes unless the schema is the expected one."""
    columns = {
        column["name"]
        for column in sa.inspect(bind).get_columns("reconciliations")
    }

    if "created_by" in columns:
        raise RuntimeError(
            "reconciliations.created_by already exists. The database does "
            "not match the expected schema; nothing was changed."
        )


def upgrade() -> None:
    """Upgrade schema."""
    _preflight(op.get_bind())

    op.add_column(
        'reconciliations',
        sa.Column('created_by', sa.UUID(), nullable=True),
    )
    op.create_foreign_key(
        'fk_reconciliations_created_by_users',
        'reconciliations',
        'users',
        ['created_by'],
        ['id'],
    )


def downgrade() -> None:
    """Downgrade schema. Permanently loses created_by (see module docstring)."""
    op.drop_constraint(
        'fk_reconciliations_created_by_users',
        'reconciliations',
        type_='foreignkey',
    )
    op.drop_column('reconciliations', 'created_by')
