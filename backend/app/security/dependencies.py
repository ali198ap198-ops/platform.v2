
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database import get_db
from app.security.models import UserDB
from app.security.auth import verify_access_token

from app.security.permissions import (
    UserRole,
    Permission,
    has_permission,
    can_access_tenant,
)

oauth2_scheme = HTTPBearer()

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



def get_current_user(
    token: str | None = None,
    credentials: HTTPAuthorizationCredentials | None = Depends(oauth2_scheme),
    db: Session = Depends(get_db),
) -> CurrentUser:

    if token is None:
        if credentials is None:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Autentisering krävs.",
            )
        token = credentials.credentials

    user_id = verify_access_token(token)

    if user_id is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Ogiltig eller utgången token.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    try:
        user_uuid = UUID(user_id)
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Ogiltig användaridentitet.",
        )

    user = db.scalar(
        select(UserDB).where(UserDB.id == user_uuid)
    )

    if user is None or not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Användaren finns inte eller är inaktiv.",
        )

    try:
        role = UserRole(user.role)
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Ogiltig användarroll.",
        )

    return CurrentUser(
        user_id=str(user.id),
        role=role,
        tenant_id=str(user.tenant_id) if user.tenant_id else None,
    )



def get_viewer_user() -> CurrentUser:
    return CurrentUser(
        user_id="test-viewer",
        role=UserRole.VIEWER,
        tenant_id="customer-1",
    )


def require_permission(
    permission: Permission,
    user_dependency=get_current_user,
):
    def permission_checker(
        user: CurrentUser = Depends(user_dependency)
    ) -> CurrentUser:

        if not has_permission(user.role, permission):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Du saknar behörighet för denna åtgärd.",
            )

        return user

    return permission_checker


def require_tenant_access():
    def tenant_checker(
        tenant_id: str,
        user: CurrentUser = Depends(get_current_user),
    ) -> CurrentUser:

        if not can_access_tenant(
            user.role,
            user.tenant_id,
            tenant_id,
        ):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Du saknar åtkomst till denna kundmiljö.",
            )

        return user

    return tenant_checker


def require_tenant_access_for_customer_admin():
    def tenant_checker(
        tenant_id: str,
        user: CurrentUser = Depends(get_current_user),
    ) -> CurrentUser:

        if user.role != UserRole.CUSTOMER_ADMIN:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Endast kundadministratörer har åtkomst.",
            )

        if not can_access_tenant(
            user.role,
            user.tenant_id,
            tenant_id,
        ):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Du saknar åtkomst till denna kundmiljö.",
            )

        return user

    return tenant_checker


def get_customer_admin_user() -> CurrentUser:
    return CurrentUser(
        user_id="test-customer-admin",
        role=UserRole.CUSTOMER_ADMIN,
        tenant_id="customer-1",
    )