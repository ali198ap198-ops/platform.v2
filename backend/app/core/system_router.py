"""Liveness and readiness, for Docker and the reverse proxy."""

from pathlib import Path

from alembic.config import Config
from alembic.script import ScriptDirectory
from fastapi import APIRouter
from fastapi.responses import JSONResponse
from sqlalchemy import text

from app.core.config import settings
from app.database import engine


router = APIRouter(tags=["System"])

_ALEMBIC_INI = Path(__file__).resolve().parents[2] / "alembic.ini"


def _expected_revision() -> str | None:
    heads = ScriptDirectory.from_config(Config(str(_ALEMBIC_INI))).get_heads()
    return heads[0] if len(heads) == 1 else None


@router.get("/")
def root():
    return {
        "platform": settings.APP_NAME,
        "version": settings.APP_VERSION,
        "status": "running",
    }


@router.get("/health")
def health():
    """The process answers. Says nothing about the database."""
    return {"status": "healthy", "service": "backend"}


@router.get("/health/ready")
def ready():
    """Ready to serve: the database answers and is fully migrated."""
    try:
        with engine.connect() as connection:
            current = connection.execute(
                text("SELECT version_num FROM alembic_version")
            ).scalar()
    except Exception:
        return JSONResponse(
            status_code=503,
            content={"status": "unavailable", "database": "unreachable"},
        )

    if current != _expected_revision():
        return JSONResponse(
            status_code=503,
            content={"status": "unavailable", "database": "not migrated"},
        )

    return {"status": "ready", "database": "ok"}
