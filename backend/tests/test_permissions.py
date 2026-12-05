
from app.security.permissions import (
    UserRole,
    Permission,
    has_permission,
    can_access_tenant,
)


def test_platform_admin_can_manage_tenants():
    assert has_permission(
        UserRole.PLATFORM_ADMIN,
        Permission.MANAGE_TENANTS,
    )


def test_viewer_cannot_use_ai():
    assert not has_permission(
        UserRole.VIEWER,
        Permission.USE_AI,
    )


def test_customer_admin_can_access_own_tenant():
    assert can_access_tenant(
        UserRole.CUSTOMER_ADMIN,
        "customer-1",
        "customer-1",
    )


def test_customer_admin_cannot_access_other_tenant():
    assert not can_access_tenant(
        UserRole.CUSTOMER_ADMIN,
        "customer-1",
        "customer-2",
    )


def test_platform_admin_can_access_any_tenant():
    assert can_access_tenant(
        UserRole.PLATFORM_ADMIN,
        None,
        "customer-2",
    )
