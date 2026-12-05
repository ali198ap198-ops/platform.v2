"""Field service on a work order besides the clock: travel and call-outs,
photos, and the machine's history.

Technicians add them to their own jobs and to unassigned ones, like the
work text; the office (MANAGE_WORK_ORDERS) to any job. Nothing is added
to an invoiced job, and travel is changed only until the job is
completed: to change it after that, the office reopens the job.
"""

import uuid

from collections import defaultdict
from decimal import Decimal
from pathlib import Path

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.audit.service import AuditAction, record
from app.core.config import settings
from app.workshop import part_images
from app.workshop.common import (
    CLOSED_STATUSES,
    check_may_work_on,
    commit,
    conflict,
    get_work_order,
    is_office,
    not_found,
)
from app.workshop.models import (
    MachineDB,
    PartDB,
    PartReturnDB,
    PartWithdrawalDB,
    WorkOrderChargeDB,
    WorkOrderDB,
    WorkOrderPhotoDB,
)


# Photos are kept larger than part images, so a nameplate stays readable.
PHOTO_MAX_SIDE = 2048
PHOTO_CONTENT_TYPE = part_images.CONTENT_TYPE

JOB_CLOSED_FOR_CHARGES = "Travel can be changed until the job is completed. The office can reopen it."
JOB_INVOICED = "The work order is already invoiced"
NOT_YOURS = "Only the one who added it, or the office, can remove it"


def photo_dir(tenant_id: uuid.UUID) -> Path:
    return settings.STORAGE_DIR / "work-order-photos" / str(tenant_id)


def unit_price(kind: str) -> Decimal | None:
    """The configured price of one hour, call-out or kilometre."""
    if kind == "travel_time":
        rate = settings.WORKSHOP_TRAVEL_RATE
        return Decimal(str(rate if rate is not None else settings.WORKSHOP_HOURLY_RATE))
    rate = settings.WORKSHOP_CALLOUT_FEE if kind == "callout" else settings.WORKSHOP_MILEAGE_RATE
    return None if rate is None else Decimal(str(rate))


def charge_rows(charges: list[WorkOrderChargeDB]) -> list[dict]:
    rows = []
    for charge in charges:
        price = unit_price(charge.kind)
        rows.append({
            "id": charge.id,
            "kind": charge.kind,
            "quantity": charge.quantity,
            "note": charge.note,
            "user_id": charge.user_id,
            "created_at": charge.created_at,
            "unit_price": price,
            "amount": None if price is None else (price * charge.quantity).quantize(Decimal("0.01")),
        })
    return rows


def charges_of(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID) -> list[WorkOrderChargeDB]:
    return list(db.scalars(
        select(WorkOrderChargeDB)
        .where(WorkOrderChargeDB.tenant_id == tenant_id, WorkOrderChargeDB.work_order_id == work_order_id)
        .order_by(WorkOrderChargeDB.created_at, WorkOrderChargeDB.id)
    ))


def photos_of(db: Session, tenant_id: uuid.UUID, work_order_ids) -> dict[uuid.UUID, list[WorkOrderPhotoDB]]:
    """Work order id -> its photos, oldest first."""
    photos: dict[uuid.UUID, list[WorkOrderPhotoDB]] = defaultdict(list)
    if not work_order_ids:
        return photos
    for photo in db.scalars(
        select(WorkOrderPhotoDB)
        .where(WorkOrderPhotoDB.tenant_id == tenant_id, WorkOrderPhotoDB.work_order_id.in_(list(work_order_ids)))
        .order_by(WorkOrderPhotoDB.created_at, WorkOrderPhotoDB.id)
    ):
        photos[photo.work_order_id].append(photo)
    return photos


def _net_quantities_per_order(db: Session, tenant_id: uuid.UUID,
                              order_ids: list[uuid.UUID]) -> dict[uuid.UUID, dict[uuid.UUID, Decimal]]:
    """Work order id -> part id -> withdrawn minus returned, for many
    orders in two queries (net_quantities does one order)."""
    net: dict[uuid.UUID, dict[uuid.UUID, Decimal]] = {order_id: {} for order_id in order_ids}
    if not order_ids:
        return net
    for table, sign in ((PartWithdrawalDB, 1), (PartReturnDB, -1)):
        for order_id, part_id, quantity in db.execute(
            select(table.work_order_id, table.part_id, func.sum(table.quantity))
            .where(table.tenant_id == tenant_id, table.work_order_id.in_(order_ids))
            .group_by(table.work_order_id, table.part_id)
        ):
            parts = net[order_id]
            parts[part_id] = parts.get(part_id, Decimal("0")) + sign * quantity
    return net


def machine_history(db: Session, tenant_id: uuid.UUID, machine_id: uuid.UUID,
                    exclude: uuid.UUID | None = None) -> list[dict]:
    """The machine's completed and invoiced jobs, newest first: what was
    done, by whom, the parts fitted (net of returns) and the photos."""
    query = select(WorkOrderDB).where(
        WorkOrderDB.tenant_id == tenant_id,
        WorkOrderDB.machine_id == machine_id,
        WorkOrderDB.status.in_(CLOSED_STATUSES),
    )
    if exclude is not None:
        query = query.where(WorkOrderDB.id != exclude)
    orders = list(db.scalars(query.order_by(WorkOrderDB.completed_at.desc().nulls_last())))
    photos = photos_of(db, tenant_id, [order.id for order in orders])

    fitted = _net_quantities_per_order(db, tenant_id, [order.id for order in orders])
    part_ids = {part_id for net in fitted.values() for part_id in net}
    parts = {
        part.id: part
        for part in db.scalars(select(PartDB).where(PartDB.tenant_id == tenant_id, PartDB.id.in_(part_ids)))
    } if part_ids else {}

    history = []
    for order in orders:
        lines = [
            {
                "part_id": part_id,
                "article_number": parts[part_id].article_number,
                "name": parts[part_id].name,
                "unit": parts[part_id].unit,
                "quantity": quantity,
            }
            for part_id, quantity in fitted[order.id].items()
            if quantity > 0 and part_id in parts
        ]
        lines.sort(key=lambda line: line["name"].lower())
        history.append({
            "work_order_id": order.id,
            "order_number": order.order_number,
            "status": order.status,
            "completed_at": order.completed_at,
            "completed_by": order.completed_by,
            "text": order.work_text or order.description,
            "parts": lines,
            "photos": photos.get(order.id, []),
        })
    return history


class FieldService:

    @staticmethod
    def add_charge(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID,
                   user_id: uuid.UUID, role: str, data) -> dict:
        try:
            work_order = get_work_order(db, tenant_id, work_order_id, lock=True)
            check_may_work_on(work_order, user_id, role)
            if work_order.status in CLOSED_STATUSES:
                raise conflict(JOB_CLOSED_FOR_CHARGES)
            charge = WorkOrderChargeDB(
                tenant_id=tenant_id, work_order_id=work_order.id, kind=data.kind,
                quantity=data.quantity, note=data.note, user_id=user_id,
            )
            db.add(charge)
            commit(db)
            db.refresh(charge)
            return charge_rows([charge])[0]
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def remove_charge(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID,
                      charge_id: uuid.UUID, user_id: uuid.UUID, role: str) -> None:
        try:
            work_order = get_work_order(db, tenant_id, work_order_id, lock=True)
            charge = db.scalar(
                select(WorkOrderChargeDB).where(
                    WorkOrderChargeDB.id == charge_id,
                    WorkOrderChargeDB.tenant_id == tenant_id,
                    WorkOrderChargeDB.work_order_id == work_order.id,
                )
            )
            if charge is None:
                raise not_found("Charge")
            if charge.user_id != user_id and not is_office(role):
                raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=NOT_YOURS)
            if work_order.status in CLOSED_STATUSES:
                raise conflict(JOB_CLOSED_FOR_CHARGES)
            record(
                db, AuditAction.WORK_ORDER_CHARGE_REMOVED, tenant_id=tenant_id, actor_id=user_id,
                entity_type="work_order", entity_id=work_order.id,
                details={
                    "order_number": work_order.order_number, "kind": charge.kind,
                    "quantity": f"{charge.quantity:.2f}", "added_by": str(charge.user_id),
                },
            )
            db.delete(charge)
            commit(db)
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def add_photo(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID,
                  user_id: uuid.UUID, role: str, kind: str, caption: str | None,
                  content: bytes) -> WorkOrderPhotoDB:
        """Check and re-encode the photo (upright WebP without metadata,
        such as the phone's GPS position), store the file, then the row."""
        webp, (width, height) = part_images.encode_webp(content, PHOTO_MAX_SIDE)
        file_name = None
        try:
            work_order = get_work_order(db, tenant_id, work_order_id, lock=True)
            check_may_work_on(work_order, user_id, role)
            if work_order.status == "invoiced":
                raise conflict(JOB_INVOICED)
            file_name = part_images.write_webp(photo_dir(tenant_id), webp)
            photo = WorkOrderPhotoDB(
                tenant_id=tenant_id, work_order_id=work_order.id, machine_id=work_order.machine_id,
                kind=kind, caption=(caption or "").strip() or None, file_name=file_name,
                width=width, height=height, user_id=user_id,
            )
            db.add(photo)
            commit(db)
            db.refresh(photo)
            return photo
        except Exception:
            db.rollback()
            if file_name is not None:
                (photo_dir(tenant_id) / file_name).unlink(missing_ok=True)
            raise

    @staticmethod
    def photo_file(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID,
                   photo_id: uuid.UUID) -> Path:
        photo = db.scalar(
            select(WorkOrderPhotoDB).where(
                WorkOrderPhotoDB.id == photo_id,
                WorkOrderPhotoDB.tenant_id == tenant_id,
                WorkOrderPhotoDB.work_order_id == work_order_id,
            )
        )
        path = photo_dir(tenant_id) / photo.file_name if photo is not None else None
        if path is None or not path.is_file():
            raise not_found("Photo")
        return path

    @staticmethod
    def remove_photo(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID,
                     photo_id: uuid.UUID, user_id: uuid.UUID, role: str) -> None:
        try:
            work_order = get_work_order(db, tenant_id, work_order_id, lock=True)
            photo = db.scalar(
                select(WorkOrderPhotoDB).where(
                    WorkOrderPhotoDB.id == photo_id,
                    WorkOrderPhotoDB.tenant_id == tenant_id,
                    WorkOrderPhotoDB.work_order_id == work_order.id,
                )
            )
            if photo is None:
                raise not_found("Photo")
            if photo.user_id != user_id and not is_office(role):
                raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=NOT_YOURS)
            if work_order.status == "invoiced":
                raise conflict(JOB_INVOICED)
            file_name = photo.file_name
            record(
                db, AuditAction.WORK_ORDER_PHOTO_REMOVED, tenant_id=tenant_id, actor_id=user_id,
                entity_type="work_order", entity_id=work_order.id,
                details={
                    "order_number": work_order.order_number, "kind": photo.kind,
                    "added_by": str(photo.user_id),
                },
            )
            db.delete(photo)
            commit(db)
        except Exception:
            db.rollback()
            raise
        # The row is gone; the file goes after it, so a failed commit
        # never leaves a row without its file.
        (photo_dir(tenant_id) / file_name).unlink(missing_ok=True)

    @staticmethod
    def history(db: Session, tenant_id: uuid.UUID, machine_id: uuid.UUID) -> list[dict]:
        if not db.scalar(select(MachineDB.id).where(MachineDB.id == machine_id, MachineDB.tenant_id == tenant_id)):
            raise not_found("Machine")
        return machine_history(db, tenant_id, machine_id)


field_service = FieldService()
