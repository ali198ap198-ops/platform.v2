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
from app.workshop.models import PartDB, StockLotBalanceDB, StockLotDB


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
               expires_before: date | None, limit: int) -> list[dict]:
        """Lots by number (any part: a scanned serial number), or lots in
        stock whose best-before date is on or before `expires_before`,
        first expired first."""
        query = select(StockLotDB).where(StockLotDB.tenant_id == tenant_id)
        if number is not None:
            query = query.where(StockLotDB.normalized_number == func.upper(func.btrim(number)))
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
        return _rows(db, tenant_id, list(found), include_empty=number is not None)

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
