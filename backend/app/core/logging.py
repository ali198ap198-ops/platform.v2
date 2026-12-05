"""Logging: one line per event, JSON in production.

Every line written while a request is handled carries its request id, so
a user's error report ("request id ...") can be found in the logs.
"""

import json
import logging
import sys

from contextvars import ContextVar
from datetime import datetime, timezone

from app.core.config import settings


request_id_var: ContextVar[str | None] = ContextVar("request_id", default=None)

# Attributes every LogRecord has; anything else was passed in `extra`.
_STANDARD_ATTRIBUTES = set(
    logging.LogRecord("", 0, "", 0, "", None, None).__dict__
) | {"message", "asctime"}


class RequestIdFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        record.request_id = request_id_var.get()
        return True


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        entry = {
            "time": datetime.fromtimestamp(record.created, timezone.utc).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
        }
        for key, value in record.__dict__.items():
            if key not in _STANDARD_ATTRIBUTES and value is not None:
                entry[key] = value
        if record.exc_info:
            entry["exception"] = self.formatException(record.exc_info)
        return json.dumps(entry, ensure_ascii=False, default=str)


class TextFormatter(logging.Formatter):
    def __init__(self):
        super().__init__("%(asctime)s %(levelname)s %(name)s [%(request_id)s] %(message)s")


def configure_logging() -> None:
    handler = logging.StreamHandler(sys.stdout)
    handler.addFilter(RequestIdFilter())
    handler.setFormatter(JsonFormatter() if settings.LOG_FORMAT == "json" else TextFormatter())

    handler._faltkoll = True

    # Replace only a handler installed here before (create_app can run more
    # than once), so handlers added by the server or by pytest stay.
    root = logging.getLogger()
    for existing in list(root.handlers):
        if getattr(existing, "_faltkoll", False):
            root.removeHandler(existing)
    root.addHandler(handler)
    root.setLevel(settings.LOG_LEVEL)

    # The access log is written by the request middleware, with timing and
    # request id; uvicorn's own would duplicate it.
    logging.getLogger("uvicorn.access").disabled = True
