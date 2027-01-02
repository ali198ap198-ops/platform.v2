"""Small helpers of the add-ons."""

import functools
import uuid

from decimal import Decimal

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.audit.service import AuditAction, record
from app.security.models import UserDB
from app.workshop.billing import person_name
from app.workshop.dependencies import WorkshopActor


ZERO = Decimal("0")

# What a unit is in its base unit. Only what is exact by definition: how many
# litres there are in a barrel, or pieces in a package, is never guessed.
UNITS = {
    "l": ("l", Decimal(1)), "liter": ("l", Decimal(1)), "dl": ("l", Decimal("0.1")), "cl": ("l", Decimal("0.01")),
    "ml": ("l", Decimal("0.001")), "m": ("m", Decimal(1)), "meter": ("m", Decimal(1)), "dm": ("m", Decimal("0.1")),
    "cm": ("m", Decimal("0.01")), "mm": ("m", Decimal("0.001")), "kg": ("kg", Decimal(1)), "hg": ("kg", Decimal("0.1")),
    "g": ("kg", Decimal("0.001")), "st": ("st", Decimal(1)), "styck": ("st", Decimal(1)), "pcs": ("st", Decimal(1)),
    "h": ("h", Decimal(1)), "tim": ("h", Decimal(1)),
}
UNIT_WORDS = {"l": "liter", "m": "meter"}


def convert(quantity: Decimal, unit: str, to: str) -> Decimal | None:
    """The quantity in the other unit, or None when it is not certain."""
    unit, to = unit.strip().lower(), to.strip().lower()
    if unit == to:
        return quantity
    one, other = UNITS.get(unit), UNITS.get(to)
    if one is None or other is None or one[0] != other[0]:
        return None
    return quantity * one[1] / other[1]


def comma(value: Decimal) -> str:
    """12.500 -> "12,5"."""
    return f"{Decimal(value).normalize():f}".replace(".", ",")


def exact(value):
    """An answer with its decimals as text, so nothing is rounded on the way."""
    if isinstance(value, Decimal):
        return f"{value:f}" if value.as_tuple().exponent == -2 else f"{value.normalize():f}"
    if isinstance(value, dict):
        return {key: exact(each) for key, each in value.items()}
    if isinstance(value, (list, tuple)):
        return [exact(each) for each in value]
    return value


def quantity(value: Decimal | None) -> Decimal | None:
    """Without trailing zeros, so 2.500 is shown as 2.5 and 200 as 200."""
    return None if value is None else Decimal(f"{Decimal(value).normalize():f}")


def invalid(detail: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=detail)


def forbidden(detail: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=detail)


def people(db: Session, ids) -> dict[uuid.UUID, str]:
    ids = {each for each in ids if each is not None}
    return {user_id: person_name(email) for user_id, email in db.execute(
        select(UserDB.id, UserDB.email).where(UserDB.id.in_(ids)))} if ids else {}


def named(db: Session, model, tenant_id: uuid.UUID, ids) -> dict:
    """Id -> the company's row."""
    ids = {each for each in ids if each is not None}
    return {row.id: row for row in db.scalars(select(model).where(model.tenant_id == tenant_id, model.id.in_(ids)))} if ids else {}


def log(db: Session, actor: WorkshopActor, event: str, entity_type: str, entity_id: uuid.UUID | None, **details) -> None:
    """One line in the company's log, in the caller's transaction."""
    record(db, AuditAction.ADDON_RECORDED, tenant_id=actor.tenant_id, actor_id=actor.user_id, entity_type=entity_type,
           entity_id=entity_id, details={"event": event, **exact(details)})


def guarded(work):
    """Roll back whatever a refused change had begun."""
    @functools.wraps(work)
    def run(db: Session, *args):
        try:
            return work(db, *args)
        except Exception:
            db.rollback()
            raise
    return run
