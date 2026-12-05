import uuid

from fastapi import APIRouter, Depends, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.workshop import schemas
from app.workshop.dependencies import WorkshopActor, count_approver, stock_counter, viewer
from app.workshop.reconciliation_service import reconciliation_service


router = APIRouter(prefix="/reconciliations")


@router.post(
    "",
    response_model=schemas.ReconciliationResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_reconciliation(
    data: schemas.ReconciliationCreate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(stock_counter),
):
    return reconciliation_service.create_reconciliation(
        db=db, tenant_id=actor.tenant_id, user_id=actor.user_id, data=data,
    )


@router.get("", response_model=list[schemas.ReconciliationResponse])
def get_reconciliations(
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    return reconciliation_service.get_reconciliations(db=db, tenant_id=actor.tenant_id)


@router.post(
    "/{reconciliation_id}/review",
    response_model=schemas.ReconciliationResponse,
)
def review_reconciliation(
    reconciliation_id: uuid.UUID,
    data: schemas.ReconciliationReview,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(count_approver),
):
    return reconciliation_service.review_reconciliation(
        db=db,
        tenant_id=actor.tenant_id,
        reconciliation_id=reconciliation_id,
        reviewer_id=actor.user_id,
        decision=data.decision,
    )
