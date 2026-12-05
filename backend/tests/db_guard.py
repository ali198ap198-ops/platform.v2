"""Guard against running the test suite against a non-test database.

The test fixtures run ``Base.metadata.create_all`` / ``drop_all`` against
``TEST_DATABASE_URL``. A misconfigured URL would therefore drop every table
in whatever database it points to. ``check_test_database_url`` must pass
before any engine is created for the tests.
"""

from sqlalchemy.engine import make_url
from sqlalchemy.engine.url import URL
from sqlalchemy.exc import ArgumentError

REQUIRED_SUFFIX = "_test"


class UnsafeTestDatabaseError(ValueError):
    """Raised when TEST_DATABASE_URL does not point to a dedicated test database."""


def _parse(url: str, setting: str) -> URL:
    try:
        return make_url(url)
    except ArgumentError as error:
        raise UnsafeTestDatabaseError(
            f"{setting} is not a valid database URL."
        ) from error


def _location(url: URL) -> tuple[str, int | None, str | None]:
    # An empty host means the default local connection (Unix socket);
    # treat it as localhost so the two spellings compare equal.
    host = (url.host or "localhost").lower()
    if host in ("127.0.0.1", "::1"):
        host = "localhost"
    return host, url.port or 5432, url.database


def check_test_database_url(test_database_url: str, database_url: str) -> str:
    """Return the test database name, or raise if the URL is unsafe.

    The URL is safe when:
    - its database name ends with ``_test``, and
    - it does not point to the same database as ``DATABASE_URL``.
    """
    test_url = _parse(test_database_url, "TEST_DATABASE_URL")
    name = test_url.database

    if not name or not name.endswith(REQUIRED_SUFFIX):
        raise UnsafeTestDatabaseError(
            "TEST_DATABASE_URL must point to a dedicated test database whose "
            f"name ends with '{REQUIRED_SUFFIX}' (got {name!r}). The tests "
            "drop all tables in that database."
        )

    app_url = _parse(database_url, "DATABASE_URL")
    if _location(test_url) == _location(app_url):
        raise UnsafeTestDatabaseError(
            "TEST_DATABASE_URL points to the same database as DATABASE_URL "
            f"({name!r}). The tests drop all tables in that database."
        )

    return name
