"""The website's forms (havra.se): anyone may send one, the platform
administrator reads them.

POST /public/requests needs no account. It is limited per IP address
(REQUESTS_PER_IP_PER_HOUR) and has a honeypot field ("website") that
people never fill in: a request with it is answered as if it was saved,
and dropped. The browser origin must be in CORS_ORIGINS (add
https://havra.se in production).
"""

import uuid

from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.core.client_ip import client_ip
from app.database import get_db
from app.public.models import ContactRequestDB
from app.security.dependencies import CurrentUser, require_permission
from app.security.permissions import Permission


router = APIRouter(prefix="/public", tags=["Public"])

platform_admin = require_permission(Permission.MANAGE_TENANTS)

REQUESTS_PER_IP_PER_HOUR = 5
RETENTION_OF_IP = timedelta(days=1)
TOO_MANY = "Too many requests from this address. Try again later or e-mail us."
MAX_DETAIL_KEYS = 12

RequestKind = Literal["demo", "register", "contact"]
RequestStatus = Literal["new", "done"]
DetailValue = str | list[str] | bool | int | None


class ContactRequestIn(BaseModel):
    kind: RequestKind
    name: str = Field(min_length=1, max_length=200)
    email: EmailStr
    company: str | None = Field(default=None, max_length=200)
    phone: str | None = Field(default=None, max_length=50)
    message: str | None = Field(default=None, max_length=5000)
    # The rest of the form: users, ERP, uses, a preferred time...
    details: dict[str, DetailValue] = Field(default_factory=dict)
    # Honeypot: hidden on the page, filled in only by bots.
    website: str | None = None


class ContactRequestResponse(BaseModel):
    id: uuid.UUID
    created_at: datetime
    kind: RequestKind
    company: str | None
    name: str
    email: str
    phone: str | None
    message: str | None
    details: dict
    status: RequestStatus
    handled_at: datetime | None
    note: str | None


class ContactRequestUpdate(BaseModel):
    status: RequestStatus | None = None
    note: str | None = Field(default=None, max_length=2000)


def _clean(value: str | None) -> str | None:
    if value is None:
        return None
    value = value.strip()
    return value or None


def _clean_details(details: dict[str, DetailValue]) -> dict:
    """At most MAX_DETAIL_KEYS keys of short text (200 characters, lists
    of at most 10)."""
    if len(details) > MAX_DETAIL_KEYS:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Too many details")
    cleaned = {}
    for key, value in details.items():
        key = str(key)[:40]
        if isinstance(value, str):
            value = value.strip()[:200]
        elif isinstance(value, list):
            value = [str(item).strip()[:200] for item in value[:10]]
        cleaned[key] = value
    return cleaned


@router.post("/requests", status_code=status.HTTP_201_CREATED)
def send_request(data: ContactRequestIn, request: Request, db: Session = Depends(get_db)) -> dict:
    if data.website:
        return {"ok": True}
    now = datetime.now(timezone.utc)
    ip = client_ip(request)
    db.execute(
        update(ContactRequestDB)
        .where(ContactRequestDB.created_at < now - RETENTION_OF_IP, ContactRequestDB.ip_address.is_not(None))
        .values(ip_address=None)
    )
    recent = db.scalar(select(func.count()).where(
        ContactRequestDB.ip_address == ip, ContactRequestDB.created_at > now - timedelta(hours=1),
    ))
    if recent >= REQUESTS_PER_IP_PER_HOUR:
        db.commit()
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, TOO_MANY, headers={"Retry-After": "3600"})
    db.add(ContactRequestDB(
        kind=data.kind, name=data.name.strip(), email=str(data.email), company=_clean(data.company),
        phone=_clean(data.phone), message=_clean(data.message), details=_clean_details(data.details),
        ip_address=ip,
    ))
    db.commit()
    return {"ok": True}


@router.get("/requests", response_model=list[ContactRequestResponse])
def list_requests(
    status_filter: RequestStatus | None = Query(default=None, alias="status"),
    db: Session = Depends(get_db),
    _: CurrentUser = Depends(platform_admin),
):
    query = select(ContactRequestDB).order_by(ContactRequestDB.created_at.desc()).limit(500)
    if status_filter:
        query = query.where(ContactRequestDB.status == status_filter)
    return list(db.scalars(query))


@router.patch("/requests/{request_id}", response_model=ContactRequestResponse)
def update_request(
    request_id: uuid.UUID,
    data: ContactRequestUpdate,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(platform_admin),
):
    row = db.get(ContactRequestDB, request_id)
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Request not found")
    if data.status is not None and data.status != row.status:
        row.status = data.status
        row.handled_at = datetime.now(timezone.utc) if data.status == "done" else None
        row.handled_by = uuid.UUID(user.user_id) if data.status == "done" else None
    if "note" in data.model_fields_set:
        row.note = _clean(data.note)
    db.commit()
    db.refresh(row)
    return row
