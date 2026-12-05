import uuid

from fastapi import APIRouter, Depends, File, Response, UploadFile, status
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from app.database import get_db
from app.workshop import part_images, schemas
from app.workshop.dependencies import WorkshopActor, parts_manager, viewer
from app.workshop.parts_service import parts_service


router = APIRouter(prefix="/parts")


@router.post(
    "",
    response_model=schemas.PartResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_part(
    data: schemas.PartCreate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(parts_manager),
):
    return parts_service.create_part(
        db=db, tenant_id=actor.tenant_id, data=data, created_by=actor.user_id,
    )


@router.get("", response_model=list[schemas.PartResponse])
def get_parts(
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    return parts_service.get_parts(db=db, tenant_id=actor.tenant_id)


@router.patch("/{part_id}", response_model=schemas.PartResponse)
def update_part(
    part_id: uuid.UUID,
    data: schemas.PartUpdate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(parts_manager),
):
    """Name, description, unit, prices, minimum level and shelf."""
    return parts_service.update_part(db, actor.tenant_id, part_id, data, actor.user_id)


@router.post("/{part_id}/tracking", response_model=schemas.PartResponse)
def change_part_tracking(
    part_id: uuid.UUID,
    data: schemas.PartTrackingChange,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(parts_manager),
):
    """Give the part batch or serial numbers, or take them away.

    From no tracking, `lots` names the lots of the stock at every location
    that holds some. Back to no tracking, the lots are merged. Between
    batch and serial numbers, the part must have no stock in lots. The
    balances of the locations do not change.
    """
    return parts_service.change_tracking(db, actor.tenant_id, part_id, data, actor.user_id)


@router.post(
    "/{part_id}/barcodes",
    response_model=schemas.PartBarcodeResponse,
    status_code=status.HTTP_201_CREATED,
)
def add_part_barcode(
    part_id: uuid.UUID,
    data: schemas.PartBarcodeCreate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(parts_manager),
):
    """A barcode for the part or a package of it (`factor` units per scan)."""
    return parts_service.add_barcode(db, actor.tenant_id, part_id, actor.user_id, data)


@router.delete(
    "/{part_id}/barcodes/{barcode_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
def remove_part_barcode(
    part_id: uuid.UUID,
    barcode_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(parts_manager),
):
    parts_service.remove_barcode(db, actor.tenant_id, part_id, barcode_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.put("/{part_id}/image", response_model=schemas.PartResponse)
def set_part_image(
    part_id: uuid.UUID,
    file: UploadFile = File(description="A JPEG, PNG or WebP image, at most 15 MB"),
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(parts_manager),
):
    """Replace the part's image. It is stored upright, at most 1600 pixels
    on the longest side, as WebP and without metadata."""
    # One byte more than allowed is enough to tell that it is too large.
    content = file.file.read(part_images.MAX_UPLOAD_BYTES + 1)
    return parts_service.set_image(db, actor.tenant_id, part_id, content)


@router.delete("/{part_id}/image", response_model=schemas.PartResponse)
def remove_part_image(
    part_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(parts_manager),
):
    return parts_service.remove_image(db, actor.tenant_id, part_id)


@router.get(
    "/{part_id}/image",
    response_class=FileResponse,
    responses={200: {"content": {part_images.CONTENT_TYPE: {}}}},
)
def get_part_image(
    part_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    """The part's image. A new upload gets a new `image_file` on the part:
    add it to the URL (?v=...) to fetch the new image."""
    path = parts_service.image_file(db, actor.tenant_id, part_id)
    return FileResponse(
        path,
        media_type=part_images.CONTENT_TYPE,
        headers={
            "Cache-Control": "private, max-age=86400",
            "Content-Disposition": "inline",
        },
    )


@router.get("/{part_id}/numbers", response_model=list[schemas.PartNumberResponse])
def get_part_numbers(
    part_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    return parts_service.get_part_numbers(
        db=db, tenant_id=actor.tenant_id, part_id=part_id,
    )


@router.post(
    "/{part_id}/aliases",
    response_model=schemas.PartNumberResponse,
    status_code=status.HTTP_201_CREATED,
)
def add_part_alias(
    part_id: uuid.UUID,
    data: schemas.PartAliasCreate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(parts_manager),
):
    return parts_service.add_alias(
        db=db,
        tenant_id=actor.tenant_id,
        part_id=part_id,
        user_id=actor.user_id,
        data=data,
    )


@router.post(
    "/{part_id}/numbers/{number_id}/retire",
    response_model=schemas.PartNumberResponse,
)
def retire_part_alias(
    part_id: uuid.UUID,
    number_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(parts_manager),
):
    return parts_service.retire_alias(
        db=db,
        tenant_id=actor.tenant_id,
        part_id=part_id,
        number_id=number_id,
        user_id=actor.user_id,
    )


@router.post("/{part_id}/primary-number", response_model=schemas.PartResponse)
def change_part_primary_number(
    part_id: uuid.UUID,
    data: schemas.PrimaryNumberChange,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(parts_manager),
):
    return parts_service.change_primary_number(
        db=db,
        tenant_id=actor.tenant_id,
        part_id=part_id,
        user_id=actor.user_id,
        data=data,
    )
