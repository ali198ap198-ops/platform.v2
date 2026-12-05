
from enum import Enum


class UserRole(str, Enum):
    PLATFORM_ADMIN = "platform_admin"
    CUSTOMER_ADMIN = "customer_admin"
    TECHNICIAN = "technician"
    VIEWER = "viewer"


class Permission(str, Enum):
    MANAGE_TENANTS = "manage_tenants"
    MANAGE_USERS = "manage_users"
    VIEW_DATA = "view_data"
    USE_AI = "use_ai"
    MANAGE_KNOWLEDGE = "manage_knowledge"
    MANAGE_INTEGRATIONS = "manage_integrations"
    MANAGE_WORKSHOP = "manage_workshop"
    REGISTER_WITHDRAWALS = "register_withdrawals"


ROLE_DESCRIPTIONS = {
    UserRole.PLATFORM_ADMIN: "Central plattformsadministratör",
    UserRole.CUSTOMER_ADMIN: "Kundadministratör",
    UserRole.TECHNICIAN: "Tekniker",
    UserRole.VIEWER: "Läsbehörighet",
}


ROLE_PERMISSIONS = {
    UserRole.PLATFORM_ADMIN: set(Permission),

    UserRole.CUSTOMER_ADMIN: {
        Permission.MANAGE_USERS,
        Permission.VIEW_DATA,
        Permission.USE_AI,
        Permission.MANAGE_KNOWLEDGE,
        Permission.MANAGE_INTEGRATIONS,
        Permission.MANAGE_WORKSHOP,
        Permission.REGISTER_WITHDRAWALS,
    },

    UserRole.TECHNICIAN: {
        Permission.VIEW_DATA,
        Permission.USE_AI,
        Permission.REGISTER_WITHDRAWALS,
    },

    UserRole.VIEWER: {
        Permission.VIEW_DATA,
    },
}


def has_permission(
    role: UserRole,
    permission: Permission,
) -> bool:
    return permission in ROLE_PERMISSIONS.get(role, set())


def can_access_tenant(
    role: UserRole,
    user_tenant_id: str | None,
    requested_tenant_id: str,
) -> bool:
    if role == UserRole.PLATFORM_ADMIN:
        return True

    return (
        user_tenant_id is not None
        and user_tenant_id == requested_tenant_id
    )
