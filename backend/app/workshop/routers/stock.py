import uuid


from fastapi import APIRouter, Depends, Header, Query, Response, status
from sqlalchemy.orm import Session

from app.core.idempotency import handles_own_idempotency
from app.database import get_db
from app.workshop import schemas
from app.workshop.dependencies import (
    WorkshopActor,
    goods_receiver,
    job_worker,
    stock_mover,
    viewer,
)
from app.workshop.stock_service import stock_service


router = APIRouter()


@router.post(
    "/withdrawals",
    response_model=schemas.PartWithdrawalResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_withdrawal(
    data: schemas.PartWithdrawalCreate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(job_worker),
):
    return stock_service.create_withdrawal(
        db=db, tenant_id=actor.tenant_id, user_id=actor.user_id, data=data,
    )


@router.get("/withdrawals", response_model=list[schemas.PartWithdrawalResponse])
def get_withdrawals(
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    return stock_service.get_withdrawals(db=db, tenant_id=actor.tenant_id)


@handles_own_idempotency
@router.post(
    "/receipts",
    response_model=schemas.StockReceiptResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_receipt(
    data: schemas.StockReceiptCreate,
    response: Response,
    idempotency_key: uuid.UUID = Header(
        alias="Idempotency-Key",
        description=(
            "UUID chosen by the client for one logical receipt. Send the "
            "same key when retrying the same receipt; use a new key for "
            "every new receipt."
        ),
    ),
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(goods_receiver),
):
    """Register a goods receipt, at most once per Idempotency-Key.

    201: created. 200 with `Idempotent-Replayed: true`: the same request was
    already registered; the original receipt is returned and stock is not
    changed again. 409: the key was already used for a different receipt.
    422: the header is missing or not a UUID.
    """
    receipt, created = stock_service.create_receipt(
        db=db,
        tenant_id=actor.tenant_id,
        user_id=actor.user_id,
        idempotency_key=idempotency_key,
        data=data,
    )

    if not created:
        response.status_code = status.HTTP_200_OK
        response.headers["Idempotent-Replayed"] = "true"

    return receipt


@router.get("/receipts", response_model=list[schemas.StockReceiptResponse])
def get_receipts(
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    return stock_service.get_receipts(db=db, tenant_id=actor.tenant_id)


@router.post(
    "/returns",
    response_model=schemas.PartReturnResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_return(
    data: schemas.PartReturnCreate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(job_worker),
):
    """Return unused material from a work order to stock."""
    return stock_service.create_return(db, actor.tenant_id, actor.user_id, data)


@handles_own_idempotency
@router.post(
    "/transfers",
    response_model=schemas.StockTransferResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_transfer(
    data: schemas.StockTransferCreate,
    response: Response,
    idempotency_key: uuid.UUID = Header(
        alias="Idempotency-Key",
        description="UUID for one logical transfer; send the same key when retrying it.",
    ),
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(stock_mover),
):
    """Move stock between two locations, at most once per Idempotency-Key.

    201: created. 200 with `Idempotent-Replayed: true`: already registered.
    409: the key was used for a different transfer, or a location is
    archived.
    """
    transfer, created = stock_service.create_transfer(
        db=db,
        tenant_id=actor.tenant_id,
        user_id=actor.user_id,
        idempotency_key=idempotency_key,
        data=data,
    )
    if not created:
        response.status_code = status.HTTP_200_OK
        response.headers["Idempotent-Replayed"] = "true"
    return transfer


@router.get("/transfers", response_model=list[schemas.StockTransferResponse])
def get_transfers(
    limit: int = Query(default=100, ge=1, le=500),
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    """The latest transfers, newest first."""
    return stock_service.get_transfers(db, actor.tenant_id, limit)


@router.get("/stock-movements", response_model=list[schemas.StockMovementResponse])
def get_stock_movements(
    part_id: uuid.UUID | None = None,
    location_id: uuid.UUID | None = None,
    lot_id: uuid.UUID | None = Query(default=None, description="The history of one batch or serial number"),
    before_sequence: int | None = Query(
        default=None, ge=1,
        description="Only movements older than this sequence (the last row of the previous page)",
    ),
    limit: int = Query(default=100, ge=1, le=500),
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    """The stock ledger, newest first."""
    return stock_service.get_movements(
        db, actor.tenant_id, part_id, location_id, before_sequence, limit, lot_id=lot_id,
    )
