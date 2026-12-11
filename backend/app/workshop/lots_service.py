"""Reading batches and serial numbers, and correcting a best-before date.

Lots are created by the stock documents (app/workshop/lots.py); here they
are listed per part, found by their number (a scanned serial number), and
listed by best-before date for the warehouse's expiry check.
"""

import uuid

from datetime import date
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.audit.service import AuditAction, record
from app.workshop import lots
from app.workshop.common import commit, lock_part, not_found
from app.workshop.models import (
    CustomerDB,
    MachineDB,
    PartDB,
    StockLocationDB,
    StockLotBalanceDB,
    StockLotDB,
    StockMovementDB,
    StockReceiptDB,
    WorkOrderDB,
)

# How many lots a free-text search returns at most.
SEARCH_LIMIT = 20


def _rows(db: Session, tenant_id: uuid.UUID, found: list[StockLotDB],
          include_empty: bool) -> list[dict]:
    """StockLotResponse data for `found`, with their balances."""
    if not found:
        return []
    ids = [lot.id for lot in found]
    balances: dict[uuid.UUID, list[StockLotBalanceDB]] = {}
    for balance in db.scalars(
        select(StockLotBalanceDB).where(
            StockLotBalanceDB.tenant_id == tenant_id,
            StockLotBalanceDB.lot_id.in_(ids),
            StockLotBalanceDB.quantity != 0,
        )
    ):
        balances.setdefault(balance.lot_id, []).append(balance)
    parts = {
        part_id: (article_number, name)
        for part_id, article_number, name in db.execute(
            select(PartDB.id, PartDB.article_number, PartDB.name).where(
                PartDB.tenant_id == tenant_id,
                PartDB.id.in_({lot.part_id for lot in found}),
            )
        )
    }
    rows = []
    for lot in found:
        at = sorted(balances.get(lot.id, []), key=lambda balance: balance.location_code)
        quantity = sum((balance.quantity for balance in at), Decimal("0"))
        if not include_empty and not at:
            continue
        article_number, name = parts[lot.part_id]
        rows.append({
            "id": lot.id,
            "part_id": lot.part_id,
            "article_number": article_number,
            "part_name": name,
            "number": lot.number,
            "best_before": lot.best_before,
            "created_at": lot.created_at,
            "quantity": quantity,
            "balances": at,
        })
    return rows


class LotsService:

    @staticmethod
    def part_lots(db: Session, tenant_id: uuid.UUID, part_id: uuid.UUID,
                  include_empty: bool) -> list[dict]:
        """The part's lots, first expired first; by default only those
        with stock somewhere (or below zero, to be counted)."""
        if db.scalar(select(PartDB.id).where(PartDB.id == part_id, PartDB.tenant_id == tenant_id)) is None:
            raise not_found("Part")
        found = db.scalars(
            select(StockLotDB)
            .where(StockLotDB.tenant_id == tenant_id, StockLotDB.part_id == part_id)
            .order_by(*lots.fefo_order())
        ).all()
        return _rows(db, tenant_id, list(found), include_empty)

    @staticmethod
    def search(db: Session, tenant_id: uuid.UUID, number: str | None,
               expires_before: date | None, limit: int, text: str | None = None) -> list[dict]:
        """Lots by number (any part: a scanned serial number), by part of
        a number (`text`, typed in a search box), or lots in stock whose
        best-before date is on or before `expires_before`, first expired
        first."""
        query = select(StockLotDB).where(StockLotDB.tenant_id == tenant_id)
        if number is not None:
            query = query.where(StockLotDB.normalized_number == func.upper(func.btrim(number)))
        if text is not None:
            needle = text.strip().upper().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
            query = query.where(StockLotDB.normalized_number.like(f"%{needle}%", escape="\\"))
            limit = min(limit, SEARCH_LIMIT)
        if expires_before is not None:
            in_stock = (
                select(StockLotBalanceDB.lot_id)
                .where(StockLotBalanceDB.tenant_id == tenant_id)
                .group_by(StockLotBalanceDB.lot_id)
                .having(func.sum(StockLotBalanceDB.quantity) > 0)
            )
            query = query.where(
                StockLotDB.best_before <= expires_before,
                StockLotDB.id.in_(in_stock),
            )
        found = db.scalars(query.order_by(*lots.fefo_order()).limit(limit)).all()
        return _rows(db, tenant_id, list(found), include_empty=number is not None or text is not None)

    @staticmethod
    def trace(db: Session, tenant_id: uuid.UUID, lot_id: uuid.UUID) -> dict:
        """Where a batch or serial number came from and where it went: every
        movement of the lot, oldest first, with the receipt's reference and,
        for material taken to or returned from a job, the work order, its
        customer and machine. Answers a recall or a warranty claim."""
        lot = db.scalar(select(StockLotDB).where(StockLotDB.id == lot_id, StockLotDB.tenant_id == tenant_id))
        if lot is None:
            raise not_found("Lot")
        movements = list(db.scalars(
            select(StockMovementDB)
            .where(StockMovementDB.tenant_id == tenant_id, StockMovementDB.lot_id == lot_id)
            .order_by(StockMovementDB.sequence)
        ))
        places = {
            row.id: row for row in db.scalars(select(StockLocationDB).where(
                StockLocationDB.tenant_id == tenant_id,
                StockLocationDB.id.in_({m.location_id for m in movements}),
            ))
        } if movements else {}
        order_ids = {m.work_order_id for m in movements if m.work_order_id is not None}
        orders = {}
        if order_ids:
            for order, customer, machine in db.execute(
                select(WorkOrderDB, CustomerDB, MachineDB)
                .outerjoin(MachineDB, (MachineDB.id == WorkOrderDB.machine_id)
                           & (MachineDB.tenant_id == WorkOrderDB.tenant_id))
                .outerjoin(CustomerDB, (CustomerDB.id == MachineDB.customer_id)
                           & (CustomerDB.tenant_id == MachineDB.tenant_id))
                .where(WorkOrderDB.tenant_id == tenant_id, WorkOrderDB.id.in_(order_ids))
            ):
                orders[order.id] = (order, customer, machine)
        receipt_ids = {m.receipt_id for m in movements if m.receipt_id is not None}
        references = dict(db.execute(
            select(StockReceiptDB.id, StockReceiptDB.reference)
            .where(StockReceiptDB.tenant_id == tenant_id, StockReceiptDB.id.in_(receipt_ids))
        ).all()) if receipt_ids else {}
        events = []
        for movement in movements:
            place = places.get(movement.location_id)
            order, customer, machine = orders.get(movement.work_order_id, (None, None, None))
            events.append({
                "id": movement.id,
                "created_at": movement.created_at,
                "kind": movement.kind,
                "quantity": movement.quantity,
                "location_id": movement.location_id,
                "location_code": place.code if place else "",
                "location_name": place.name if place else "",
                "user_id": movement.user_id,
                "reference": references.get(movement.receipt_id),
                "work_order_id": order.id if order else None,
                "order_number": order.order_number if order else None,
                "order_status": order.status if order else None,
                "customer_name": customer.name if customer else None,
                "machine_number": machine.machine_number if machine else None,
                "machine_model": machine.model if machine else None,
            })
        return {"lot": _rows(db, tenant_id, [lot], include_empty=True)[0], "events": events}

    @staticmethod
    def update_lot(db: Session, tenant_id: uuid.UUID, lot_id: uuid.UUID, data,
                   user_id: uuid.UUID) -> dict:
        """Correct the best-before date. Recorded in the audit log."""
        try:
            part_id = db.scalar(
                select(StockLotDB.part_id).where(StockLotDB.id == lot_id, StockLotDB.tenant_id == tenant_id)
            )
            if part_id is None:
                raise not_found("Lot")
            # The lot's date decides what is taken first; changed under the
            # same lock as every stock change of the part.
            part = lock_part(db, tenant_id, part_id)
            lot = db.get(StockLotDB, lot_id)
            if lot.best_before != data.best_before:
                record(db, AuditAction.STOCK_LOT_CHANGED, tenant_id=tenant_id,
                       actor_id=user_id, entity_type="stock_lot", entity_id=lot.id,
                       details={"article_number": part.article_number, "lot": lot.number,
                                "best_before_from": lot.best_before.isoformat() if lot.best_before else None,
                                "best_before_to": data.best_before.isoformat() if data.best_before else None})
                lot.best_before = data.best_before
            commit(db)
            return _rows(db, tenant_id, [lot], include_empty=True)[0]
        except Exception:
            db.rollback()
            raise


lots_service = LotsService()
