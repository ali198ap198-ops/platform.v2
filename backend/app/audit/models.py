"""The audit log: who changed users, roles, prices and approvals, and when."""

import uuid

from datetime import datetime, timezone

from sqlalchemy import DateTime, ForeignKey, Index, String, text
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class AuditLogDB(Base):
    """One change, written in the same transaction as the change itself.

    Rows are never changed or deleted: a database trigger refuses UPDATE and
    DELETE (migration 6b3e0f2c9a71).
    """

    __tablename__ = "audit_log"
    __table_args__ = (
        Index("ix_audit_log_tenant_id_created_at", "tenant_id", "created_at"),
        Index("ix_audit_log_entity", "entity_type", "entity_id"),
        Index("ix_audit_log_created_at", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
    )

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )

    # The tenant the change belongs to; NULL for platform-wide changes.
    tenant_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("tenants.id", name="fk_audit_log_tenant_id_tenants"),
        nullable=True,
    )

    # Who made the change; NULL for a server command (python -m app.manage).
    actor_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", name="fk_audit_log_actor_id_users"),
        nullable=True,
    )

    # For example "user.role_changed"; see app/audit/service.py.
    action: Mapped[str] = mapped_column(String(64), nullable=False)

    entity_type: Mapped[str] = mapped_column(String(32), nullable=False)
    entity_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)

    # What changed, for example {"from": "technician", "to": "warehouse"}.
    details: Mapped[dict] = mapped_column(
        JSONB,
        nullable=False,
        default=dict,
        server_default=text("'{}'::jsonb"),
    )

    # The X-Request-ID of the API call, to find it in the logs.
    request_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
