import uuid

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database import get_db
from app.workshop import schemas
from app.workshop.dependencies import WorkshopActor, parts_manager, viewer
from app.workshop.locations_service import locations_service, path_names
from app.workshop.models import StockLocationDB


router = APIRouter()


def _responses(db: Session, tenant_id: uuid.UUID,
               chosen: list[StockLocationDB]) -> list[schemas.StockLocationResponse]:
    """The locations with their full path, read from all of the tenant's
    locations (the tree is small)."""
    everything = list(db.scalars(
        select(StockLocationDB).where(StockLocationDB.tenant_id == tenant_id)
    ))
    paths = path_names(everything)
    return [
        schemas.StockLocationResponse.model_validate(
            {**{column: getattr(location, column) for column in (
                "id", "kind", "code", "name", "parent_id", "technician_id",
                "is_default", "created_at", "archived_at",
            )}, "path": paths[location.id]}
        )
        for location in chosen
    ]


@router.get("/locations", response_model=list[schemas.StockLocationResponse])
def get_locations(
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    """Every location, archived ones included (documents point at them)."""
    locations = locations_service.list_locations(db, actor.tenant_id)
    return _responses(db, actor.tenant_id, locations)


@router.post(
    "/locations",
    response_model=schemas.StockLocationResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_location(
    data: schemas.StockLocationCreate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(parts_manager),
):
    location = locations_service.create_location(db, actor.tenant_id, actor.user_id, data)
    return _responses(db, actor.tenant_id, [location])[0]


@router.patch("/locations/{location_id}", response_model=schemas.StockLocationResponse)
def update_location(
    location_id: uuid.UUID,
    data: schemas.StockLocationUpdate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(parts_manager),
):
    location = locations_service.update_location(db, actor.tenant_id, location_id, data)
    return _responses(db, actor.tenant_id, [location])[0]


@router.post("/locations/{location_id}/default", response_model=schemas.StockLocationResponse)
def make_default_location(
    location_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(parts_manager),
):
    """Make the location the company's default (where stock goes when
    nothing else is given)."""
    location = locations_service.make_default(db, actor.tenant_id, location_id)
    return _responses(db, actor.tenant_id, [location])[0]


@router.post("/locations/{location_id}/archive", response_model=schemas.StockLocationResponse)
def archive_location(
    location_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(parts_manager),
):
    """Archive an empty location. It takes no new stock, its history stays,
    and its code can be used again."""
    location = locations_service.archive_location(
        db, actor.tenant_id, actor.user_id, location_id,
    )
    return _responses(db, actor.tenant_id, [location])[0]


@router.get("/stock-balances", response_model=list[schemas.StockBalanceResponse])
def get_stock_balances(
    location_id: uuid.UUID | None = None,
    part_id: uuid.UUID | None = None,
    flagged: bool = Query(default=False, description="Only balances flagged for a count"),
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    """Balances that hold stock or are flagged for a count."""
    return locations_service.get_balances(db, actor.tenant_id, location_id, part_id, flagged)
