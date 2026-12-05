"""Who is calling a workshop endpoint, resolved once per request."""

import uuid

from dataclasses import dataclass

from fastapi import Depends, HTTPException, status

from app.security.dependencies import CurrentUser, require_permission
from app.security.permissions import Permission, UserRole


@dataclass(frozen=True)
class WorkshopActor:
    """The signed-in user, always bound to one tenant."""

    tenant_id: uuid.UUID
    user_id: uuid.UUID
    role: str


def require_workshop_permission(permission: Permission):
    """Require `permission` and a tenant-bound workshop user.

    Platform administrators hold every permission globally, but workshop
    data is tenant data: they are denied explicitly so these endpoints
    never grant cross-tenant access.
    """

    def checker(
        user: CurrentUser = Depends(require_permission(permission)),
    ) -> WorkshopActor:

        if user.role == UserRole.PLATFORM_ADMIN:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Platform administrators cannot access workshop data",
            )

        if not user.tenant_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="User has no assigned tenant",
            )

        return WorkshopActor(
            tenant_id=uuid.UUID(user.tenant_id),
            user_id=uuid.UUID(user.user_id),
            role=UserRole(user.role).value,
        )

    return checker


# The permission levels used by the workshop endpoints.
viewer = require_workshop_permission(Permission.VIEW_DATA)
worker = require_workshop_permission(Permission.REGISTER_WITHDRAWALS)
manager = require_workshop_permission(Permission.MANAGE_WORKSHOP)
