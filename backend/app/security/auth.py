"""Access tokens: short-lived JWTs sent in the Authorization header."""

import uuid

from datetime import datetime, timedelta, timezone

import jwt

from app.core.config import settings


ALGORITHM = "HS256"
ACCESS_TOKEN_TYPE = "access"
_REQUIRED_CLAIMS = ["sub", "exp", "iat", "typ"]


def create_access_token(user_id: str) -> str:
    issued_at = datetime.now(timezone.utc)

    payload = {
        "sub": user_id,
        "typ": ACCESS_TOKEN_TYPE,
        "iat": issued_at,
        "exp": issued_at + timedelta(minutes=settings.ACCESS_TOKEN_MINUTES),
        "jti": uuid.uuid4().hex,
    }

    return jwt.encode(payload, settings.JWT_SECRET_KEY, algorithm=ALGORITHM)


def verify_access_token(token: str) -> str | None:
    """The user id of a valid, unexpired access token, else None."""
    try:
        payload = jwt.decode(
            token,
            settings.JWT_SECRET_KEY,
            algorithms=[ALGORITHM],
            options={"require": _REQUIRED_CLAIMS},
        )
    except jwt.InvalidTokenError:
        return None

    if payload.get("typ") != ACCESS_TOKEN_TYPE:
        return None

    user_id = payload.get("sub")

    if not isinstance(user_id, str) or not user_id:
        return None

    return user_id
