import uuid

from datetime import date
from typing import Literal

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.orm import Session

from app.database import get_db
from app.workshop import labels, reports
from app.workshop.dependencies import WorkshopActor, viewer
from app.workshop.downloads import attachment


router = APIRouter(prefix="/reports")


@router.get("/stock-value.{file_format}", response_class=Response)
def get_stock_value(
    file_format: Literal["csv", "xlsx"],
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    """The stock value list: every balance at the part's purchase and
    sales price as they are now."""
    content, media_type, name = reports.stock_value_file(db, actor.tenant_id, file_format)
    return attachment(content, media_type, name)


@router.get("/movements.{file_format}", response_class=Response)
def get_movements(
    file_format: Literal["csv", "xlsx"],
    date_from: date = Query(alias="from"),
    date_to: date = Query(alias="to"),
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    """Every stock movement in the period (at most a year), as the ledger
    holds it."""
    content, media_type, name = reports.movements_file(db, actor.tenant_id, date_from, date_to, file_format)
    return attachment(content, media_type, name)


@router.get("/slow-movers.{file_format}", response_class=Response)
def get_slow_movers(
    file_format: Literal["csv", "xlsx"],
    months: int = Query(default=12, ge=1, le=60),
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    """Parts in stock with no withdrawal for `months` months."""
    content, media_type, name = reports.slow_movers_file(db, actor.tenant_id, months, file_format)
    return attachment(content, media_type, name)


@router.get("/labels/parts.pdf", response_class=Response)
def get_part_labels(
    part_id: list[uuid.UUID] = Query(min_length=1, max_length=labels.MAX_LABELS),
    copies: int = Query(default=1, ge=1, le=50),
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    """Labels for parts on an A4 sheet of 3 x 8."""
    return attachment(labels.part_labels(db, actor.tenant_id, part_id, copies), "application/pdf", "etiketter-artiklar.pdf")


@router.get("/labels/locations.pdf", response_class=Response)
def get_location_labels(
    location_id: list[uuid.UUID] = Query(min_length=1, max_length=labels.MAX_LABELS),
    copies: int = Query(default=1, ge=1, le=50),
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    """Shelf labels: the location code as a barcode for counting."""
    return attachment(labels.location_labels(db, actor.tenant_id, location_id, copies), "application/pdf",
                      "etiketter-platser.pdf")
