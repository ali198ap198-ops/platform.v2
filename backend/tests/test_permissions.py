import uuid

import pytest

from fastapi import HTTPException

from app.security.dependencies import CurrentUser, tenant_id_of
from app.security.permissions import (
    UserRole,
    Permission,
    has_permission,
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


def test_customer_admin_cannot_manage_tenants():
    assert not has_permission(
        UserRole.CUSTOMER_ADMIN,
        Permission.MANAGE_TENANTS,
    )


def test_tenant_id_of_returns_the_callers_tenant():
    tenant = uuid.uuid4()
    user = CurrentUser(user_id="u", role=UserRole.TECHNICIAN, tenant_id=str(tenant))

    assert tenant_id_of(user) == tenant


def test_tenant_id_of_rejects_user_without_tenant():
    user = CurrentUser(user_id="u", role=UserRole.PLATFORM_ADMIN, tenant_id=None)

    with pytest.raises(HTTPException) as error:
        tenant_id_of(user)

    assert error.value.status_code == 403
