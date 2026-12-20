import uuid

from fastapi import APIRouter, Depends, File, HTTPException, Response, UploadFile, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.workshop import billing, company_logo, emailing, part_images, schemas
from app.workshop.dependencies import WorkshopActor, invoicer, registry_manager, viewer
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


@router.patch("/customers/{customer_id}", response_model=schemas.CustomerResponse)
def update_customer(
    customer_id: uuid.UUID,
    data: schemas.CustomerUpdate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(registry_manager),
):
    """Contact details, the customer's hourly rate, discount on parts and
    terms. Only the fields sent change; every change is logged."""
    return registry_service.update_customer(db, actor.tenant_id, customer_id, actor.user_id, data)


@router.post("/customers/{customer_id}/archive", response_model=schemas.CustomerResponse)
def archive_customer(
    customer_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(registry_manager),
):
    """No new machines or work orders for the customer; history stays."""
    return registry_service.set_customer_archived(db, actor.tenant_id, customer_id, actor.user_id, True)


@router.post("/customers/{customer_id}/restore", response_model=schemas.CustomerResponse)
def restore_customer(
    customer_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(registry_manager),
):
    return registry_service.set_customer_archived(db, actor.tenant_id, customer_id, actor.user_id, False)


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


@router.patch("/machines/{machine_id}", response_model=schemas.MachineResponse)
def update_machine(
    machine_id: uuid.UUID,
    data: schemas.MachineUpdate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(registry_manager),
):
    """MK number, model, registration, year, notes or owner. Only the
    fields sent change; every change is logged."""
    return registry_service.update_machine(db, actor.tenant_id, machine_id, actor.user_id, data)


@router.post("/machines/{machine_id}/archive", response_model=schemas.MachineResponse)
def archive_machine(
    machine_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(registry_manager),
):
    """No new work orders for the machine; its history stays."""
    return registry_service.set_machine_archived(db, actor.tenant_id, machine_id, actor.user_id, True)


@router.post("/machines/{machine_id}/restore", response_model=schemas.MachineResponse)
def restore_machine(
    machine_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(registry_manager),
):
    return registry_service.set_machine_archived(db, actor.tenant_id, machine_id, actor.user_id, False)


@router.get("/prices", response_model=schemas.PricesResponse)
def get_prices(
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    """The company's prices excluding VAT and its VAT rate."""
    return billing.company_prices(db, actor.tenant_id)


@router.put("/prices", response_model=schemas.PricesResponse)
def update_prices(
    data: schemas.PricesUpdate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(invoicer),
):
    """Set every price at once. Applies to work orders not yet invoiced."""
    return billing.update_prices(db, actor.tenant_id, actor.user_id, data)


@router.get("/company-details", response_model=schemas.CompanyDetailsResponse)
def get_company_details(
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    """The company as seller on service reports and invoice bases."""
    return billing.company_details(db, actor.tenant_id)


@router.put("/company-details", response_model=schemas.CompanyDetailsResponse)
def update_company_details(
    data: schemas.CompanyDetails,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(invoicer),
):
    """Set the company's details. Empty fields are printed as placeholders."""
    return billing.update_company_details(db, actor.tenant_id, actor.user_id, data.model_dump())


@router.put("/company", response_model=schemas.CompanyResponse)
def update_company(
    data: schemas.CompanyUpdate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(invoicer),
):
    """The Företaget page: the company's details and prices saved together."""
    return billing.update_company(db, actor.tenant_id, actor.user_id, data.details.model_dump(), data.prices)


@router.put("/company-logo", response_model=schemas.CompanyDetailsResponse)
def set_company_logo(
    file: UploadFile = File(description="A JPEG, PNG or WebP image, at most 15 MB"),
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(invoicer),
):
    """Replace the logo printed on service reports and invoice bases. Stored
    as PNG, at most 600 pixels on the longest side, without metadata."""
    content = file.file.read(part_images.MAX_UPLOAD_BYTES + 1)
    return billing.set_company_logo(db, actor.tenant_id, actor.user_id, company_logo.process_logo(content))


@router.delete("/company-logo", response_model=schemas.CompanyDetailsResponse)
def remove_company_logo(
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(invoicer),
):
    return billing.set_company_logo(db, actor.tenant_id, actor.user_id, None)


@router.get("/company-logo", responses={200: {"content": {company_logo.CONTENT_TYPE: {}}}})
def get_company_logo(
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    """The logo; 404 when the company has none. Cached by the browser: add
    the details' logo_version as ?v= to get a new one."""
    png = billing.company_logo(db, actor.tenant_id)
    if png is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="The company has no logo")
    return Response(
        content=png,
        media_type=company_logo.CONTENT_TYPE,
        headers={"Cache-Control": "private, max-age=86400", "Content-Disposition": "inline"},
    )


@router.get("/email-status", response_model=schemas.EmailStatus)
def get_email_status(actor: WorkshopActor = Depends(viewer)):
    """Whether the app can send e-mail, so it can say so before anyone tries."""
    return emailing.email_status()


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
