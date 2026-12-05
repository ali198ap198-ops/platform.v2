from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.tenants.models import Tenant, TenantCreate
from app.tenants.db_models import TenantDB


class TenantService:

    def create_tenant(
        self,
        db: Session,
        data: TenantCreate,
    ) -> Tenant:

        existing_slug = db.scalar(
            select(TenantDB).where(TenantDB.slug == data.slug)
        )

        if existing_slug:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="En kundmiljö med denna slug finns redan.",
            )

        existing_name = db.scalar(
            select(TenantDB).where(
                func.lower(TenantDB.name) == data.name.lower()
            )
        )

        if existing_name:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="En kundmiljö med detta namn finns redan.",
            )

        tenant = TenantDB(
            name=data.name,
            slug=data.slug,
        )

        db.add(tenant)

        try:
            db.commit()
            db.refresh(tenant)
        except IntegrityError:
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Kundmiljön finns redan.",
            )

        return Tenant(
            id=tenant.id,
            name=tenant.name,
            slug=tenant.slug,
            is_active=tenant.is_active,
            created_at=tenant.created_at,
        )

    def get_tenant(
        self,
        db: Session,
        tenant_id: str,
    ) -> Tenant | None:

        try:
            tenant_uuid = UUID(tenant_id)
        except ValueError:
            return None

        tenant = db.get(TenantDB, tenant_uuid)

        if tenant is None:
            return None

        return Tenant(
            id=tenant.id,
            name=tenant.name,
            slug=tenant.slug,
            is_active=tenant.is_active,
            created_at=tenant.created_at,
        )

    def list_tenants(self, db: Session) -> list[Tenant]:

        tenants = db.scalars(
            select(TenantDB)
        ).all()

        return [
            Tenant(
                id=tenant.id,
                name=tenant.name,
                slug=tenant.slug,
                is_active=tenant.is_active,
                created_at=tenant.created_at,
            )
            for tenant in tenants
        ]


tenant_service = TenantService()