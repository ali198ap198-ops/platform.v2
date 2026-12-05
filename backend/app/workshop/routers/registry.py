import uuid

from fastapi import APIRouter, Depends, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.workshop import schemas
from app.workshop.dependencies import WorkshopActor, registry_manager, viewer
from app.workshop.field_service import field_service
from app.workshop.registry_service import registry_service


router = APIRouter()


@router.get("/customers", response_model=list[schemas.CustomerResponse])
def get_customers(
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    return registry_service.get_customers(db, actor.tenant_id)


@router.post(
    "/customers",
    response_model=schemas.CustomerResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_customer(
    data: schemas.CustomerCreate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(registry_manager),
):
    return registry_service.create_customer(db, actor.tenant_id, data)


@router.get("/machines", response_model=list[schemas.MachineResponse])
def get_machines(
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    return registry_service.get_machines(db, actor.tenant_id)


@router.post(
    "/machines",
    response_model=schemas.MachineResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_machine(
    data: schemas.MachineCreate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(registry_manager),
):
    return registry_service.create_machine(db, actor.tenant_id, data)


@router.get("/machines/{machine_id}/history", response_model=list[schemas.MachineHistoryEntry])
def get_machine_history(
    machine_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    """The machine's completed jobs, newest first, with the parts fitted
    and the photos taken."""
    return field_service.history(db, actor.tenant_id, machine_id)


@router.get("/technicians", response_model=list[schemas.WorkshopUserIdentity])
def get_technicians(
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    """Who can be given a job: active technicians and admins of the company."""
    return registry_service.get_technicians(db, actor.tenant_id)


@router.get("/users", response_model=list[schemas.WorkshopUserIdentity])
def get_workshop_users(
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    """Identities (id, email) of users referenced in workshop records.

    Lets every workshop role show who registered or changed a record
    without the MANAGE_USERS permission that GET /users requires.
    """
    return registry_service.get_user_identities(db=db, tenant_id=actor.tenant_id)
