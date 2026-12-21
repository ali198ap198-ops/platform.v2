"""Reading the audit log. Administrators only; there is no way to change it."""

import uuid

from datetime import datetime

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.audit.service import AuditAction, list_entries
from app.database import get_db
from app.security.dependencies import CurrentUser, require_permission, tenant_id_of
from app.security.permissions import Permission, UserRole


router = APIRouter(prefix="/audit-log", tags=["Audit log"])

administrator = require_permission(Permission.VIEW_AUDIT_LOG)


class AuditEntryResponse(BaseModel):
    id: uuid.UUID
    created_at: datetime
    tenant_id: uuid.UUID | None
    actor_id: uuid.UUID | None
    actor_email: str | None
    action: str
    entity_type: str
    entity_id: uuid.UUID | None
    details: dict
    request_id: str | None


@router.get("", response_model=list[AuditEntryResponse])
def get_audit_log(
    limit: int = Query(default=50, ge=1, le=200),
    before: datetime | None = Query(default=None, description="Only entries older than this"),
    action: list[AuditAction] | None = Query(default=None, description="One or more actions"),
    entity_type: str | None = Query(default=None, max_length=32),
    entity_id: uuid.UUID | None = None,
    tenant_id: uuid.UUID | None = Query(
        default=None, description="Platform administrators: one tenant only",
    ),
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(administrator),
):
    """Newest first. A customer administrator sees their own tenant; a
    platform administrator sees everything, or one tenant with tenant_id."""
    platform = user.role == UserRole.PLATFORM_ADMIN
    rows = list_entries(
        db,
        tenant_id=tenant_id if platform else tenant_id_of(user),
        all_tenants=platform,
        limit=limit,
        before=before,
        actions=[item.value for item in action] if action else None,
        entity_type=entity_type,
        entity_id=entity_id,
    )
    return [
        AuditEntryResponse(
            id=entry.id,
            created_at=entry.created_at,
            tenant_id=entry.tenant_id,
            actor_id=entry.actor_id,
            actor_email=email,
            action=entry.action,
            entity_type=entry.entity_type,
            entity_id=entry.entity_id,
            details=entry.details,
            request_id=entry.request_id,
        )
        for entry, email in rows
    ]
