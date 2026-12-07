"""Feedback from the people who use the app: problems, ideas and questions
for the developer."""

import uuid

from datetime import datetime, timezone

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, Integer, String, Text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


FEEDBACK_KINDS = ("problem", "idea", "question")
FEEDBACK_STATUSES = ("new", "done")


def _in(column: str, values: tuple[str, ...]) -> str:
    return "{} IN ({})".format(column, ", ".join(f"'{value}'" for value in values))


class FeedbackDB(Base):
    """One message sent with "Skicka feedback", with where in the app it was
    sent from. Read by the company's administrator (their own company) and
    the platform administrator (every company)."""

    __tablename__ = "feedback"
    __table_args__ = (
        CheckConstraint(_in("kind", FEEDBACK_KINDS), name="ck_feedback_kind"),
        CheckConstraint(_in("status", FEEDBACK_STATUSES), name="ck_feedback_status"),
        Index("ix_feedback_tenant_id_created_at", "tenant_id", "created_at"),
        Index("ix_feedback_created_at", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)

    # NULL when a platform administrator sends it.
    tenant_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("tenants.id", name="fk_feedback_tenant_id_tenants"), nullable=True,
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", name="fk_feedback_user_id_users"), nullable=False,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False,
    )

    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    message: Mapped[str] = mapped_column(Text, nullable=False)

    # Filled in by the app, so the developer can find the problem: the page
    # (address), the sender's role then, the app's version, the browser and
    # the screen size.
    page: Mapped[str | None] = mapped_column(String(300), nullable=True)
    role: Mapped[str] = mapped_column(String(32), nullable=False)
    app_version: Mapped[str | None] = mapped_column(String(64), nullable=True)
    user_agent: Mapped[str | None] = mapped_column(String(500), nullable=True)
    screen: Mapped[str | None] = mapped_column(String(32), nullable=True)

    # An optional picture (a screenshot or a photo), stored as WebP.
    image_file: Mapped[str | None] = mapped_column(String(100), nullable=True)
    image_width: Mapped[int | None] = mapped_column(Integer, nullable=True)
    image_height: Mapped[int | None] = mapped_column(Integer, nullable=True)

    status: Mapped[str] = mapped_column(String(16), nullable=False, default="new", server_default="new")
    handled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    handled_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", name="fk_feedback_handled_by_users"), nullable=True,
    )
    # The developer's answer or note, e.g. "Rättat i version 1.3".
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
