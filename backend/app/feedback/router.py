"""Feedback for the developer: anyone signed in sends it, administrators
read and handle it."""

import uuid

from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Depends, File, Form, Query, Request, UploadFile, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.database import get_db
from app.feedback import service
from app.feedback.models import FeedbackDB
from app.security.dependencies import CurrentUser, get_current_user, require_permission
from app.security.models import UserDB
from app.security.permissions import Permission, UserRole, has_permission
from app.tenants.db_models import TenantDB
from app.workshop import part_images


router = APIRouter(prefix="/feedback", tags=["Feedback"])

administrator = require_permission(Permission.MANAGE_FEEDBACK)

FeedbackKind = Literal["problem", "idea", "question"]
FeedbackStatus = Literal["new", "done"]


class OwnFeedbackResponse(BaseModel):
    """What the sender sees of their own feedback."""
    id: uuid.UUID
    created_at: datetime
    kind: FeedbackKind
    message: str
    page: str | None
    has_image: bool
    status: FeedbackStatus
    handled_at: datetime | None
    note: str | None


class FeedbackResponse(OwnFeedbackResponse):
    tenant_id: uuid.UUID | None
    tenant_name: str | None
    user_id: uuid.UUID
    user_email: str
    role: str
    app_version: str | None
    user_agent: str | None
    screen: str | None
    image_width: int | None
    image_height: int | None
    handled_by: uuid.UUID | None


class FeedbackUpdate(BaseModel):
    status: FeedbackStatus | None = None
    note: str | None = Field(default=None, max_length=2000)


class FeedbackCount(BaseModel):
    new: int


def _own(feedback: FeedbackDB) -> dict:
    return {
        "id": feedback.id, "created_at": feedback.created_at, "kind": feedback.kind, "message": feedback.message,
        "page": feedback.page, "has_image": feedback.image_file is not None, "status": feedback.status,
        "handled_at": feedback.handled_at, "note": feedback.note,
    }


def _full(feedback: FeedbackDB, email: str, tenant_name: str | None) -> FeedbackResponse:
    return FeedbackResponse(
        **_own(feedback),
        tenant_id=feedback.tenant_id, tenant_name=tenant_name, user_id=feedback.user_id, user_email=email,
        role=feedback.role, app_version=feedback.app_version, user_agent=feedback.user_agent,
        screen=feedback.screen, image_width=feedback.image_width, image_height=feedback.image_height,
        handled_by=feedback.handled_by,
    )


def _tenant(user: CurrentUser) -> uuid.UUID | None:
    return uuid.UUID(user.tenant_id) if user.tenant_id else None


def _scope(user: CurrentUser, tenant_id: uuid.UUID | None = None) -> dict:
    """A customer administrator sees their own company; a platform
    administrator every company, or one with tenant_id."""
    if user.role == UserRole.PLATFORM_ADMIN:
        return {"tenant_id": tenant_id, "all_tenants": True}
    return {"tenant_id": _tenant(user), "all_tenants": False}


@router.post("", response_model=OwnFeedbackResponse, status_code=status.HTTP_201_CREATED)
def send_feedback(
    request: Request,
    kind: FeedbackKind = Form(default="problem"),
    message: str = Form(min_length=1, max_length=4000),
    page: str | None = Form(default=None, max_length=300),
    app_version: str | None = Form(default=None, max_length=64),
    screen: str | None = Form(default=None, max_length=32),
    file: UploadFile | None = File(default=None, description="A JPEG, PNG or WebP image, at most 15 MB"),
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(get_current_user),
):
    """A problem, an idea or a question, with where in the app it was sent
    from. Every signed-in user may send one."""
    image = file.file.read(part_images.MAX_UPLOAD_BYTES + 1) if file is not None else None
    feedback = service.send(
        db, tenant_id=_tenant(user), user_id=uuid.UUID(user.user_id), role=user.role.value, kind=kind,
        message=message, page=page, app_version=app_version, user_agent=request.headers.get("user-agent"),
        screen=screen, image=image or None,
    )
    return _own(feedback)


@router.get("/mine", response_model=list[OwnFeedbackResponse])
def my_feedback(
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(get_current_user),
):
    """The 20 latest the user sent, with whether they have been handled."""
    return [_own(feedback) for feedback in service.list_own(db, uuid.UUID(user.user_id))]


@router.get("", response_model=list[FeedbackResponse])
def list_feedback(
    status_filter: FeedbackStatus | None = Query(default=None, alias="status"),
    limit: int = Query(default=50, ge=1, le=200),
    before: datetime | None = Query(default=None, description="Only feedback older than this"),
    tenant_id: uuid.UUID | None = Query(default=None, description="Platform administrators: one tenant only"),
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(administrator),
):
    """Newest first."""
    rows = service.list_feedback(
        db, **_scope(user, tenant_id), status_filter=status_filter, limit=limit, before=before,
    )
    return [_full(feedback, email, tenant_name) for feedback, email, tenant_name in rows]


@router.get("/count", response_model=FeedbackCount)
def count_feedback(
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(administrator),
):
    """How many wait to be handled, for the menu."""
    return FeedbackCount(new=service.count_new(db, **_scope(user)))


@router.get(
    "/{feedback_id}/image",
    response_class=FileResponse,
    responses={200: {"content": {part_images.CONTENT_TYPE: {}}}},
)
def get_image(
    feedback_id: uuid.UUID,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(get_current_user),
):
    scope = _scope(user) if has_permission(user.role, Permission.MANAGE_FEEDBACK) else {
        "tenant_id": None, "all_tenants": False,
    }
    path = service.image_file(db, feedback_id, user_id=uuid.UUID(user.user_id), **scope)
    return FileResponse(
        path,
        media_type=part_images.CONTENT_TYPE,
        headers={"Cache-Control": "private, max-age=31536000, immutable", "Content-Disposition": "inline"},
    )


@router.patch("/{feedback_id}", response_model=FeedbackResponse)
def update_feedback(
    feedback_id: uuid.UUID,
    data: FeedbackUpdate,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(administrator),
):
    """Mark as handled ("done") or new again, and/or leave a note that the
    sender sees."""
    feedback = service.update(
        db, feedback_id, **_scope(user), user_id=uuid.UUID(user.user_id), new_status=data.status,
        note=data.note, note_given="note" in data.model_fields_set,
    )
    email = db.get(UserDB, feedback.user_id).email
    tenant = db.get(TenantDB, feedback.tenant_id) if feedback.tenant_id else None
    return _full(feedback, email, tenant.name if tenant else None)

