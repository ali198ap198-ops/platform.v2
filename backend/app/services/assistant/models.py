"""Action proposals the assistant prepared, waiting for the user.

A proposal is only a record of what would be done: making one changes no
workshop data. It is carried out once, by the user it was made for, when
they press "Godkänn och utför" (services/assistant/proposals.py).
"""

import uuid

from datetime import datetime, timezone

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, String, Text
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


PROPOSAL_KINDS = ("stock_count", "work_order", "work_text")
PROPOSAL_STATUSES = ("pending", "executed", "cancelled")


def _in(column: str, values: tuple[str, ...]) -> str:
    return "{} IN ({})".format(column, ", ".join(f"'{value}'" for value in values))


class AssistantProposalDB(Base):
    __tablename__ = "assistant_proposals"
    __table_args__ = (
        CheckConstraint(_in("kind", PROPOSAL_KINDS), name="ck_assistant_proposals_kind"),
        CheckConstraint(_in("status", PROPOSAL_STATUSES), name="ck_assistant_proposals_status"),
        CheckConstraint(
            "(status = 'executed') = (executed_at IS NOT NULL)",
            name="ck_assistant_proposals_executed",
        ),
        Index("ix_assistant_proposals_tenant_id_created_at", "tenant_id", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("tenants.id", name="fk_assistant_proposals_tenant_id_tenants"),
        nullable=False,
    )
    # The user it was made for: the only one who may carry it out.
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", name="fk_assistant_proposals_user_id_users"), nullable=False,
    )
    kind: Mapped[str] = mapped_column(String(20), nullable=False)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="pending")
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    summary: Mapped[str] = mapped_column(Text, nullable=False)
    # What the user sees before approving, and exactly what will be done.
    preview: Mapped[list] = mapped_column(JSONB, nullable=False)
    params: Mapped[dict] = mapped_column(JSONB, nullable=False)
    sources: Mapped[list] = mapped_column(JSONB, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False,
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    executed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # What was created or changed: {"kind", "id", "label"}.
    result: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
