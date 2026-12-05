import uuid

from fastapi import APIRouter, Depends, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.workshop import schemas
from app.workshop.dependencies import (
    WorkshopActor,
    invoicer,
    job_worker,
    viewer,
    work_order_manager,
)
from app.workshop.work_order_service import work_order_service


router = APIRouter(prefix="/work-orders")


@router.post(
    "",
    response_model=schemas.WorkOrderResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_work_order(
    data: schemas.WorkOrderCreate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(work_order_manager),
):
    return work_order_service.create_work_order(db=db, tenant_id=actor.tenant_id, data=data)


@router.get("", response_model=list[schemas.WorkOrderResponse])
def get_work_orders(
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    return work_order_service.get_work_orders(db=db, tenant_id=actor.tenant_id)


@router.get("/{work_order_id}", response_model=schemas.WorkOrderDetail)
def get_work_order_detail(
    work_order_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    """Customer, machine card with history, material and invoice basis."""
    return work_order_service.detail(db, actor.tenant_id, work_order_id)


@router.patch("/{work_order_id}", response_model=schemas.WorkOrderResponse)
def update_work_order(
    work_order_id: uuid.UUID,
    data: schemas.WorkOrderUpdate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    """Technicians write the work text; the office also plans, assigns and
    adjusts hours. What each field needs is checked in the service."""
    return work_order_service.update_work_order(
        db, actor.tenant_id, work_order_id, actor.user_id, actor.role, data,
    )


@router.post("/{work_order_id}/start", response_model=schemas.WorkOrderResponse)
def start_work_order(
    work_order_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(job_worker),
):
    return work_order_service.start(
        db, actor.tenant_id, work_order_id, actor.user_id, actor.role,
    )


@router.post("/{work_order_id}/pause", response_model=schemas.WorkOrderResponse)
def pause_work_order(
    work_order_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(job_worker),
):
    return work_order_service.pause(
        db, actor.tenant_id, work_order_id, actor.user_id, actor.role,
    )


@router.post("/{work_order_id}/complete", response_model=schemas.WorkOrderResponse)
def complete_work_order(
    work_order_id: uuid.UUID,
    data: schemas.WorkOrderComplete,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(job_worker),
):
    """Stop the clock and send the job to invoicing."""
    return work_order_service.complete(
        db, actor.tenant_id, work_order_id, actor.user_id, actor.role, data,
    )


@router.post("/{work_order_id}/reopen", response_model=schemas.WorkOrderResponse)
def reopen_work_order(
    work_order_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(work_order_manager),
):
    return work_order_service.reopen(db, actor.tenant_id, work_order_id, actor.user_id)


@router.post("/{work_order_id}/invoiced", response_model=schemas.WorkOrderResponse)
def mark_work_order_invoiced(
    work_order_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(invoicer),
):
    return work_order_service.mark_invoiced(db, actor.tenant_id, work_order_id, actor.user_id)
