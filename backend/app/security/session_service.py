"""Signing in and out: passwords, login throttling and refresh tokens.

A session is a pair of tokens. The access token (JWT, minutes) goes in the
Authorization header. The refresh token (random, days) lives in an
httpOnly cookie, is stored only as a hash, and is replaced on every use.

A replaced refresh token that comes back is treated as copied, and every
session of the user ends. Two browser tabs that refresh at the same moment
both send the same cookie, and a request whose answer was lost is sent
again with the old cookie; so within REFRESH_REUSE_GRACE of the
replacement, and only while the replacement is still valid, a replaced
token gets a new pair of tokens instead.
"""

import hashlib
import secrets
import uuid

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session

from app.audit.service import AuditAction, record
from app.core.config import settings
from app.security.auth import create_access_token
from app.security.models import LoginAttemptDB, RefreshTokenDB, UserDB
from app.security.password import (
    hash_password,
    spend_verification_time,
    verify_password,
)
from app.tenants.db_models import TenantDB


LOGIN_ATTEMPT_RETENTION = timedelta(days=1)
REFRESH_REUSE_GRACE = timedelta(seconds=30)


class LoginFailed(Exception):
    """Wrong e-mail address or password, or an inactive account."""


class LoginThrottled(Exception):
    def __init__(self, retry_after_seconds: int):
        super().__init__("Too many failed logins")
        self.retry_after_seconds = retry_after_seconds


class RefreshFailed(Exception):
    """The refresh token is unknown, expired, revoked or already used."""


@dataclass
class IssuedSession:
    user: UserDB
    access_token: str
    refresh_token: str


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def normalize_email(email: str) -> str:
    return email.strip().lower()


def account_is_usable(db: Session, user: UserDB) -> bool:
    """Active user, and an active tenant for tenant users."""
    if not user.is_active:
        return False
    if user.tenant_id is None:
        return True
    tenant = db.get(TenantDB, user.tenant_id)
    return tenant is not None and tenant.is_active


def _issue(db: Session, user: UserDB, replaces: RefreshTokenDB | None = None) -> IssuedSession:
    """A new pair of tokens. Expired refresh tokens of every user are
    deleted on the way, since they can no longer be used or reused."""
    db.execute(delete(RefreshTokenDB).where(RefreshTokenDB.expires_at < _now()))

    refresh_token = secrets.token_urlsafe(32)
    row = RefreshTokenDB(
        user_id=user.id,
        token_hash=_hash_token(refresh_token),
        expires_at=_now() + timedelta(days=settings.REFRESH_TOKEN_DAYS),
    )
    db.add(row)

    if replaces is not None:
        db.flush()
        replaces.revoked_at = _now()
        replaces.replaced_by_id = row.id

    return IssuedSession(
        user=user,
        access_token=create_access_token(str(user.id)),
        refresh_token=refresh_token,
    )


def _failures_since(db: Session, column, value: str, since: datetime):
    return db.execute(
        select(func.count(), func.min(LoginAttemptDB.created_at)).where(
            column == value,
            LoginAttemptDB.succeeded.is_(False),
            LoginAttemptDB.created_at > since,
        )
    ).one()


def _throttle(db: Session, email: str, ip_address: str) -> None:
    """Refuse the attempt while too many recent ones have failed.

    Per e-mail address, failures before the last successful login do not
    count, so the owner signing in clears their own counter.
    """
    window = timedelta(minutes=settings.LOGIN_WINDOW_MINUTES)
    window_start = _now() - window

    last_success = db.scalar(
        select(func.max(LoginAttemptDB.created_at)).where(
            LoginAttemptDB.email == email,
            LoginAttemptDB.succeeded.is_(True),
        )
    )
    since = max(window_start, last_success) if last_success else window_start

    for (count, oldest), limit in (
        (_failures_since(db, LoginAttemptDB.email, email, since),
         settings.LOGIN_MAX_FAILURES_PER_EMAIL),
        (_failures_since(db, LoginAttemptDB.ip_address, ip_address, window_start),
         settings.LOGIN_MAX_FAILURES_PER_IP),
    ):
        if count >= limit:
            retry_after = int((oldest + window - _now()).total_seconds()) + 1
            raise LoginThrottled(max(1, retry_after))


def _record_attempt(db: Session, email: str, ip_address: str, succeeded: bool) -> None:
    db.execute(
        delete(LoginAttemptDB).where(
            LoginAttemptDB.created_at < _now() - LOGIN_ATTEMPT_RETENTION
        )
    )
    db.add(LoginAttemptDB(email=email, ip_address=ip_address, succeeded=succeeded))


def _replaced_moments_ago(db: Session, stored: RefreshTokenDB) -> bool:
    """Replaced within REFRESH_REUSE_GRACE, by a token that is still valid."""
    if stored.replaced_by_id is None or stored.revoked_at is None:
        return False
    if stored.revoked_at < _now() - REFRESH_REUSE_GRACE:
        return False
    replacement = db.get(RefreshTokenDB, stored.replaced_by_id)
    return (
        replacement is not None
        and replacement.revoked_at is None
        and replacement.expires_at > _now()
    )


class SessionService:

    @staticmethod
    def login(db: Session, email: str, password: str, ip_address: str) -> IssuedSession:
        email = normalize_email(email)

        try:
            _throttle(db, email, ip_address)

            user = db.scalar(select(UserDB).where(UserDB.email == email))

            if user is None:
                spend_verification_time(password)
                valid = False
            else:
                valid = verify_password(password, user.hashed_password)

            if not valid or not account_is_usable(db, user):
                _record_attempt(db, email, ip_address, succeeded=False)
                db.commit()
                raise LoginFailed()

            _record_attempt(db, email, ip_address, succeeded=True)
            issued = _issue(db, user)
            db.commit()
            return issued

        except Exception:
            db.rollback()
            raise

    @staticmethod
    def refresh(db: Session, refresh_token: str) -> IssuedSession:
        """Replace a refresh token with a new pair of tokens."""
        try:
            stored = db.scalar(
                select(RefreshTokenDB)
                .where(RefreshTokenDB.token_hash == _hash_token(refresh_token))
                .with_for_update()
            )

            if stored is None:
                raise RefreshFailed()

            concurrent = stored.revoked_at is not None and _replaced_moments_ago(db, stored)

            if stored.revoked_at is not None and not concurrent:
                # A used token came back: someone has a copy. End every
                # session of the user.
                SessionService.revoke_all(db, stored.user_id)
                owner = db.get(UserDB, stored.user_id)
                record(db, AuditAction.SESSION_REUSE_DETECTED,
                       tenant_id=owner.tenant_id if owner else None, actor_id=None,
                       entity_type="user", entity_id=stored.user_id,
                       details={"email": owner.email if owner else None})
                db.commit()
                raise RefreshFailed()

            user = db.get(UserDB, stored.user_id)

            if stored.expires_at <= _now() or user is None or not account_is_usable(db, user):
                if stored.revoked_at is None:
                    stored.revoked_at = _now()
                db.commit()
                raise RefreshFailed()

            # A concurrent refresh keeps the first replacement as the one
            # recorded; it only gets a pair of its own.
            issued = _issue(db, user, replaces=None if concurrent else stored)
            db.commit()
            return issued

        except Exception:
            db.rollback()
            raise

    @staticmethod
    def logout(db: Session, refresh_token: str) -> None:
        db.execute(
            update(RefreshTokenDB)
            .where(
                RefreshTokenDB.token_hash == _hash_token(refresh_token),
                RefreshTokenDB.revoked_at.is_(None),
            )
            .values(revoked_at=_now())
        )
        db.commit()

    @staticmethod
    def revoke_all(db: Session, user_id: uuid.UUID) -> None:
        """End every session of the user. The caller commits."""
        db.execute(
            update(RefreshTokenDB)
            .where(
                RefreshTokenDB.user_id == user_id,
                RefreshTokenDB.revoked_at.is_(None),
            )
            .values(revoked_at=_now())
        )

    @staticmethod
    def change_password(
        db: Session,
        user: UserDB,
        current_password: str,
        new_password: str,
    ) -> IssuedSession:
        """Change the password, end all other sessions, start a new one."""
        if not verify_password(current_password, user.hashed_password):
            raise LoginFailed()

        try:
            user.hashed_password = hash_password(new_password)
            record(db, AuditAction.USER_PASSWORD_CHANGED, tenant_id=user.tenant_id,
                   actor_id=user.id, entity_type="user", entity_id=user.id,
                   details={"email": user.email})
            SessionService.revoke_all(db, user.id)
            issued = _issue(db, user)
            db.commit()
            return issued
        except Exception:
            db.rollback()
            raise


session_service = SessionService()
