from uuid import UUID

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database import get_db
from app.security.auth import verify_access_token
from app.security.models import UserDB
from app.security.permissions import Permission, UserRole, has_permission
from app.security.session_service import account_is_usable


# auto_error=False so a missing header gives our own 401, not FastAPI's.
bearer_scheme = HTTPBearer(auto_error=False)


class CurrentUser:
    def __init__(
        self,
        user_id: str,
        role: UserRole,
        tenant_id: str | None = None,
    ):
        self.user_id = user_id
        self.role = role
        self.tenant_id = tenant_id


def _unauthorized(detail: str) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=detail,
        headers={"WWW-Authenticate": "Bearer"},
    )


def user_from_token(token: str, db: Session) -> CurrentUser:
    """The active user a valid access token belongs to, or 401."""
    user_id = verify_access_token(token)

    if user_id is None:
        raise _unauthorized("Ogiltig eller utgången token.")

    try:
        user_uuid = UUID(user_id)
    except ValueError:
        raise _unauthorized("Ogiltig användaridentitet.") from None

    user = db.scalar(select(UserDB).where(UserDB.id == user_uuid))

    # Read on every request, so deactivating a user or their company takes
    # effect at once, not when the token expires.
    if user is None or not account_is_usable(db, user):
        raise _unauthorized("Användaren finns inte eller är inaktiv.")

    try:
        role = UserRole(user.role)
    except ValueError:
        raise _unauthorized("Ogiltig användarroll.") from None

    return CurrentUser(
        user_id=str(user.id),
        role=role,
        tenant_id=str(user.tenant_id) if user.tenant_id else None,
    )


def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    db: Session = Depends(get_db),
) -> CurrentUser:
    """The signed-in user. The token is only read from the Authorization
    header, never from the URL, so it does not end up in access logs."""
    if credentials is None:
        raise _unauthorized("Autentisering krävs.")

    return user_from_token(credentials.credentials, db)


def require_permission(permission: Permission, *alternatives: Permission):
    """Require `permission`, or any one of `alternatives`."""
    accepted = (permission, *alternatives)

    def permission_checker(
        user: CurrentUser = Depends(get_current_user),
    ) -> CurrentUser:

        if not any(has_permission(user.role, each) for each in accepted):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Du saknar behörighet för denna åtgärd.",
            )

        return user

    return permission_checker


def tenant_id_of(user: CurrentUser) -> UUID:
    """The caller's tenant, or 403 for users without one."""
    if user.tenant_id is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Du måste tillhöra en kundmiljö.",
        )

    return UUID(user.tenant_id)
