"""The ERP integration (Pyramid): settings, imports, exports and the log
of runs. Everything needs MANAGE_INTEGRATIONS (administrators and the
office)."""

import uuid

from typing import Literal

from fastapi import APIRouter, Depends, File, Form, Query, UploadFile, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.security.permissions import Permission, has_permission
from app.workshop.dependencies import WorkshopActor, require_workshop_permission
from app.workshop.downloads import attachment
from app.workshop.integration import service
from app.workshop.integration.files import MAX_FILE_BYTES
from app.workshop.integration.settings import profiles
from app.workshop.integration.schemas import (
    IntegrationRun,
    IntegrationRunDetail,
    IntegrationSettings,
    IntegrationSettingsUpdate,
    PendingInvoices,
)
from app.workshop.models import IntegrationRunDB


router = APIRouter(prefix="/integration")

integrator = require_workshop_permission(Permission.MANAGE_INTEGRATIONS)
stock_keeper = require_workshop_permission(Permission.MANAGE_PARTS, Permission.MANAGE_INTEGRATIONS)


def _run(run: IntegrationRunDB) -> dict:
    return {
        "id": run.id, "system": run.system, "direction": run.direction, "entity": run.entity,
        "file_format": run.file_format, "dry_run": run.dry_run, "status": run.status,
        "file_name": run.file_name, "file_size": run.file_size, "summary": run.summary,
        "has_file": run.media_type is not None, "repeat_of": run.repeat_of,
        "created_by": run.created_by, "created_at": run.created_at,
    }


def _detail(db: Session, actor: WorkshopActor, run: IntegrationRunDB) -> dict:
    numbers = (
        service.run_order_numbers(db, actor.tenant_id, run.id)
        if run.entity == "invoices" and run.status == "succeeded" else []
    )
    return {**_run(run), "file_sha256": run.file_sha256, "errors": run.errors, "changes": run.changes,
            "order_numbers": numbers}


@router.get("/settings", response_model=IntegrationSettings)
def get_settings(db: Session = Depends(get_db), actor: WorkshopActor = Depends(integrator)):
    """The company's file format and field mapping, or the defaults."""
    return service.get_settings(db, actor.tenant_id)


@router.put("/settings", response_model=IntegrationSettings)
def save_settings(
    data: IntegrationSettingsUpdate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(integrator),
):
    return service.save_settings(db, actor.tenant_id, actor.user_id, data.config, data.export_invoices_from)


@router.get("/profiles")
def get_profiles(actor: WorkshopActor = Depends(integrator)):
    """Starting points for the settings: Pyramid, Winbas and generic CSV.
    Nothing is saved until the office saves the settings."""
    return [{**profile, "config": profile["config"].model_dump(mode="json")} for profile in profiles()]


@router.post("/import/{entity}", response_model=IntegrationRunDetail, status_code=status.HTTP_201_CREATED)
def import_file(
    entity: Literal["customers", "parts"],
    file: UploadFile = File(description="A CSV or XML file from the ERP, at most 5 MB"),
    dry_run: bool = Form(default=False),
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(integrator),
):
    """Customers or parts from the ERP. The file is checked as a whole:
    with any error nothing is saved, and the run lists every error. With
    dry_run the run says what would change, and nothing is saved."""
    content = file.file.read(MAX_FILE_BYTES + 1)
    run = service.import_file(db, actor.tenant_id, actor.user_id, entity, file.filename, content, dry_run)
    return _detail(db, actor, run)


@router.post("/import-stock", response_model=IntegrationRunDetail, status_code=status.HTTP_201_CREATED)
def import_stock(
    file: UploadFile = File(description="The ERP's stock balances as CSV or XML, at most 5 MB"),
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(integrator),
):
    """The ERP's stock balances, to compare with Fältkoll's. Nothing in
    Fältkoll changes; the latest file is what the comparison uses."""
    content = file.file.read(MAX_FILE_BYTES + 1)
    return _detail(db, actor, service.import_stock(db, actor.tenant_id, actor.user_id, file.filename, content))


@router.get("/stock-comparison")
def stock_comparison(db: Session = Depends(get_db), actor: WorkshopActor = Depends(stock_keeper)):
    """Fältkoll's balance per article against the latest ERP file, largest
    difference first. Values only for roles that see prices."""
    result = service.stock_comparison(db, actor.tenant_id, has_permission(actor.role, Permission.INVOICE))
    return result or {"run_id": None, "file_name": None, "read_at": None, "articles": 0, "unknown": 0, "diffs": []}


@router.post("/export/{entity}", response_model=IntegrationRunDetail, status_code=status.HTTP_201_CREATED)
def export(
    entity: Literal["customers", "parts", "invoices"],
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(integrator),
):
    """A file for the ERP: every active customer, every part, or the
    invoice bases of the invoiced orders not yet exported. The file is
    kept with the run (GET /runs/{id}/file)."""
    if entity == "invoices":
        run = service.export_invoices(db, actor.tenant_id, actor.user_id)
    else:
        run = service.export_register(db, actor.tenant_id, actor.user_id, entity)
    return _detail(db, actor, run)


@router.get("/invoices/pending", response_model=PendingInvoices)
def pending_invoices(db: Session = Depends(get_db), actor: WorkshopActor = Depends(integrator)):
    """The invoiced orders the next export of invoice bases takes, and why
    any of them cannot be exported yet."""
    return service.pending_invoices(db, actor.tenant_id)


@router.get("/runs", response_model=list[IntegrationRun])
def list_runs(
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(integrator),
):
    """Imports and exports, newest first."""
    return [_run(run) for run in service.list_runs(db, actor.tenant_id, limit, offset)]


@router.get("/runs/{run_id}", response_model=IntegrationRunDetail)
def get_run(run_id: uuid.UUID, db: Session = Depends(get_db), actor: WorkshopActor = Depends(integrator)):
    return _detail(db, actor, service.get_run(db, actor.tenant_id, run_id))


@router.get("/runs/{run_id}/file")
def run_file(run_id: uuid.UUID, db: Session = Depends(get_db), actor: WorkshopActor = Depends(integrator)):
    """The file an export made, as it was made."""
    content, media_type, name = service.run_file(db, actor.tenant_id, run_id)
    return attachment(content, media_type, name)


@router.post("/runs/{run_id}/repeat", response_model=IntegrationRunDetail, status_code=status.HTTP_201_CREATED)
def repeat_export(run_id: uuid.UUID, db: Session = Depends(get_db), actor: WorkshopActor = Depends(integrator)):
    """A new file, with today's settings, for the same orders as an earlier
    export of invoice bases."""
    return _detail(db, actor, service.repeat_export(db, actor.tenant_id, actor.user_id, run_id))
