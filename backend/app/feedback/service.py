"""Sending and handling feedback.

Everyone who can sign in may send feedback. A company's administrator reads
and handles their own company's; the platform administrator (the developer)
reads every company's. The picture is re-encoded like a job photo: upright
WebP without metadata.
"""

import uuid

from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.feedback.models import FeedbackDB
from app.security.models import UserDB
from app.tenants.db_models import TenantDB
from app.workshop import part_images


IMAGE_MAX_SIDE = 2048
# Enough for anyone who reports what they see; stops a stuck button from
# filling the table.
MAX_PER_HOUR = 30

NOT_FOUND = "Feedbacken finns inte."
TOO_MANY = "Du har skickat mycket feedback den senaste timmen. Försök igen om en stund."
EMPTY = "Skriv vad som hände eller vad du önskar."


def image_dir(tenant_id: uuid.UUID | None) -> Path:
    return settings.STORAGE_DIR / "feedback" / (str(tenant_id) if tenant_id else "platform")


def _clip(value: str | None, length: int) -> str | None:
    value = (value or "").strip()
    return value[:length] or None


def send(
    db: Session,
    *,
    tenant_id: uuid.UUID | None,
    user_id: uuid.UUID,
    role: str,
    kind: str,
    message: str,
    page: str | None,
    app_version: str | None,
    user_agent: str | None,
    screen: str | None,
    image: bytes | None,
) -> FeedbackDB:
    message = message.strip()
    if not message:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=EMPTY)

    since = datetime.now(timezone.utc) - timedelta(hours=1)
    recent = db.scalar(
        select(func.count()).select_from(FeedbackDB).where(FeedbackDB.user_id == user_id, FeedbackDB.created_at >= since)
    )
    if recent >= MAX_PER_HOUR:
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail=TOO_MANY)

    webp, size = part_images.encode_webp(image, IMAGE_MAX_SIDE) if image else (None, (None, None))
    file_name = None
    try:
        if webp is not None:
            file_name = part_images.write_webp(image_dir(tenant_id), webp)
        feedback = FeedbackDB(
            tenant_id=tenant_id, user_id=user_id, role=role, kind=kind, message=message,
            page=_clip(page, 300), app_version=_clip(app_version, 64),
            user_agent=_clip(user_agent, 500), screen=_clip(screen, 32),
            image_file=file_name, image_width=size[0], image_height=size[1],
        )
        db.add(feedback)
        db.commit()
        db.refresh(feedback)
        return feedback
    except Exception:
        db.rollback()
        if file_name is not None:
            (image_dir(tenant_id) / file_name).unlink(missing_ok=True)
        raise


def _visible(query, tenant_id: uuid.UUID | None, all_tenants: bool):
    if all_tenants:
        return query if tenant_id is None else query.where(FeedbackDB.tenant_id == tenant_id)
    return query.where(FeedbackDB.tenant_id == tenant_id)


def list_feedback(
    db: Session,
    *,
    tenant_id: uuid.UUID | None,
    all_tenants: bool,
    status_filter: str | None,
    limit: int,
    before: datetime | None,
) -> list[tuple[FeedbackDB, str, str | None]]:
    """Newest first, with the sender's e-mail and the company's name."""
    query = (
        select(FeedbackDB, UserDB.email, TenantDB.name)
        .join(UserDB, UserDB.id == FeedbackDB.user_id)
        .outerjoin(TenantDB, TenantDB.id == FeedbackDB.tenant_id)
    )
    query = _visible(query, tenant_id, all_tenants)
    if status_filter:
        query = query.where(FeedbackDB.status == status_filter)
    if before is not None:
        query = query.where(FeedbackDB.created_at < before)
    rows = db.execute(query.order_by(FeedbackDB.created_at.desc(), FeedbackDB.id).limit(limit)).all()
    return [(row[0], row[1], row[2]) for row in rows]


def count_new(db: Session, *, tenant_id: uuid.UUID | None, all_tenants: bool) -> int:
    query = _visible(select(func.count()).select_from(FeedbackDB), tenant_id, all_tenants)
    return db.scalar(query.where(FeedbackDB.status == "new")) or 0


def list_own(db: Session, user_id: uuid.UUID, limit: int = 20) -> list[FeedbackDB]:
    return list(db.scalars(
        select(FeedbackDB).where(FeedbackDB.user_id == user_id).order_by(FeedbackDB.created_at.desc()).limit(limit)
    ))


def _get(db: Session, feedback_id: uuid.UUID, tenant_id: uuid.UUID | None, all_tenants: bool,
         lock: bool = False) -> FeedbackDB:
    query = _visible(select(FeedbackDB).where(FeedbackDB.id == feedback_id), None if all_tenants else tenant_id,
                     all_tenants)
    if lock:
        query = query.with_for_update()
    feedback = db.scalar(query)
    if feedback is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=NOT_FOUND)
    return feedback


def image_file(db: Session, feedback_id: uuid.UUID, *, tenant_id: uuid.UUID | None, all_tenants: bool,
               user_id: uuid.UUID) -> Path:
    """The picture, for whoever may read the feedback, and for its sender."""
    feedback = db.scalar(select(FeedbackDB).where(FeedbackDB.id == feedback_id))
    allowed = feedback is not None and (
        all_tenants or feedback.user_id == user_id or (tenant_id is not None and feedback.tenant_id == tenant_id)
    )
    path = image_dir(feedback.tenant_id) / feedback.image_file if allowed and feedback.image_file else None
    if path is None or not path.is_file():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=NOT_FOUND)
    return path


def update(
    db: Session,
    feedback_id: uuid.UUID,
    *,
    tenant_id: uuid.UUID | None,
    all_tenants: bool,
    user_id: uuid.UUID,
    new_status: str | None,
    note: str | None,
    note_given: bool,
) -> FeedbackDB:
    """Mark as handled (or new again), and/or write a note to the sender."""
    try:
        feedback = _get(db, feedback_id, tenant_id, all_tenants, lock=True)
        if new_status is not None and new_status != feedback.status:
            feedback.status = new_status
            if new_status == "done":
                feedback.handled_at = datetime.now(timezone.utc)
                feedback.handled_by = user_id
            else:
                feedback.handled_at = None
                feedback.handled_by = None
        if note_given:
            feedback.note = _clip(note, 2000)
        db.commit()
        db.refresh(feedback)
        return feedback
    except Exception:
        db.rollback()
        raise
