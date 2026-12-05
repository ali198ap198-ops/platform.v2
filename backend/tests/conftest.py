import pytest

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.main import app
from app.database import Base, get_db
from app.core.config import settings

from app.security.user_service import user_service
from app.security.permissions import UserRole

from app.conversations.models import ConversationDB, MessageDB

from app.services.knowledge.models import (
    KnowledgeDocumentDB,
    KnowledgeChunkDB,
)

from db_guard import UnsafeTestDatabaseError, check_test_database_url


def pytest_configure(config):
    # The fixtures below drop all tables in the test database. This hook runs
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

@pytest.fixture
def db_session():
    Base.metadata.create_all(bind=test_engine)

    db = TestingSessionLocal()

    try:
        yield db
    finally:
        db.close()
        Base.metadata.drop_all(bind=test_engine)

@pytest.fixture
def client():
    Base.metadata.create_all(bind=test_engine)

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
    Base.metadata.drop_all(bind=test_engine)