import pytest

from db_guard import UnsafeTestDatabaseError, check_test_database_url

APP_URL = "postgresql+psycopg://localhost/ai_platform"


def test_accepts_dedicated_test_database():
    name = check_test_database_url(
        "postgresql+psycopg://localhost/ai_platform_test", APP_URL
    )

    assert name == "ai_platform_test"


def test_accepts_test_database_with_credentials_and_port():
    name = check_test_database_url(
        "postgresql+psycopg://user:secret@db.internal:5433/ci_test", APP_URL
    )

    assert name == "ci_test"


@pytest.mark.parametrize(
    "test_url",
    [
        "postgresql+psycopg://localhost/ai_platform",
        "postgresql+psycopg://localhost/postgres",
        "postgresql+psycopg://localhost/test_ai_platform",
        "postgresql+psycopg://localhost/ai_platform_test_backup",
        "postgresql+psycopg://localhost/ai_platform_TEST",
        "postgresql+psycopg://localhost/",
        "postgresql+psycopg://localhost",
    ],
)
def test_rejects_database_name_without_test_suffix(test_url):
    with pytest.raises(UnsafeTestDatabaseError, match="_test"):
        check_test_database_url(test_url, APP_URL)


@pytest.mark.parametrize(
    "test_url, app_url",
    [
        (
            "postgresql+psycopg://localhost/shared_test",
            "postgresql+psycopg://localhost/shared_test",
        ),
        (
            "postgresql+psycopg:///shared_test",
            "postgresql+psycopg://localhost:5432/shared_test",
        ),
        (
            "postgresql+psycopg://127.0.0.1/shared_test",
            "postgresql+psycopg://user@LOCALHOST/shared_test",
        ),
    ],
)
def test_rejects_same_database_as_application(test_url, app_url):
    with pytest.raises(UnsafeTestDatabaseError, match="same database"):
        check_test_database_url(test_url, app_url)


def test_accepts_same_name_on_another_server():
    name = check_test_database_url(
        "postgresql+psycopg://test-server/shared_test",
        "postgresql+psycopg://localhost/shared_test",
    )

    assert name == "shared_test"


def test_rejects_invalid_url():
    with pytest.raises(UnsafeTestDatabaseError, match="not a valid"):
        check_test_database_url("not a url", APP_URL)
