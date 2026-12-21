import uuid

from fastapi import APIRouter, Depends, File, Form, Response, UploadFile, status
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from app.database import get_db
from app.workshop import documents, emailing, part_images, schemas
from app.workshop.downloads import attachment
from app.workshop.dependencies import (
    WorkshopActor,
    invoicer,
    job_editor,
    job_worker,
    viewer,
    work_order_manager,
)
from app.workshop.field_service import field_service
from app.workshop.work_order_service import billing_check, work_order_service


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


@router.get("/{work_order_id}/service-report.pdf", response_class=Response)
def get_service_report(
    work_order_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    """The service report for the customer: the job, the work done, time,
    parts with batches and serial numbers, travel and photos. No prices."""
    pdf, name = documents.service_report(db, actor.tenant_id, work_order_id)
    return attachment(pdf, documents.PDF_MEDIA_TYPE, name)


@router.get("/{work_order_id}/job-sheet.pdf", response_class=Response)
def get_job_sheet(
    work_order_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    """The job sheet for the technician: where, who to call, the machine,
    the task, the material planned and the machine's last jobs. No prices."""
    pdf, name = documents.job_sheet(db, actor.tenant_id, work_order_id)
    return attachment(pdf, documents.PDF_MEDIA_TYPE, name)


@router.post("/email-day-sheets")
def email_day_sheets(
    data: schemas.DaySheets,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(work_order_manager),
):
    """Each technician with jobs planned on the day gets one e-mail with
    the job sheet of every one of them."""
    return emailing.email_day_sheets(db, actor, data.day)


@router.post("/{work_order_id}/email", response_model=schemas.EmailSent)
def email_document(
    work_order_id: uuid.UUID,
    data: schemas.EmailDocument,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(job_editor),
):
    """Send the service report, the invoice basis or the job sheet as a PDF.
    Who may send which is checked per document; 503 when e-mail is off."""
    return emailing.email_document(db, actor, work_order_id, data.document, data.to, data.message)


@router.get("/{work_order_id}/billing-check")
def get_billing_check(
    work_order_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(invoicer),
):
    """Suspected invoice leakage for the office before invoicing: many
    hours without material, rows at 0 kr, low margin, hours under the clock.
    Internal: never on a customer document."""
    return {"warnings": billing_check(db, actor.tenant_id, work_order_id)}


@router.get("/{work_order_id}/invoice-basis.pdf", response_class=Response)
def get_invoice_basis_pdf(
    work_order_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    """The invoice basis with the VAT specification: frozen once invoiced,
    marked preliminary before that."""
    pdf, name = documents.invoice_basis(db, actor.tenant_id, work_order_id)
    return attachment(pdf, documents.PDF_MEDIA_TYPE, name)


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
    data: schemas.ClockAction | None = None,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(job_worker),
):
    """Påbörja. The body may give when it was pressed (`at`), for a press
    saved on a phone while offline."""
    return work_order_service.start(
        db, actor.tenant_id, work_order_id, actor.user_id, actor.role, data.at if data else None,
    )


@router.post("/{work_order_id}/pause", response_model=schemas.WorkOrderResponse)
def pause_work_order(
    work_order_id: uuid.UUID,
    data: schemas.ClockAction | None = None,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(job_worker),
):
    """Pausa; `at` as for start."""
    return work_order_service.pause(
        db, actor.tenant_id, work_order_id, actor.user_id, actor.role, data.at if data else None,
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


# -------------------------
# Travel and call-outs, photos
# -------------------------

@router.post(
    "/{work_order_id}/charges",
    response_model=schemas.WorkOrderChargeResponse,
    status_code=status.HTTP_201_CREATED,
)
def add_charge(
    work_order_id: uuid.UUID,
    data: schemas.WorkOrderChargeCreate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(job_editor),
):
    """Travel time (hours), a call-out or mileage (kilometres)."""
    return field_service.add_charge(db, actor.tenant_id, work_order_id, actor.user_id, actor.role, data)


@router.delete("/{work_order_id}/charges/{charge_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_charge(
    work_order_id: uuid.UUID,
    charge_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(job_editor),
):
    field_service.remove_charge(db, actor.tenant_id, work_order_id, charge_id, actor.user_id, actor.role)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.patch("/{work_order_id}/charges/{charge_id}", response_model=schemas.WorkOrderChargeResponse)
def adjust_charge(
    work_order_id: uuid.UUID,
    charge_id: uuid.UUID,
    data: schemas.WorkOrderChargeUpdate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(work_order_manager),
):
    """The office corrects a travel row before invoicing: quantity, note or
    price (null for the company's price). Logged."""
    return field_service.adjust_charge(db, actor.tenant_id, work_order_id, charge_id, actor.user_id, data)


@router.put("/{work_order_id}/parts/{part_id}/price", response_model=schemas.WorkOrderDetail)
def set_part_price(
    work_order_id: uuid.UUID,
    part_id: uuid.UUID,
    data: schemas.PartPriceSet,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(work_order_manager),
):
    """The office's price of a part on this order (null for the part's own
    price). Returns the work order with the new invoice basis. Logged."""
    return work_order_service.set_part_price(
        db, actor.tenant_id, work_order_id, part_id, actor.user_id, data.unit_price,
    )


@router.post(
    "/{work_order_id}/photos",
    response_model=schemas.WorkOrderPhotoResponse,
    status_code=status.HTTP_201_CREATED,
)
def add_photo(
    work_order_id: uuid.UUID,
    file: UploadFile = File(description="A JPEG, PNG or WebP image, at most 15 MB"),
    kind: schemas.PhotoKind = Form(default="other"),
    caption: str | None = Form(default=None, max_length=500),
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(job_editor),
):
    """A photo of the job. It is stored upright, at most 2048 pixels on the
    longest side, as WebP and without metadata (no GPS position)."""
    content = file.file.read(part_images.MAX_UPLOAD_BYTES + 1)
    return field_service.add_photo(
        db, actor.tenant_id, work_order_id, actor.user_id, actor.role, kind, caption, content,
    )


@router.get(
    "/{work_order_id}/photos/{photo_id}",
    response_class=FileResponse,
    responses={200: {"content": {part_images.CONTENT_TYPE: {}}}},
)
def get_photo(
    work_order_id: uuid.UUID,
    photo_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    path = field_service.photo_file(db, actor.tenant_id, work_order_id, photo_id)
    # A photo never changes; a new one gets a new id.
    return FileResponse(
        path,
        media_type=part_images.CONTENT_TYPE,
        headers={"Cache-Control": "private, max-age=31536000, immutable", "Content-Disposition": "inline"},
    )


@router.delete("/{work_order_id}/photos/{photo_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_photo(
    work_order_id: uuid.UUID,
    photo_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(job_editor),
):
    field_service.remove_photo(db, actor.tenant_id, work_order_id, photo_id, actor.user_id, actor.role)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
