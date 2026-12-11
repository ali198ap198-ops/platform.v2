"""Requests sent from the public website (havra.se): someone wants a demo,
wants to register their company, or has a question. Read and handled by
the platform administrator."""

import uuid

from datetime import datetime, timezone

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, String, Text
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


REQUEST_KINDS = ("demo", "register", "contact")
REQUEST_STATUSES = ("new", "done")


def _in(column: str, values: tuple[str, ...]) -> str:
    return "{} IN ({})".format(column, ", ".join(f"'{value}'" for value in values))


class ContactRequestDB(Base):
    """One form sent from the website. Not tenant data: nobody has an
    account yet. The sender's IP address is kept for one day, only to
    limit how many requests one address can send."""

    __tablename__ = "contact_requests"
    __table_args__ = (
        CheckConstraint(_in("kind", REQUEST_KINDS), name="ck_contact_requests_kind"),
        CheckConstraint(_in("status", REQUEST_STATUSES), name="ck_contact_requests_status"),
        Index("ix_contact_requests_created_at", "created_at"),
        Index("ix_contact_requests_ip_created_at", "ip_address", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False,
    )
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    company: Mapped[str | None] = mapped_column(String(200), nullable=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    email: Mapped[str] = mapped_column(String(255), nullable=False)
    phone: Mapped[str | None] = mapped_column(String(50), nullable=True)
    message: Mapped[str | None] = mapped_column(Text, nullable=True)
    # The rest of the form as sent: number of users, ERP, what they want
    # to use, a preferred time. Short texts only (checked on the way in).
    details: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    # Cleared after a day (see service.RETENTION_OF_IP).
    ip_address: Mapped[str | None] = mapped_column(String(45), nullable=True)

    status: Mapped[str] = mapped_column(String(16), nullable=False, default="new", server_default="new")
    handled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    handled_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", name="fk_contact_requests_handled_by_users"), nullable=True,
    )
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
