"""Tenants (customer environments). Platform administrators only."""

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.database import get_db
from app.security.dependencies import CurrentUser, require_permission
from app.security.permissions import Permission
from app.tenants.models import Tenant, TenantCreate
from app.tenants.service import tenant_service


router = APIRouter(prefix="/tenants", tags=["Tenants"])

platform_admin = require_permission(Permission.MANAGE_TENANTS)


@router.post("")
def create_tenant(
    data: TenantCreate,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(platform_admin),
):
    tenant = tenant_service.create_tenant(db, data, actor_id=UUID(user.user_id))

    return {
        "message": "Kundmiljö skapad",
        "tenant": tenant,
    }


@router.get("", response_model=list[Tenant])
def list_tenants(
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(platform_admin),
):
    return tenant_service.list_tenants(db)


@router.get("/{tenant_id}", response_model=Tenant)
def get_tenant(
    tenant_id: UUID,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(platform_admin),
):
    tenant = tenant_service.get_tenant(db, tenant_id)

    if tenant is None:
        raise HTTPException(status_code=404, detail="Kundmiljön hittades inte")

    return tenant
