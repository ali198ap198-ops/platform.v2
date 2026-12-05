"""The migrations alone build the schema the models describe, and every
migration can be undone."""

from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import inspect, text

from conftest import alembic_config, test_engine

from app.all_models import metadata


def _current_revision(connection) -> str | None:
    return MigrationContext.configure(connection).get_current_revision()


def _differences(connection) -> list:
    return compare_metadata(MigrationContext.configure(connection), metadata)


def test_test_database_is_at_the_single_head():
    with test_engine.connect() as connection:
        heads = ScriptDirectory.from_config(alembic_config(connection)).get_heads()
        assert len(heads) == 1
        assert _current_revision(connection) == heads[0]


def test_migrated_schema_matches_the_models():
    with test_engine.connect() as connection:
        assert _differences(connection) == []


def test_every_migration_downgrades_and_upgrades_again():
    with test_engine.begin() as connection:
        config = alembic_config(connection)

        command.downgrade(config, "base")
        assert set(inspect(connection).get_table_names()) <= {"alembic_version"}

        command.upgrade(config, "head")
        assert _differences(connection) == []


def test_downgrade_of_the_latest_step_is_reversible():
    with test_engine.begin() as connection:
        config = alembic_config(connection)
        head = _current_revision(connection)

        command.downgrade(config, "-1")
        assert _current_revision(connection) != head

        command.upgrade(config, "head")
        assert _current_revision(connection) == head
        assert _differences(connection) == []


def test_tables_are_empty_between_tests(db_session):
    # The schema is built once per run; each test starts from empty tables.
    assert db_session.execute(text("SELECT count(*) FROM users")).scalar() == 0
