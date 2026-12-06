#!/bin/sh
# Starts the backend for the end-to-end tests (playwright.config.ts): a
# fresh demo database, then the API under /api as in production behind
# Caddy. E2E_DATABASE_URL must name a database whose name ends in _e2e,
# since everything in it is deleted.
set -eu

case "${E2E_DATABASE_URL:-}" in
  *_e2e) ;;
  *)
    echo "E2E_DATABASE_URL must be set and name a database ending in _e2e (it is emptied)." >&2
    exit 1
    ;;
esac

cd "$(dirname "$0")/../../backend"
export DATABASE_URL="$E2E_DATABASE_URL"
export ENVIRONMENT=development
export API_ROOT_PATH=/api
export STORAGE_DIR="${E2E_STORAGE_DIR:-${TMPDIR:-/tmp}/faltkoll-e2e-storage}"
rm -rf "$STORAGE_DIR"
mkdir -p "$STORAGE_DIR"

# Empty, whatever an earlier run left (a downgrade would refuse with open
# stock counts), then the schema from the migrations.
python - <<'PY'
import os

from sqlalchemy import create_engine, text

with create_engine(os.environ["DATABASE_URL"]).begin() as connection:
    connection.execute(text("DROP SCHEMA public CASCADE"))
    connection.execute(text("CREATE SCHEMA public"))
PY
alembic upgrade head
python create_demo_data.py
exec python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
