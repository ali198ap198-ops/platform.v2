import uuid

from fastapi import APIRouter, Depends, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.workshop import schemas
from app.workshop.dependencies import WorkshopActor, parts_manager, viewer
from app.workshop.parts_service import parts_service


router = APIRouter(prefix="/parts")


@router.post(
    "",
    response_model=schemas.PartResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_part(
    data: schemas.PartCreate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(parts_manager),
):
    return parts_service.create_part(
        db=db, tenant_id=actor.tenant_id, data=data, created_by=actor.user_id,
    )


@router.get("", response_model=list[schemas.PartResponse])
def get_parts(
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    return parts_service.get_parts(db=db, tenant_id=actor.tenant_id)


@router.patch("/{part_id}", response_model=schemas.PartResponse)
def update_part(
    part_id: uuid.UUID,
    data: schemas.PartUpdate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(parts_manager),
):
    """Name, description, price and shelf location."""
    return parts_service.update_part(db, actor.tenant_id, part_id, data, actor.user_id)


@router.get("/{part_id}/numbers", response_model=list[schemas.PartNumberResponse])
def get_part_numbers(
    part_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    return parts_service.get_part_numbers(
        db=db, tenant_id=actor.tenant_id, part_id=part_id,
    )


@router.post(
    "/{part_id}/aliases",
    response_model=schemas.PartNumberResponse,
    status_code=status.HTTP_201_CREATED,
)
def add_part_alias(
    part_id: uuid.UUID,
    data: schemas.PartAliasCreate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(parts_manager),
):
    return parts_service.add_alias(
        db=db,
        tenant_id=actor.tenant_id,
        part_id=part_id,
        user_id=actor.user_id,
        data=data,
    )


@router.post(
    "/{part_id}/numbers/{number_id}/retire",
    response_model=schemas.PartNumberResponse,
)
def retire_part_alias(
    part_id: uuid.UUID,
    number_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(parts_manager),
):
    return parts_service.retire_alias(
        db=db,
        tenant_id=actor.tenant_id,
        part_id=part_id,
        number_id=number_id,
        user_id=actor.user_id,
    )


@router.post("/{part_id}/primary-number", response_model=schemas.PartResponse)
def change_part_primary_number(
    part_id: uuid.UUID,
    data: schemas.PrimaryNumberChange,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(parts_manager),
):
    return parts_service.change_primary_number(
        db=db,
        tenant_id=actor.tenant_id,
        part_id=part_id,
        user_id=actor.user_id,
        data=data,
    )
