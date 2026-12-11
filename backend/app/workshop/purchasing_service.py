"""Purchasing (inköp): suppliers, purchase suggestions and purchase orders.

A purchase suggestion is computed, never stored: a part with a minimum
level whose stock plus what is already on order falls below it is
suggested up to its maximum level (twice the minimum when no maximum is
set). Orders are drafted, sent ("ordered"), and received with ordinary
receipts that name an order line (stock_service); the line's received
quantity grows with each receipt and the order becomes "received" when
every line has arrived in full, or when the rest is written off.

Which system owns the stock balance (Fältkoll or the ERP) is not decided
here: an order only says what was bought and what arrived.
"""

import uuid

from decimal import ROUND_CEILING, Decimal

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from app.audit.service import AuditAction, record
from app.workshop.common import check_quantity, commit, conflict, not_found, now
from app.workshop.models import (
    PartDB,
    PurchaseOrderDB,
    PurchaseOrderLineDB,
    SupplierDB,
)


SUPPLIER_EXISTS = "A supplier with that name already exists"
SUPPLIER_NAME_INDEX = "uq_suppliers_tenant_name"
ORDER_NOT_DRAFT = "Only a draft purchase order can be changed"
ORDER_NOT_ORDERED = "The purchase order is not sent"
ORDER_HAS_RECEIPTS = "Goods have already been received on the purchase order"
ORDER_EMPTY = "A purchase order needs at least one part"
SUPPLIER_ARCHIVED = "The supplier is archived"
DUPLICATE_PART = "A part can only be on a purchase order once"
OPEN_STATUSES = ("draft", "ordered")


def _invalid(detail: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=detail)


def _clean(value: str | None) -> str | None:
    if value is None:
        return None
    value = value.strip()
    return value or None


def _supplier(db: Session, tenant_id: uuid.UUID, supplier_id: uuid.UUID, lock: bool = False) -> SupplierDB:
    query = select(SupplierDB).where(SupplierDB.id == supplier_id, SupplierDB.tenant_id == tenant_id)
    if lock:
        query = query.with_for_update()
    supplier = db.scalar(query)
    if supplier is None:
        raise not_found("Supplier")
    return supplier


def _order(db: Session, tenant_id: uuid.UUID, order_id: uuid.UUID, lock: bool = False) -> PurchaseOrderDB:
    query = (
        select(PurchaseOrderDB)
        .where(PurchaseOrderDB.id == order_id, PurchaseOrderDB.tenant_id == tenant_id)
        .options(selectinload(PurchaseOrderDB.lines))
    )
    if lock:
        query = query.with_for_update()
    order = db.scalar(query)
    if order is None:
        raise not_found("Purchase order")
    return order


def on_order(db: Session, tenant_id: uuid.UUID) -> dict[uuid.UUID, Decimal]:
    """Per part: ordered but not yet received, on sent orders."""
    rows = db.execute(
        select(PurchaseOrderLineDB.part_id,
               func.sum(func.greatest(PurchaseOrderLineDB.quantity - PurchaseOrderLineDB.received_quantity, 0)))
        .join(PurchaseOrderDB, (PurchaseOrderDB.id == PurchaseOrderLineDB.purchase_order_id)
              & (PurchaseOrderDB.tenant_id == PurchaseOrderLineDB.tenant_id))
        .where(PurchaseOrderLineDB.tenant_id == tenant_id, PurchaseOrderDB.status == "ordered")
        .group_by(PurchaseOrderLineDB.part_id)
    ).all()
    return {part_id: Decimal(quantity) for part_id, quantity in rows}


def _round_up(quantity: Decimal, whole: bool) -> Decimal:
    if whole:
        return quantity.to_integral_value(rounding=ROUND_CEILING)
    return quantity.quantize(Decimal("0.001"), rounding=ROUND_CEILING)


class PurchasingService:

    # ---- suppliers ----

    @staticmethod
    def list_suppliers(db: Session, tenant_id: uuid.UUID, include_archived: bool) -> list[SupplierDB]:
        query = select(SupplierDB).where(SupplierDB.tenant_id == tenant_id)
        if not include_archived:
            query = query.where(SupplierDB.archived_at.is_(None))
        return list(db.scalars(query.order_by(SupplierDB.name_key)))

    @staticmethod
    def create_supplier(db: Session, tenant_id: uuid.UUID, data) -> SupplierDB:
        supplier = SupplierDB(
            tenant_id=tenant_id,
            name=data.name.strip(),
            customer_number=_clean(data.customer_number),
            email=_clean(data.email),
            phone=_clean(data.phone),
            notes=_clean(data.notes),
        )
        db.add(supplier)
        commit(db, SUPPLIER_NAME_INDEX, SUPPLIER_EXISTS)
        db.refresh(supplier)
        return supplier

    @staticmethod
    def update_supplier(db: Session, tenant_id: uuid.UUID, supplier_id: uuid.UUID, data) -> SupplierDB:
        supplier = _supplier(db, tenant_id, supplier_id, lock=True)
        fields = data.model_fields_set
        if "name" in fields:
            if data.name is None or not data.name.strip():
                db.rollback()
                raise _invalid("The supplier must have a name")
            supplier.name = data.name.strip()
        for field in ("customer_number", "email", "phone", "notes"):
            if field in fields:
                setattr(supplier, field, _clean(getattr(data, field)))
        if "archived" in fields and data.archived is not None:
            supplier.archived_at = now() if data.archived else None
        commit(db, SUPPLIER_NAME_INDEX, SUPPLIER_EXISTS)
        db.refresh(supplier)
        return supplier

    # ---- suggestions ----

    @staticmethod
    def suggestions(db: Session, tenant_id: uuid.UUID) -> list[dict]:
        """Parts to order: stock plus what is on order is below the
        minimum level. Suggested up to the maximum level (or twice the
        minimum), grouped by supplier in the list's order."""
        ordered = on_order(db, tenant_id)
        suppliers = {s.id: s for s in db.scalars(select(SupplierDB).where(SupplierDB.tenant_id == tenant_id))}
        rows = []
        parts = db.scalars(
            select(PartDB)
            .where(PartDB.tenant_id == tenant_id, PartDB.min_level.is_not(None))
            .options(selectinload(PartDB.balances))
        )
        for part in parts:
            stock = part.stock_quantity
            coming = ordered.get(part.id, Decimal("0"))
            available = stock + coming
            if available >= part.min_level:
                continue
            target = part.max_level if part.max_level is not None else part.min_level * 2
            quantity = _round_up(max(target - available, Decimal("0")), part.whole_units)
            if quantity <= 0:
                continue
            supplier = suppliers.get(part.supplier_id)
            rows.append({
                "part_id": part.id,
                "article_number": part.article_number,
                "name": part.name,
                "unit": part.unit,
                "stock": stock,
                "on_order": coming,
                "min_level": part.min_level,
                "max_level": part.max_level,
                "suggested_quantity": quantity,
                "supplier_id": supplier.id if supplier else None,
                "supplier_name": supplier.name if supplier else None,
                "supplier_article_number": part.supplier_article_number,
                "purchase_price": part.purchase_price,
                "lead_time_days": part.lead_time_days,
            })
        rows.sort(key=lambda row: ((row["supplier_name"] or "￿").upper(), row["article_number"]))
        return rows

    # ---- orders ----

    @staticmethod
    def list_orders(db: Session, tenant_id: uuid.UUID, status_filter: str | None) -> list[PurchaseOrderDB]:
        query = (
            select(PurchaseOrderDB)
            .where(PurchaseOrderDB.tenant_id == tenant_id)
            .options(selectinload(PurchaseOrderDB.lines))
        )
        if status_filter == "open":
            query = query.where(PurchaseOrderDB.status.in_(OPEN_STATUSES))
        elif status_filter is not None:
            query = query.where(PurchaseOrderDB.status == status_filter)
        return list(db.scalars(query.order_by(PurchaseOrderDB.number.desc()).limit(200)))

    @staticmethod
    def get_order(db: Session, tenant_id: uuid.UUID, order_id: uuid.UUID) -> PurchaseOrderDB:
        return _order(db, tenant_id, order_id)

    @staticmethod
    def _set_lines(db: Session, tenant_id: uuid.UUID, order: PurchaseOrderDB, lines) -> None:
        if not lines:
            raise _invalid(ORDER_EMPTY)
        if len({line.part_id for line in lines}) != len(lines):
            raise _invalid(DUPLICATE_PART)
        parts = {
            part.id: part for part in db.scalars(
                select(PartDB).where(PartDB.tenant_id == tenant_id, PartDB.id.in_([line.part_id for line in lines]))
            )
        }
        order.lines.clear()
        db.flush()
        for position, line in enumerate(lines):
            part = parts.get(line.part_id)
            if part is None:
                raise not_found("Part")
            check_quantity(part, line.quantity)
            order.lines.append(PurchaseOrderLineDB(
                tenant_id=tenant_id,
                position=position,
                part_id=part.id,
                quantity=line.quantity,
                unit_price=line.unit_price if line.unit_price is not None else part.purchase_price,
            ))

    @staticmethod
    def create_order(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID, data) -> PurchaseOrderDB:
        try:
            supplier = _supplier(db, tenant_id, data.supplier_id)
            if supplier.archived_at is not None:
                raise conflict(SUPPLIER_ARCHIVED)
            # Numbers per company in order: lock the company's orders' max.
            db.execute(select(func.pg_advisory_xact_lock(func.hashtext(f"purchase_orders:{tenant_id}"))))
            number = (db.scalar(
                select(func.max(PurchaseOrderDB.number)).where(PurchaseOrderDB.tenant_id == tenant_id)
            ) or 0) + 1
            order = PurchaseOrderDB(
                tenant_id=tenant_id, number=number, supplier_id=supplier.id, status="draft",
                note=_clean(data.note), expected_date=data.expected_date, created_by=user_id,
            )
            db.add(order)
            db.flush()
            PurchasingService._set_lines(db, tenant_id, order, data.lines)
        except Exception:
            db.rollback()
            raise
        commit(db)
        return _order(db, tenant_id, order.id)

    @staticmethod
    def update_order(db: Session, tenant_id: uuid.UUID, order_id: uuid.UUID, data) -> PurchaseOrderDB:
        try:
            order = _order(db, tenant_id, order_id, lock=True)
            fields = data.model_fields_set
            if order.status != "draft":
                # A sent order: only its note and expected date can change.
                if fields - {"note", "expected_date"}:
                    raise conflict(ORDER_NOT_DRAFT)
            if "supplier_id" in fields and data.supplier_id is not None:
                supplier = _supplier(db, tenant_id, data.supplier_id)
                if supplier.archived_at is not None:
                    raise conflict(SUPPLIER_ARCHIVED)
                order.supplier_id = supplier.id
            if "note" in fields:
                order.note = _clean(data.note)
            if "expected_date" in fields:
                order.expected_date = data.expected_date
            if "lines" in fields and data.lines is not None:
                PurchasingService._set_lines(db, tenant_id, order, data.lines)
        except Exception:
            db.rollback()
            raise
        commit(db)
        return _order(db, tenant_id, order_id)

    @staticmethod
    def change_status(db: Session, tenant_id: uuid.UUID, order_id: uuid.UUID, user_id: uuid.UUID,
                      action: str) -> PurchaseOrderDB:
        """"order": draft -> ordered. "cancel": a draft, or a sent order
        nothing has arrived on, -> cancelled. "close": a sent order ->
        received, writing off what has not arrived."""
        try:
            order = _order(db, tenant_id, order_id, lock=True)
            received = any(line.received_quantity > 0 for line in order.lines)
            if action == "order":
                if order.status != "draft":
                    raise conflict(ORDER_NOT_DRAFT)
                if not order.lines:
                    raise _invalid(ORDER_EMPTY)
                order.status, order.ordered_at, order.ordered_by = "ordered", now(), user_id
                audit = AuditAction.PURCHASE_ORDER_ORDERED
            elif action == "cancel":
                if order.status not in OPEN_STATUSES:
                    raise conflict(ORDER_NOT_ORDERED)
                if received:
                    raise conflict(ORDER_HAS_RECEIPTS)
                order.status, order.closed_at, order.closed_by = "cancelled", now(), user_id
                audit = AuditAction.PURCHASE_ORDER_CANCELLED
            else:
                if order.status != "ordered":
                    raise conflict(ORDER_NOT_ORDERED)
                order.status, order.closed_at, order.closed_by = "received", now(), user_id
                audit = AuditAction.PURCHASE_ORDER_CLOSED
            supplier = db.get(SupplierDB, order.supplier_id)
            record(db, audit, tenant_id=tenant_id, actor_id=user_id, entity_type="purchase_order",
                   entity_id=order.id, details={
                       "number": order.number, "supplier": supplier.name if supplier else None,
                       "lines": len(order.lines),
                       "missing": [
                           {"part_id": str(line.part_id),
                            "quantity": f"{(line.quantity - line.received_quantity).normalize():f}"}
                           for line in order.lines if line.received_quantity < line.quantity
                       ] if action == "close" else [],
                   })
        except Exception:
            db.rollback()
            raise
        commit(db)
        return _order(db, tenant_id, order_id)


def receive_on_line(db: Session, tenant_id: uuid.UUID, line_id: uuid.UUID, part_id: uuid.UUID,
                    quantity: Decimal) -> PurchaseOrderLineDB:
    """Called by a receipt inside its transaction: add `quantity` to the
    line and mark the order received when every line is complete. The
    order must be sent; more than ordered is accepted (a supplier may
    deliver a full package)."""
    line = db.scalar(select(PurchaseOrderLineDB).where(
        PurchaseOrderLineDB.id == line_id, PurchaseOrderLineDB.tenant_id == tenant_id,
    ))
    if line is None:
        raise not_found("Purchase order line")
    order = db.scalar(
        select(PurchaseOrderDB)
        .where(PurchaseOrderDB.id == line.purchase_order_id, PurchaseOrderDB.tenant_id == tenant_id)
        .with_for_update()
    )
    if order.status != "ordered":
        raise conflict(ORDER_NOT_ORDERED)
    if line.part_id != part_id:
        raise _invalid("The purchase order line is for another part")
    line.received_quantity = line.received_quantity + quantity
    db.flush()
    lines = db.scalars(select(PurchaseOrderLineDB).where(
        PurchaseOrderLineDB.purchase_order_id == order.id, PurchaseOrderLineDB.tenant_id == tenant_id,
    )).all()
    if all(item.received_quantity >= item.quantity for item in lines):
        order.status, order.closed_at = "received", now()
    return line


purchasing_service = PurchasingService()
