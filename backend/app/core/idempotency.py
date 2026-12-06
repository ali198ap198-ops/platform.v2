"""Idempotency keys for every writing endpoint.

A client that may send the same change twice (the offline sync queue, or a
retry after a lost answer) sends an `Idempotency-Key` header, a UUID of its
own choosing, with a POST, PUT, PATCH or DELETE. The change is then made at
most once per user and key:

- The first request runs as usual. A record of the key is written in the
  same database transaction as the change (`before_commit` below), so the
  key is recorded exactly when the change is, also when a service rolls
  back and retries. The answer is stored with the record before it is sent
  (`IdempotencyMiddleware`).
- A repeated request with the same key gets the stored answer again with
  `Idempotent-Replayed: true`, and nothing is changed. If the change is
  saved but its answer is not (yet) stored, it gets 409 with
  `Idempotent-Replayed: true`: the change has been made.
- The same key with a different request (another method, path or JSON
  body) is refused with 409. Multipart bodies (photos) are not compared,
  since the boundary differs each time the same form is sent.
- Two identical requests at the same moment: the second one's transaction
  fails on the unique key, so its change is rolled back and it answers 409;
  sent again, it gets the stored answer.

A request that fails before its transaction commits leaves no record, so
sending it again runs it again. Records are kept for RETENTION_DAYS and
deleted when the same user writes after that. Requests without a signed-in
user (sign-in, refresh) are not recorded. The goods receipt and stock
transfer endpoints keep their own stronger keys (`handles_own_idempotency`).
"""

import hashlib
import logging
import uuid

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

from fastapi import Depends, HTTPException, Request, status
from fastapi.responses import JSONResponse, Response
from sqlalchemy import (
    DateTime, ForeignKey, Index, Integer, LargeBinary, String, UniqueConstraint, delete, event, select, update,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.engine import Connection, Engine
from sqlalchemy.orm import Mapped, Session, mapped_column
from starlette.concurrency import run_in_threadpool
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.database import Base, get_db


logger = logging.getLogger("faltkoll.idempotency")

HEADER = "Idempotency-Key"
REPLAYED_HEADER = "Idempotent-Replayed"
WRITE_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})
RETENTION_DAYS = 30
# Answers larger than this are not stored; a repeat then gets the 409 that
# says the change was made.
MAX_STORED_BODY = 1_000_000

KEY_REUSED = "The Idempotency-Key was already used for a different request"
ALREADY_SAVED = "The change was already saved"
KEY_NOT_UUID = "Idempotency-Key must be a UUID"

_SCOPE_KEY = "faltkoll.idempotency"
_SESSION_KEY = "faltkoll.idempotency"
_OWN_IDEMPOTENCY = "_handles_own_idempotency"


class IdempotencyRecordDB(Base):
    """One change made with an Idempotency-Key, and the answer it got."""

    __tablename__ = "idempotency_records"
    __table_args__ = (
        UniqueConstraint("user_id", "key", name="uq_idempotency_records_user_key"),
        Index("ix_idempotency_records_created_at", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", name="fk_idempotency_records_user_id_users", ondelete="CASCADE"),
        nullable=False,
    )
    tenant_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("tenants.id", name="fk_idempotency_records_tenant_id_tenants", ondelete="CASCADE"),
        nullable=True,
    )
    key: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    method: Mapped[str] = mapped_column(String(8), nullable=False)
    path: Mapped[str] = mapped_column(String(500), nullable=False)
    # SHA-256 of the method, path, query and JSON body.
    request_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc),
    )
    # The answer, once stored.
    status_code: Mapped[int | None] = mapped_column(Integer, nullable=True)
    response_body: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True)
    response_media_type: Mapped[str | None] = mapped_column(String(100), nullable=True)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


def handles_own_idempotency(endpoint: Callable) -> Callable:
    """Mark an endpoint that reads Idempotency-Key itself."""
    setattr(endpoint, _OWN_IDEMPOTENCY, True)
    return endpoint


@dataclass
class _Pending:
    """A key to record with the next commit of the request's session."""

    user_id: uuid.UUID
    tenant_id: uuid.UUID | None
    key: uuid.UUID
    method: str
    path: str
    request_hash: str
    bind: Engine | Connection
    # Added to the session in the transaction now running.
    added: bool = False
    # Committed together with the change.
    committed: bool = False


class Replay(Exception):
    """Raised by the guard to answer a repeated request."""

    def __init__(self, record: IdempotencyRecordDB):
        self.status_code = record.status_code
        self.body = record.response_body
        self.media_type = record.response_media_type


def replay_response(_request: Request, exc: Exception) -> Response:
    assert isinstance(exc, Replay)
    headers = {REPLAYED_HEADER: "true"}
    if exc.status_code is None or exc.body is None:
        return JSONResponse(status_code=status.HTTP_409_CONFLICT, content={"detail": ALREADY_SAVED}, headers=headers)
    return Response(content=exc.body, status_code=exc.status_code, media_type=exc.media_type, headers=headers)


def _fingerprint(method: str, path: str, query: str, body: bytes | None) -> str:
    digest = hashlib.sha256()
    digest.update(f"{method} {path}?{query}\n".encode())
    if body:
        digest.update(body)
    return digest.hexdigest()


def _bearer_token(request: Request) -> str | None:
    scheme, _, token = request.headers.get("Authorization", "").partition(" ")
    if scheme.lower() != "bearer":
        return None
    return token.strip() or None


def _lookup(db: Session, user_id: uuid.UUID, key: uuid.UUID) -> IdempotencyRecordDB | None:
    return db.scalar(
        select(IdempotencyRecordDB).where(IdempotencyRecordDB.user_id == user_id, IdempotencyRecordDB.key == key)
    )


async def idempotency_guard(request: Request, db: Session = Depends(get_db)) -> None:
    """App-wide dependency: answers a repeated request from its record, or
    arranges for the key to be recorded with the change."""
    if request.method not in WRITE_METHODS:
        return
    raw = request.headers.get(HEADER)
    if raw is None:
        return
    endpoint = getattr(request.scope.get("route"), "endpoint", None)
    if getattr(endpoint, _OWN_IDEMPOTENCY, False):
        return
    try:
        key = uuid.UUID(raw)
    except ValueError:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=KEY_NOT_UUID) from None
    token = _bearer_token(request)
    if token is None:
        return

    # Imported here: the security package imports the database models.
    from app.security.dependencies import user_from_token

    user = await run_in_threadpool(user_from_token, token, db)
    content_type = request.headers.get("Content-Type", "")
    body = None if content_type.startswith("multipart/") else await request.body()
    request_hash = _fingerprint(request.method, request.url.path, request.url.query, body)
    user_id = uuid.UUID(user.user_id)

    existing = await run_in_threadpool(_lookup, db, user_id, key)
    if existing is not None:
        if existing.request_hash != request_hash:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=KEY_REUSED)
        raise Replay(existing)

    pending = _Pending(
        user_id=user_id,
        tenant_id=uuid.UUID(user.tenant_id) if user.tenant_id else None,
        key=key,
        method=request.method,
        path=request.url.path[:500],
        request_hash=request_hash,
        bind=db.get_bind(),
    )
    db.info[_SESSION_KEY] = pending
    holder = request.scope.get(_SCOPE_KEY)
    if isinstance(holder, dict):
        holder["pending"] = pending


@event.listens_for(Session, "before_commit")
def _record_key(session: Session) -> None:
    pending = session.info.get(_SESSION_KEY)
    if not isinstance(pending, _Pending) or pending.committed or pending.added:
        return
    session.execute(
        delete(IdempotencyRecordDB).where(
            IdempotencyRecordDB.user_id == pending.user_id,
            IdempotencyRecordDB.created_at < datetime.now(timezone.utc) - timedelta(days=RETENTION_DAYS),
        )
    )
    session.add(IdempotencyRecordDB(
        user_id=pending.user_id, tenant_id=pending.tenant_id, key=pending.key,
        method=pending.method, path=pending.path, request_hash=pending.request_hash,
    ))
    pending.added = True


@event.listens_for(Session, "after_commit")
def _key_committed(session: Session) -> None:
    pending = session.info.get(_SESSION_KEY)
    if isinstance(pending, _Pending) and pending.added:
        pending.committed = True


@event.listens_for(Session, "after_soft_rollback")
def _key_rolled_back(session: Session, _previous_transaction) -> None:
    pending = session.info.get(_SESSION_KEY)
    if isinstance(pending, _Pending) and not pending.committed:
        # Added again with the next commit, if the service retries.
        pending.added = False


def _store_answer(pending: _Pending, status_code: int, body: bytes | None, media_type: str | None) -> None:
    with Session(bind=pending.bind) as session:
        session.execute(
            update(IdempotencyRecordDB)
            .where(IdempotencyRecordDB.user_id == pending.user_id, IdempotencyRecordDB.key == pending.key)
            .values(
                status_code=status_code,
                response_body=body,
                response_media_type=media_type,
                completed_at=datetime.now(timezone.utc),
            )
        )
        session.commit()


class IdempotencyMiddleware:
    """Stores the answer to a recorded change before it is sent, so that a
    repeat gets the same answer. Only requests with an Idempotency-Key are
    buffered; every other request passes straight through."""

    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["method"] not in WRITE_METHODS:
            await self.app(scope, receive, send)
            return
        headers = {name.lower(): value for name, value in scope.get("headers", [])}
        if HEADER.lower().encode() not in headers:
            await self.app(scope, receive, send)
            return

        holder: dict[str, Any] = {}
        scope[_SCOPE_KEY] = holder
        start: Message | None = None
        chunks: list[bytes] = []

        async def buffered_send(message: Message) -> None:
            nonlocal start
            if message["type"] == "http.response.start":
                start = message
                return
            if message["type"] != "http.response.body":
                await send(message)
                return
            chunks.append(message.get("body", b""))
            if message.get("more_body", False):
                return
            assert start is not None
            pending = holder.get("pending")
            if isinstance(pending, _Pending) and pending.committed:
                body = b"".join(chunks)
                media_type = None
                for name, value in start.get("headers", []):
                    if name.lower() == b"content-type":
                        media_type = value.decode("latin-1")[:100]
                try:
                    await run_in_threadpool(
                        _store_answer, pending, start["status"],
                        body if len(body) <= MAX_STORED_BODY else None, media_type,
                    )
                except Exception:
                    # The change is saved; a repeat gets 409 "already saved".
                    logger.exception("could not store the answer for an idempotency key")
            await send(start)
            await send({"type": "http.response.body", "body": b"".join(chunks), "more_body": False})

        await self.app(scope, receive, buffered_send)
