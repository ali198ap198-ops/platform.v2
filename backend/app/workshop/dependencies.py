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


def require_workshop_permission(permission: Permission, *alternatives: Permission):
    """Require `permission` (or one of `alternatives`) and a tenant-bound
    workshop user.

    Platform administrators hold every permission globally, but workshop
    data is tenant data: they are denied explicitly so these endpoints
    never grant cross-tenant access.
    """

    def checker(
        user: CurrentUser = Depends(require_permission(permission, *alternatives)),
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


# One dependency per permission, named after what it allows.
viewer = require_workshop_permission(Permission.VIEW_DATA)
job_worker = require_workshop_permission(Permission.WORK_ON_JOBS)
# Travel and photos on a job: whoever works on jobs, and the office that
# corrects them before invoicing. The service checks whose job it is.
job_editor = require_workshop_permission(Permission.WORK_ON_JOBS, Permission.MANAGE_WORK_ORDERS)
work_order_manager = require_workshop_permission(Permission.MANAGE_WORK_ORDERS)
invoicer = require_workshop_permission(Permission.INVOICE)
registry_manager = require_workshop_permission(Permission.MANAGE_REGISTRY)
parts_manager = require_workshop_permission(Permission.MANAGE_PARTS)
goods_receiver = require_workshop_permission(Permission.RECEIVE_GOODS)
stock_mover = require_workshop_permission(Permission.MOVE_STOCK)
stock_counter = require_workshop_permission(Permission.COUNT_STOCK)
count_approver = require_workshop_permission(Permission.APPROVE_COUNTS)
# Whoever manages parts or receives goods may buy them: suppliers and purchase orders.
purchaser = require_workshop_permission(Permission.MANAGE_PARTS, Permission.RECEIVE_GOODS)
