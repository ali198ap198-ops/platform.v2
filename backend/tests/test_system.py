"""Health checks, request ids, headers, CORS, settings and logging."""

import json
import logging

import pytest

from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import create_engine

from app.core import system_router
from app.core.config import DEVELOPMENT_JWT_SECRET, Settings, settings
from app.core.logging import JsonFormatter, request_id_var
from app.core.middleware import SECURITY_HEADERS
from app.main import create_app

import conftest


# -------------------------
# Health
# -------------------------

def test_ready_when_database_is_migrated(client, monkeypatch):
    monkeypatch.setattr(system_router, "engine", conftest.test_engine)

    response = client.get("/health/ready")

    assert response.status_code == 200
    assert response.json() == {"status": "ready", "database": "ok"}


def test_not_ready_when_migrations_are_missing(client, monkeypatch):
    monkeypatch.setattr(system_router, "engine", conftest.test_engine)
    monkeypatch.setattr(system_router, "_expected_revision", lambda: "ffffffffffff")

    response = client.get("/health/ready")

    assert response.status_code == 503
    assert response.json()["database"] == "not migrated"


def test_not_ready_when_database_is_unreachable(client, monkeypatch):
    unreachable = create_engine(
        "postgresql+psycopg://nobody@127.0.0.1:1/none",
        connect_args={"connect_timeout": 1},
    )
    monkeypatch.setattr(system_router, "engine", unreachable)

    response = client.get("/health/ready")

    assert response.status_code == 503
    assert response.json()["database"] == "unreachable"


def test_liveness_does_not_touch_the_database(client, monkeypatch):
    monkeypatch.setattr(system_router, "engine", None)

    assert client.get("/health").status_code == 200


# -------------------------
# Request id, headers, errors
# -------------------------

def test_every_response_gets_a_request_id_and_security_headers(client):
    response = client.get("/health")

    assert len(response.headers["x-request-id"]) == 32
    for name, value in SECURITY_HEADERS.items():
        assert response.headers[name] == value


def test_a_valid_incoming_request_id_is_kept(client):
    response = client.get("/health", headers={"X-Request-ID": "proxy-abc-12345"})

    assert response.headers["x-request-id"] == "proxy-abc-12345"


def test_a_malformed_request_id_is_replaced(client):
    response = client.get("/health", headers={"X-Request-ID": "bad id\nforged log line"})

    assert response.headers["x-request-id"] != "bad id\nforged log line"
    assert len(response.headers["x-request-id"]) == 32


def test_unhandled_error_gives_500_with_request_id_and_no_details(caplog):
    app = create_app()

    @app.get("/boom")
    def boom():
        raise RuntimeError("secret internal detail")

    with TestClient(app) as test_client, caplog.at_level(logging.ERROR):
        response = test_client.get("/boom")

    assert response.status_code == 500
    body = response.json()
    assert body["request_id"] == response.headers["x-request-id"]
    assert "secret internal detail" not in response.text
    assert any("unhandled error" in record.getMessage() for record in caplog.records)


# -------------------------
# CORS
# -------------------------

def test_cors_allows_only_configured_origins(client):
    allowed = client.options(
        "/auth/login",
        headers={"Origin": "http://localhost:5173", "Access-Control-Request-Method": "POST"},
    )
    denied = client.options(
        "/auth/login",
        headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "POST"},
    )

    assert allowed.headers["access-control-allow-origin"] == "http://localhost:5173"
    assert allowed.headers["access-control-allow-credentials"] == "true"
    assert "access-control-allow-origin" not in denied.headers


# -------------------------
# Settings
# -------------------------

PRODUCTION = {
    "ENVIRONMENT": "production",
    "JWT_SECRET_KEY": "x" * 48,
    "DATABASE_URL": "postgresql+psycopg://faltkoll:pw@db/faltkoll",
    "COOKIE_SECURE": "true",
    "CORS_ORIGINS": "https://app.faltkoll.se",
    "API_DOCS": "false",
}


def production_settings(monkeypatch, **overrides):
    for name, value in {**PRODUCTION, **overrides}.items():
        monkeypatch.setenv(name, value)
    return Settings(_env_file=None)


def test_valid_production_settings_are_accepted(monkeypatch):
    configured = production_settings(monkeypatch)

    assert configured.CORS_ORIGINS == ["https://app.faltkoll.se"]
    assert configured.COOKIE_SECURE is True


@pytest.mark.parametrize("override", [
    {"JWT_SECRET_KEY": DEVELOPMENT_JWT_SECRET},
    {"JWT_SECRET_KEY": "too-short"},
    {"DATABASE_URL": "postgresql+psycopg://localhost/ai_platform"},
    {"COOKIE_SECURE": "false"},
    {"CORS_ORIGINS": "http://app.faltkoll.se"},
    {"CORS_ORIGINS": "*"},
    {"API_DOCS": "true"},
])
def test_unsafe_production_settings_stop_the_start(monkeypatch, override):
    with pytest.raises(ValidationError):
        production_settings(monkeypatch, **override)


def test_unknown_environment_is_refused(monkeypatch):
    monkeypatch.setenv("ENVIRONMENT", "staging-ish")

    with pytest.raises(ValidationError):
        Settings(_env_file=None)


def test_cors_origins_are_split_and_trimmed(monkeypatch):
    monkeypatch.setenv("CORS_ORIGINS", " https://a.se/ ,https://b.se,, ")

    assert Settings(_env_file=None).CORS_ORIGINS == ["https://a.se", "https://b.se"]


def test_docs_can_be_switched_off(monkeypatch):
    monkeypatch.setattr(settings, "API_DOCS", False)

    with TestClient(create_app()) as test_client:
        assert test_client.get("/docs").status_code == 404
        assert test_client.get("/openapi.json").status_code == 404


# -------------------------
# Logging
# -------------------------

def test_json_log_lines_carry_request_id_and_extra_fields():
    record = logging.LogRecord("faltkoll.http", logging.INFO, __file__, 1, "GET %s", ("/x",), None)
    record.request_id = "req-123456789"
    record.status = 200

    line = json.loads(JsonFormatter().format(record))

    assert line["message"] == "GET /x"
    assert line["request_id"] == "req-123456789"
    assert line["status"] == 200
    assert line["level"] == "INFO"


def test_request_id_is_cleared_after_the_request(client):
    client.get("/health")

    assert request_id_var.get() is None
