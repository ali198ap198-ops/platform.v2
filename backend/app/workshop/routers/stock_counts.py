import uuid

from typing import Literal

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.security.permissions import Permission, has_permission
from app.workshop import reports, schemas
from app.workshop.downloads import attachment
from app.workshop.dependencies import WorkshopActor, count_approver, stock_counter, viewer
from app.workshop.stock_count_service import stock_count_service


router = APIRouter(prefix="/stock-counts")


def _approves(actor: WorkshopActor) -> bool:
    return has_permission(actor.role, Permission.APPROVE_COUNTS)


def _detail(db: Session, actor: WorkshopActor, count_id: uuid.UUID) -> dict:
    return stock_count_service.get_count(
        db=db, tenant_id=actor.tenant_id, count_id=count_id,
        user_id=actor.user_id, can_approve=_approves(actor),
    )


@router.get("", response_model=list[schemas.StockCountSummary])
def list_counts(
    status_filter: schemas.StockCountStatus | None = Query(default=None, alias="status"),
    limit: int = Query(default=100, ge=1, le=500),
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    return stock_count_service.list_counts(
        db=db, tenant_id=actor.tenant_id, status_filter=status_filter, limit=limit,
    )


@router.get("/{count_id}/report.{file_format}", response_class=Response)
def get_count_report(
    count_id: uuid.UUID,
    file_format: Literal["csv", "xlsx"],
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    """The count's lines as CSV or Excel. During a blind count the system
    stock is left out for those who may not see it, as in the app."""
    content, media_type, name = reports.count_file(
        db, actor.tenant_id, count_id, actor.user_id, _approves(actor), file_format,
    )
    return attachment(content, media_type, name)


@router.post("", response_model=schemas.StockCountDetail, status_code=status.HTTP_201_CREATED)
def create_count(
    data: schemas.StockCountCreate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(stock_counter),
):
    count = stock_count_service.create_count(
        db=db, tenant_id=actor.tenant_id, user_id=actor.user_id, data=data,
    )
    return _detail(db, actor, count.id)


@router.get("/{count_id}", response_model=schemas.StockCountDetail)
def get_count(
    count_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    return _detail(db, actor, count_id)


@router.post("/{count_id}/entries", response_model=list[schemas.StockCountLineResponse])
def add_entries(
    count_id: uuid.UUID,
    data: schemas.StockCountEntries,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(stock_counter),
):
    """Returns the lines counted, as they are now."""
    return stock_count_service.add_entries(
        db=db, tenant_id=actor.tenant_id, user_id=actor.user_id, count_id=count_id,
        data=data, can_approve=_approves(actor),
    )


@router.patch("/{count_id}/lines/{line_id}", response_model=schemas.StockCountLineResponse)
def update_line(
    count_id: uuid.UUID,
    line_id: uuid.UUID,
    data: schemas.StockCountLineUpdate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(stock_counter),
):
    return stock_count_service.update_line(
        db=db, tenant_id=actor.tenant_id, count_id=count_id, line_id=line_id,
        data=data, can_approve=_approves(actor),
    )


@router.post(
    "/{count_id}/unknowns",
    response_model=schemas.StockCountUnknownResponse,
    status_code=status.HTTP_201_CREATED,
)
def add_unknown(
    count_id: uuid.UUID,
    data: schemas.StockCountUnknownCreate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(stock_counter),
):
    return stock_count_service.add_unknown(
        db=db, tenant_id=actor.tenant_id, user_id=actor.user_id, count_id=count_id, data=data,
    )


@router.post("/{count_id}/unknowns/{unknown_id}/resolve", response_model=schemas.StockCountUnknownResponse)
def resolve_unknown(
    count_id: uuid.UUID,
    unknown_id: uuid.UUID,
    data: schemas.StockCountUnknownResolve,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(stock_counter),
):
    return stock_count_service.resolve_unknown(
        db=db, tenant_id=actor.tenant_id, user_id=actor.user_id, count_id=count_id,
        unknown_id=unknown_id, data=data,
    )


@router.post("/{count_id}/submit", response_model=schemas.StockCountDetail)
def submit(
    count_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(stock_counter),
):
    stock_count_service.submit(db=db, tenant_id=actor.tenant_id, user_id=actor.user_id, count_id=count_id)
    return _detail(db, actor, count_id)


@router.post("/{count_id}/recount", response_model=schemas.StockCountDetail)
def recount(
    count_id: uuid.UUID,
    data: schemas.StockCountRecount,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(count_approver),
):
    stock_count_service.recount(
        db=db, tenant_id=actor.tenant_id, user_id=actor.user_id, count_id=count_id, data=data,
    )
    return _detail(db, actor, count_id)


@router.post("/{count_id}/approve", response_model=schemas.StockCountDetail)
def approve(
    count_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(count_approver),
):
    stock_count_service.approve(db=db, tenant_id=actor.tenant_id, user_id=actor.user_id, count_id=count_id)
    return _detail(db, actor, count_id)


@router.post("/{count_id}/cancel", response_model=schemas.StockCountDetail)
def cancel(
    count_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(stock_counter),
):
    stock_count_service.cancel(
        db=db, tenant_id=actor.tenant_id, user_id=actor.user_id, count_id=count_id,
        can_approve=_approves(actor),
    )
    return _detail(db, actor, count_id)
