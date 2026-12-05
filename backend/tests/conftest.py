from pathlib import Path

import pytest

from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import MetaData, create_engine, text
from sqlalchemy.orm import sessionmaker

from app.all_models import metadata
from app.core.config import settings
from app.database import get_db
from app.main import app
from app.security.permissions import UserRole
from app.security.user_service import user_service

from db_guard import UnsafeTestDatabaseError, check_test_database_url


def pytest_configure(config):
    # The fixtures below drop and empty all tables in the test database. This hook runs
    # before collection and before any test opens a connection
    # (create_engine below does not connect).
    try:
        check_test_database_url(
            settings.TEST_DATABASE_URL, settings.DATABASE_URL
        )
    except UnsafeTestDatabaseError as error:
        raise pytest.UsageError(f"Refusing to run tests: {error}") from error


test_engine = create_engine(
    settings.TEST_DATABASE_URL,
    pool_pre_ping=True,
)

TestingSessionLocal = sessionmaker(
    autocommit=False,
    autoflush=False,
    bind=test_engine,
)

ALEMBIC_INI = Path(__file__).resolve().parent.parent / "alembic.ini"


def alembic_config(connection) -> Config:
    """Alembic, run on `connection` (the test database) instead of DATABASE_URL."""
    config = Config(str(ALEMBIC_INI))
    config.attributes["connection"] = connection
    config.attributes["configure_logger"] = False
    return config


def _drop_everything() -> None:
    # Whatever an earlier run left behind, including tables from an older
    # schema that the current models no longer know about.
    with test_engine.begin() as connection:
        existing = MetaData()
        existing.reflect(bind=connection)
        existing.drop_all(bind=connection)


def _empty_all_tables() -> None:
    names = ", ".join(f'"{table.name}"' for table in metadata.sorted_tables)
    with test_engine.begin() as connection:
        connection.execute(text(f"TRUNCATE {names} RESTART IDENTITY CASCADE"))


@pytest.fixture(scope="session", autouse=True)
def migrated_test_database():
    """Build the test database once per run with the real migrations.

    The schema the tests run against is exactly what `alembic upgrade head`
    produces in production, not what create_all would produce.
    """
    _drop_everything()

    with test_engine.begin() as connection:
        command.upgrade(alembic_config(connection), "head")

    yield

    _drop_everything()


@pytest.fixture
def db_session():
    db = TestingSessionLocal()

    try:
        yield db
    finally:
        db.close()
        _empty_all_tables()


@pytest.fixture
def client():
    db = TestingSessionLocal()

    try:
        user_service.create_user(
            db=db,
            email="technician@example.com",
            password="TestPassword123!",
            role=UserRole.TECHNICIAN,
        )
    finally:
        db.close()

    def override_get_db():
        db = TestingSessionLocal()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db

    with TestClient(app) as test_client:
        yield test_client

    app.dependency_overrides.clear()
    _empty_all_tables()
