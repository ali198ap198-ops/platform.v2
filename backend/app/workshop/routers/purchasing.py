"""Purchasing: suppliers, purchase suggestions and purchase orders."""

import uuid

from typing import Literal

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.workshop import schemas
from app.workshop.dependencies import WorkshopActor, purchaser, viewer
from app.workshop.purchasing_service import purchasing_service


router = APIRouter()

@router.get("/suppliers", response_model=list[schemas.SupplierResponse])
def get_suppliers(
    include_archived: bool = False,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    return purchasing_service.list_suppliers(db, actor.tenant_id, include_archived)


@router.post("/suppliers", response_model=schemas.SupplierResponse, status_code=status.HTTP_201_CREATED)
def create_supplier(
    data: schemas.SupplierCreate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(purchaser),
):
    return purchasing_service.create_supplier(db, actor.tenant_id, data)


@router.patch("/suppliers/{supplier_id}", response_model=schemas.SupplierResponse)
def update_supplier(
    supplier_id: uuid.UUID,
    data: schemas.SupplierUpdate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(purchaser),
):
    return purchasing_service.update_supplier(db, actor.tenant_id, supplier_id, data)


@router.get("/purchase-suggestions", response_model=list[schemas.PurchaseSuggestion])
def get_purchase_suggestions(
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    """Parts whose stock plus what is on order is below the minimum level,
    with how many to order up to the maximum level."""
    return purchasing_service.suggestions(db, actor.tenant_id)


@router.get("/purchase-orders", response_model=list[schemas.PurchaseOrderResponse])
def get_purchase_orders(
    status_filter: Literal["open", "draft", "ordered", "received", "cancelled"] | None = Query(
        default=None, alias="status", description="open: drafts and sent orders",
    ),
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    return purchasing_service.list_orders(db, actor.tenant_id, status_filter)


@router.get("/purchase-orders/{order_id}", response_model=schemas.PurchaseOrderResponse)
def get_purchase_order(
    order_id: uuid.UUID,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(viewer),
):
    return purchasing_service.get_order(db, actor.tenant_id, order_id)


@router.post("/purchase-orders", response_model=schemas.PurchaseOrderResponse,
             status_code=status.HTTP_201_CREATED)
def create_purchase_order(
    data: schemas.PurchaseOrderCreate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(purchaser),
):
    """A draft order; send it with /order."""
    return purchasing_service.create_order(db, actor.tenant_id, actor.user_id, data)


@router.patch("/purchase-orders/{order_id}", response_model=schemas.PurchaseOrderResponse)
def update_purchase_order(
    order_id: uuid.UUID,
    data: schemas.PurchaseOrderUpdate,
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(purchaser),
):
    return purchasing_service.update_order(db, actor.tenant_id, order_id, data)


@router.post("/purchase-orders/{order_id}/{action}", response_model=schemas.PurchaseOrderResponse)
def change_purchase_order(
    order_id: uuid.UUID,
    action: Literal["order", "cancel", "close"],
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(purchaser),
):
    """order: mark a draft as sent. cancel: a draft, or a sent order
    nothing has arrived on. close: a sent order is done; what has not
    arrived is written off."""
    return purchasing_service.change_status(db, actor.tenant_id, order_id, actor.user_id, action)
