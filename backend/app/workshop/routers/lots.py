import uuid

from datetime import date

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.database import get_db
from app.workshop import schemas
from app.workshop.dependencies import WorkshopActor, parts_manager, viewer
from app.workshop.lots_service import lots_service


router = APIRouter()


@router.get("/parts/{part_id}/lots", response_model=list[schemas.StockLotResponse])
def get_part_lots(
    part_id: uuid.UUID,
    include_empty: bool = Query(default=False, description="Also lots no longer in stock"),
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    """The part's batches or serial numbers, first expired first, with
    their stock per location."""
    return lots_service.part_lots(db, actor.tenant_id, part_id, include_empty)


@router.get("/stock-lots", response_model=list[schemas.StockLotResponse])
def search_stock_lots(
    number: str | None = Query(
        default=None, min_length=1, max_length=100,
        description="A batch or serial number, as scanned or typed (any part)",
    ),
    expires_before: date | None = Query(
        default=None,
        description="Only lots in stock whose best-before date is on or before this day",
    ),
    q: str | None = Query(
        default=None, min_length=2, max_length=100,
        description="Part of a batch or serial number, as typed in a search box (at most 20 lots)",
    ),
    limit: int = Query(default=100, ge=1, le=500),
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    return lots_service.search(db, actor.tenant_id, number, expires_before, limit, text=q)


@router.get("/stock-lots/{lot_id}/trace", response_model=schemas.LotTraceResponse)
def trace_stock_lot(
    lot_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    """Where the batch or serial number came from and which jobs,
    customers and machines it went to."""
    return lots_service.trace(db, actor.tenant_id, lot_id)


@router.patch("/stock-lots/{lot_id}", response_model=schemas.StockLotResponse)
def update_stock_lot(
    lot_id: uuid.UUID,
    data: schemas.StockLotUpdate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(parts_manager),
):
    """Correct a lot's best-before date."""
    return lots_service.update_lot(db, actor.tenant_id, lot_id, data, actor.user_id)
