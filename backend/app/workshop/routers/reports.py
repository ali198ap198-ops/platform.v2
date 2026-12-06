from typing import Literal

from fastapi import APIRouter, Depends, Response
from sqlalchemy.orm import Session

from app.database import get_db
from app.workshop import reports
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
