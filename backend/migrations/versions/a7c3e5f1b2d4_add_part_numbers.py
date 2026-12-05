"""add part_numbers: primary numbers, aliases and number history

Revision ID: a7c3e5f1b2d4
Revises: d81f3a6c5e20
Create Date: 2026-11-28 12:00:00.000000

Adds the part_numbers table. Every part gets one active primary row copied
from parts.article_number, dated parts.created_at so the history is correct
for existing withdrawals. parts, part_withdrawals and reconciliations are
not modified.

Before anything is created, the migration aborts if existing article
numbers would collide after normalization (trim + upper case) within a
tenant, are blank, have leading/trailing spaces, or contain forbidden
characters: tabs, line breaks, invisible characters or special spaces such
as U+00A0 (the rule is defined in app/workshop/part_number_rules.py). Such
data must be fixed manually; nothing is merged or rewritten automatically.

part_numbers.sequence (BIGINT IDENTITY) gives a stable history order even
for rows created in the same transaction with equal created_at.

WARNING: downgrade drops part_numbers and permanently loses all aliases
and number history. Only safe before the feature is in real use.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'a7c3e5f1b2d4'
down_revision: Union[str, Sequence[str], None] = 'd81f3a6c5e20'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# Frozen copy of app.workshop.part_number_rules.FORBIDDEN_POSTGRES_CLASS
# (control characters, invisible format characters and every space or
# separator except U+0020). Migrations must not depend on application code
# that may change later; tests assert the two are identical.
FORBIDDEN_POSTGRES_CLASS = (
    r"[\u0001-\u001F\u007F-\u00A0\u00AD\u0600-\u0605\u061C\u06DD"
    r"\u070F\u0890-\u0891\u08E2\u1680\u180E\u2000-\u200F\u2028-"
    r"\u202F\u205F-\u2064\u2066-\u206F\u3000\uFEFF\uFFF9-\uFFFB"
    r"\U000110BD\U000110CD\U00013430-\U0001343F\U0001BCA0-\U0001BCA3"
    r"\U0001D173-\U0001D17A\U000E0001\U000E0020-\U000E007F]"
)

# How many offending part ids to name per problem in the error message.
_SHOWN_IDS = 20


def _part_ids(bind, condition: str) -> list[str]:
    return [
        str(row.id) for row in bind.execute(sa.text(
            f"SELECT id FROM parts WHERE {condition} ORDER BY tenant_id, id"
        ))
    ]


def _describe(ids: list[str]) -> str:
    shown = ", ".join(ids[:_SHOWN_IDS])
    more = len(ids) - _SHOWN_IDS
    return f"{len(ids)} part(s): {shown}" + (f" and {more} more" if more > 0 else "")


def _preflight(bind) -> None:
    """Abort unless every existing article number satisfies the rule.

    The rule is the one enforced on new numbers (see
    app/workshop/part_number_rules.py). Existing numbers are never changed
    automatically; offending parts are listed by id for manual correction.
    """
    problems = []

    blank = _part_ids(bind, "btrim(article_number) = ''")
    if blank:
        problems.append(f"blank article number ({_describe(blank)})")

    # Leading/trailing U+0020. Every other kind of leading/trailing
    # whitespace (tab, U+00A0, ...) is a forbidden character, found below.
    untrimmed = _part_ids(bind, "article_number <> btrim(article_number)")
    if untrimmed:
        problems.append(
            "leading or trailing spaces in the article number "
            f"({_describe(untrimmed)})"
        )

    forbidden = _part_ids(
        bind, f"article_number ~ '{FORBIDDEN_POSTGRES_CLASS}'",
    )
    if forbidden:
        problems.append(
            "tabs, line breaks, invisible characters or special spaces "
            f"(e.g. U+00A0) in the article number ({_describe(forbidden)})"
        )

    collisions = bind.execute(sa.text(
        """
        SELECT tenant_id, array_agg(id::text ORDER BY id) AS ids
        FROM parts
        GROUP BY tenant_id, upper(btrim(article_number))
        HAVING count(*) > 1
        """
    )).all()
    for row in collisions:
        problems.append(
            f"article numbers that are equal after trimming and upper-casing "
            f"in tenant {row.tenant_id} ({_describe(list(row.ids))})"
        )

    if problems:
        raise RuntimeError(
            "Cannot add part_numbers. Existing data does not satisfy the "
            "article number rules:\n- " + "\n- ".join(problems)
            + "\nNothing was changed. Fix these article numbers manually "
            "and run the migration again."
        )


def upgrade() -> None:
    """Upgrade schema."""
    bind = op.get_bind()

    _preflight(bind)

    op.create_table(
        'part_numbers',
        sa.Column('id', sa.UUID(), nullable=False),
        sa.Column(
            'sequence',
            sa.BigInteger(),
            sa.Identity(always=True),
            nullable=False,
        ),
        sa.Column('tenant_id', sa.UUID(), nullable=False),
        sa.Column('part_id', sa.UUID(), nullable=False),
        sa.Column('number', sa.String(length=100), nullable=False),
        sa.Column(
            'normalized_number',
            sa.String(length=100),
            sa.Computed('upper(btrim(number))', persisted=True),
            nullable=False,
        ),
        sa.Column('kind', sa.String(length=20), nullable=False),
        sa.Column('note', sa.Text(), nullable=True),
        sa.Column('created_by', sa.UUID(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('retired_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('retired_by', sa.UUID(), nullable=True),
        sa.PrimaryKeyConstraint('id'),
        sa.ForeignKeyConstraint(
            ['part_id', 'tenant_id'],
            ['parts.id', 'parts.tenant_id'],
            name='fk_part_numbers_part_same_tenant',
        ),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id']),
        sa.ForeignKeyConstraint(['created_by'], ['users.id']),
        sa.ForeignKeyConstraint(['retired_by'], ['users.id']),
        sa.CheckConstraint(
            "kind IN ('primary', 'alias')",
            name='ck_part_numbers_kind',
        ),
        sa.CheckConstraint(
            "btrim(number) <> ''",
            name='ck_part_numbers_number_not_blank',
        ),
        sa.CheckConstraint(
            'number = btrim(number)',
            name='ck_part_numbers_number_trimmed',
        ),
        sa.CheckConstraint(
            f"number !~ '{FORBIDDEN_POSTGRES_CLASS}'",
            name='ck_part_numbers_allowed_characters',
        ),
        sa.CheckConstraint(
            'retired_by IS NULL OR retired_at IS NOT NULL',
            name='ck_part_numbers_retired_by_requires_retired_at',
        ),
    )

    op.create_index(
        'uq_part_numbers_active_number',
        'part_numbers',
        ['tenant_id', 'normalized_number'],
        unique=True,
        postgresql_where=sa.text('retired_at IS NULL'),
    )
    op.create_index(
        'uq_part_numbers_active_primary',
        'part_numbers',
        ['part_id'],
        unique=True,
        postgresql_where=sa.text("kind = 'primary' AND retired_at IS NULL"),
    )
    op.create_index(
        'ix_part_numbers_tenant_number',
        'part_numbers',
        ['tenant_id', 'normalized_number'],
    )
    op.create_index(
        'ix_part_numbers_part_sequence',
        'part_numbers',
        ['part_id', 'sequence'],
    )

    # One active primary row per existing part.
    bind.execute(sa.text(
        """
        INSERT INTO part_numbers
            (id, tenant_id, part_id, number, kind, created_by, created_at)
        SELECT gen_random_uuid(), tenant_id, id, article_number, 'primary',
               NULL, created_at
        FROM parts
        ORDER BY created_at, id
        """
    ))

    parts, primaries = bind.execute(sa.text(
        """
        SELECT
            (SELECT count(*) FROM parts),
            (SELECT count(*) FROM part_numbers
             WHERE kind = 'primary' AND retired_at IS NULL)
        """
    )).one()

    if parts != primaries:
        raise RuntimeError(
            f"Backfill mismatch: {parts} parts but {primaries} primary rows"
        )


def downgrade() -> None:
    """Downgrade schema.

    Permanently deletes all aliases and number history.
    """
    op.drop_index('ix_part_numbers_part_sequence', table_name='part_numbers')
    op.drop_index('ix_part_numbers_tenant_number', table_name='part_numbers')
    op.drop_index('uq_part_numbers_active_primary', table_name='part_numbers')
    op.drop_index('uq_part_numbers_active_number', table_name='part_numbers')
    op.drop_table('part_numbers')
