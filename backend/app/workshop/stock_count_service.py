"""Stock counts (inventeringar): many balances counted by many people,
reviewed and approved as a whole.

A count is created with its lines: the balances to count (per batch or
serial number for a part that has them). Anyone who may count adds
entries; several people may count the same line, and the entries of the
line's current round add up to what was counted. The stock expected is
read when a line is first counted in a round, with the ledger position
it was read at, so stock moved while the count goes on (a technician
taking a filter) is kept: approval posts only the difference between
what was counted and what was expected then.

counting -> review (submitted) -> approved, or back to counting for a
recount of some lines, or cancelled. Approval posts every difference to
the ledger (kind stock_count) in one transaction, by someone who did not
count in it, and locks the count (trigger stock_counts_locked).
"""

import uuid

from collections import defaultdict
from decimal import Decimal

from fastapi import HTTPException, status
from sqlalchemy import and_, exists, func, or_, select, union_all
from sqlalchemy.orm import Session

from app.audit.service import AuditAction, record
from app.security.models import UserDB
from app.workshop import ledger, lots
from app.workshop.common import (
    check_quantity,
    commit,
    conflict,
    lock_part,
    lock_stock_counts,
    not_found,
    now,
)
from app.workshop.locations_service import active_location
from app.workshop.open_counts import OPEN_STATUSES
from app.workshop.schemas import DEFAULT_ROLLING_PARTS
from app.workshop.models import (
    PartDB,
    ReconciliationDB,
    StockBalanceDB,
    StockCountDB,
    StockCountEntryDB,
    StockCountLineDB,
    StockCountUnknownDB,
    StockLocationDB,
    StockLotBalanceDB,
    StockMovementDB,
)


# Movements after a line's snapshot that make its count stale: the
# balance was counted again elsewhere, or its stock was put into or taken
# out of lots.
COUNTING_KINDS = ("count_adjustment", "stock_count", "tracking_change")

NOTHING_TO_COUNT = (
    "There is nothing to count here that is not already being counted in another count"
)
NOT_COUNTING = "The count is not open for counting"
NOT_IN_REVIEW = "The count is not in review"
COUNT_CLOSED = "The count is approved or cancelled"
OUTSIDE_COUNT = "The location is not part of the count"
BELOW_ZERO = "The counted quantity cannot be below zero"
SELF_APPROVAL = "You counted in this count. Someone else must approve it."
UNKNOWN_RESOLVED = "The item is already linked to a part or dismissed"
TRACKING_CHANGED = "The part's batch or serial tracking changed after the count was created"
CANCEL_NOT_ALLOWED = (
    "Only the person who created the count, or someone who approves counts, can cancel it"
)


def lines_not_counted(number: int) -> str:
    return f"{number} lines are not counted yet. Count them (0 if none are there)."


def unknowns_open(number: int) -> str:
    return f"{number} unknown items are not linked to a part or dismissed yet"


def counted_since(number: int) -> str:
    return (
        f"The stock of {number} lines was counted again or got batch or serial numbers "
        "after it was counted here. Send them for a recount."
    )


# -------------------------
# Helpers
# -------------------------

def _get_count(
    db: Session, tenant_id: uuid.UUID, count_id: uuid.UUID, lock: str | None = None,
) -> StockCountDB:
    """The count, or 404. lock "share": no one may approve, submit,
    recount or cancel it until the transaction ends; "update": no one may
    count in it either."""
    query = select(StockCountDB).where(
        StockCountDB.id == count_id, StockCountDB.tenant_id == tenant_id,
    )
    if lock == "share":
        query = query.with_for_update(read=True)
    elif lock == "update":
        query = query.with_for_update()
    count = db.scalar(query.execution_options(populate_existing=True))
    if count is None:
        raise not_found("Stock count")
    return count


def _unprocessable(detail: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=detail)


def _scope(db: Session, tenant_id: uuid.UUID, root_id: uuid.UUID | None) -> set[uuid.UUID] | None:
    """The location and every location in it; None for all."""
    if root_id is None:
        return None
    children: dict[uuid.UUID, list[uuid.UUID]] = defaultdict(list)
    for location_id, parent_id in db.execute(
        select(StockLocationDB.id, StockLocationDB.parent_id)
        .where(StockLocationDB.tenant_id == tenant_id)
    ):
        children[parent_id].append(location_id)
    found = {root_id}
    stack = [root_id]
    while stack:
        for child in children[stack.pop()]:
            if child not in found:
                found.add(child)
                stack.append(child)
    return found


def _counted_location(db: Session, tenant_id: uuid.UUID, count: StockCountDB,
                      location_id: uuid.UUID) -> StockLocationDB:
    location = active_location(db, tenant_id, location_id)
    scope = _scope(db, tenant_id, count.location_id)
    if scope is not None and location.id not in scope:
        raise _unprocessable(OUTSIDE_COUNT)
    return location


def _longest_uncounted(
    db: Session, tenant_id: uuid.UUID, part_ids: set[uuid.UUID], limit: int,
) -> set[uuid.UUID]:
    """Of `part_ids`, the `limit` parts whose last approved count (single
    or in a stock count) is oldest; never counted first."""
    if not part_ids:
        return set()
    counted = union_all(
        select(ReconciliationDB.part_id.label("part_id"), ReconciliationDB.reviewed_at.label("at"))
        .where(ReconciliationDB.tenant_id == tenant_id, ReconciliationDB.status == "approved"),
        select(StockCountLineDB.part_id.label("part_id"), StockCountDB.approved_at.label("at"))
        .join(StockCountDB, StockCountDB.id == StockCountLineDB.count_id)
        .where(StockCountDB.tenant_id == tenant_id, StockCountDB.status == "approved"),
    ).subquery()
    latest = (
        select(counted.c.part_id, func.max(counted.c.at).label("at"))
        .group_by(counted.c.part_id)
        .subquery()
    )
    return set(db.scalars(
        select(PartDB.id)
        .outerjoin(latest, latest.c.part_id == PartDB.id)
        .where(PartDB.tenant_id == tenant_id, PartDB.id.in_(part_ids))
        .order_by(latest.c.at.asc().nulls_first(), PartDB.article_number)
        .limit(limit)
    ))


def _lines_for(
    db: Session, tenant_id: uuid.UUID, balances: list[tuple[uuid.UUID, uuid.UUID]],
) -> list[tuple[uuid.UUID, uuid.UUID, uuid.UUID | None]]:
    """(part, location, lot) to count for each balance: the balance itself
    for an untracked part; for a tracked one, its lots at the location that
    are not zero, or all its lots there if every one is."""
    part_ids = {part_id for part_id, _ in balances}
    tracked = set(db.scalars(
        select(PartDB.id).where(
            PartDB.tenant_id == tenant_id, PartDB.id.in_(part_ids), PartDB.tracking != "none",
        )
    )) if part_ids else set()

    lot_rows: dict[tuple[uuid.UUID, uuid.UUID], list[tuple[uuid.UUID, Decimal]]] = defaultdict(list)
    if tracked:
        for part_id, location_id, lot_id, quantity in db.execute(
            select(
                StockLotBalanceDB.part_id, StockLotBalanceDB.location_id,
                StockLotBalanceDB.lot_id, StockLotBalanceDB.quantity,
            ).where(StockLotBalanceDB.tenant_id == tenant_id, StockLotBalanceDB.part_id.in_(tracked))
        ):
            lot_rows[(part_id, location_id)].append((lot_id, quantity))

    lines = []
    for part_id, location_id in balances:
        if part_id not in tracked:
            lines.append((part_id, location_id, None))
            continue
        rows = lot_rows.get((part_id, location_id), [])
        in_stock = [lot_id for lot_id, quantity in rows if quantity != 0]
        for lot_id in in_stock or [lot_id for lot_id, _ in rows]:
            lines.append((part_id, location_id, lot_id))
    return lines


def _lot_for(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID, part: PartDB,
             number: str | None, best_before) -> uuid.UUID | None:
    if lots.is_tracked(part):
        if number is None:
            raise lots.unprocessable(lots.LOT_REQUIRED_FOR_COUNT)
        return lots.get_or_create_lot(
            db, tenant_id, part, number, best_before, user_id,
            require_best_before=part.tracks_best_before,
        ).id
    if number is not None or best_before is not None:
        raise lots.unprocessable(lots.NOT_TRACKED)
    return None


def _line_of(db: Session, count: StockCountDB, part_id: uuid.UUID,
             location_id: uuid.UUID, lot_id: uuid.UUID | None) -> StockCountLineDB:
    """The count's line for the balance, added as found if it has none.
    The caller holds lock_stock_counts and the part's lock."""
    query = select(StockCountLineDB).where(
        StockCountLineDB.count_id == count.id,
        StockCountLineDB.part_id == part_id,
        StockCountLineDB.location_id == location_id,
    )
    query = query.where(
        StockCountLineDB.lot_id == lot_id if lot_id is not None else StockCountLineDB.lot_id.is_(None)
    )
    line = db.scalar(query)
    if line is None:
        line = StockCountLineDB(
            tenant_id=count.tenant_id, count_id=count.id, part_id=part_id,
            location_id=location_id, lot_id=lot_id, round=1, found=True, recount=False,
        )
        db.add(line)
        db.flush()
    return line


def _check_tracking(line: StockCountLineDB, part: PartDB) -> None:
    if (line.lot_id is not None) != lots.is_tracked(part):
        raise conflict(TRACKING_CHANGED)


def _balance_movements(line: StockCountLineDB):
    """Conditions for the movements of the line's balance."""
    conditions = [
        StockMovementDB.tenant_id == line.tenant_id,
        StockMovementDB.part_id == line.part_id,
        StockMovementDB.location_id == line.location_id,
    ]
    if line.lot_id is not None:
        conditions.append(StockMovementDB.lot_id == line.lot_id)
    return conditions


def _snapshot(db: Session, line: StockCountLineDB) -> None:
    """The first entry of a round: record the stock expected and the
    ledger position it was read at. The caller holds the part's lock, so
    no movement of the balance is in flight."""
    if line.expected_quantity is not None:
        return
    if line.lot_id is not None:
        expected = lots.lot_balance(db, line.tenant_id, line.part_id, line.location_id, line.lot_id)
    else:
        expected = ledger.balance(db, line.tenant_id, line.part_id, line.location_id)
    sequence = db.scalar(select(func.max(StockMovementDB.sequence)).where(*_balance_movements(line)))
    line.expected_quantity = expected
    line.expected_sequence = sequence or 0


def _counted(db: Session, line_ids) -> dict[uuid.UUID, Decimal]:
    """Line id -> the sum of its current round's entries, for the lines
    counted in it."""
    if not line_ids:
        return {}
    return dict(db.execute(
        select(StockCountEntryDB.line_id, func.sum(StockCountEntryDB.quantity))
        .join(StockCountLineDB, and_(
            StockCountLineDB.id == StockCountEntryDB.line_id,
            StockCountLineDB.round == StockCountEntryDB.round,
        ))
        .where(StockCountEntryDB.line_id.in_(line_ids))
        .group_by(StockCountEntryDB.line_id)
    ).all())


def _after_snapshot(line_model=StockCountLineDB):
    """Join condition: a movement of the line's balance after its snapshot."""
    return and_(
        StockMovementDB.tenant_id == line_model.tenant_id,
        StockMovementDB.part_id == line_model.part_id,
        StockMovementDB.location_id == line_model.location_id,
        or_(line_model.lot_id.is_(None), StockMovementDB.lot_id == line_model.lot_id),
        StockMovementDB.sequence > line_model.expected_sequence,
    )


def _moved_since(db: Session, count_id: uuid.UUID) -> dict[uuid.UUID, Decimal]:
    """Line id -> the net stock moved in or out of its balance since its
    snapshot, for the lines where any was."""
    return dict(db.execute(
        select(StockCountLineDB.id, func.sum(StockMovementDB.quantity))
        .join(StockMovementDB, _after_snapshot())
        .where(StockCountLineDB.count_id == count_id, StockCountLineDB.expected_sequence.is_not(None))
        .group_by(StockCountLineDB.id)
    ).all())


def _stale_lines(db: Session, count_id: uuid.UUID) -> int:
    """Lines whose balance was counted again or re-tracked after their
    snapshot."""
    return db.scalar(
        select(func.count(func.distinct(StockCountLineDB.id)))
        .join(StockMovementDB, _after_snapshot())
        .where(StockCountLineDB.count_id == count_id, StockMovementDB.kind.in_(COUNTING_KINDS))
    )


def _uncounted(db: Session, count_id: uuid.UUID) -> int:
    entry = exists().where(
        StockCountEntryDB.line_id == StockCountLineDB.id,
        StockCountEntryDB.round == StockCountLineDB.round,
    )
    return db.scalar(
        select(func.count()).select_from(StockCountLineDB)
        .where(StockCountLineDB.count_id == count_id, ~entry)
    )


def _open_unknowns(db: Session, count_id: uuid.UUID) -> int:
    return db.scalar(
        select(func.count()).select_from(StockCountUnknownDB)
        .where(StockCountUnknownDB.count_id == count_id, StockCountUnknownDB.resolution.is_(None))
    )


def _counted_by(db: Session, count_id: uuid.UUID, user_id: uuid.UUID) -> bool:
    """The user has an entry in the count, or registered goods in it."""
    entry = exists().where(StockCountEntryDB.count_id == count_id, StockCountEntryDB.user_id == user_id)
    unknown = exists().where(
        StockCountUnknownDB.count_id == count_id, StockCountUnknownDB.user_id == user_id,
    )
    return db.scalar(select(or_(entry, unknown)))


def _check_line_totals(db: Session, lines, parts: dict[uuid.UUID, PartDB]) -> None:
    sums = _counted(db, [line.id for line in lines])
    for line in lines:
        total = sums.get(line.id, Decimal("0"))
        if total < 0:
            raise _unprocessable(BELOW_ZERO)
        if parts[line.part_id].tracking == "serial" and total > 1:
            raise _unprocessable(lots.SERIAL_IS_ONE_UNIT)


def _emails(db: Session, user_ids: set[uuid.UUID]) -> dict[uuid.UUID, str]:
    if not user_ids:
        return {}
    return dict(db.execute(select(UserDB.id, UserDB.email).where(UserDB.id.in_(user_ids))).all())


def shows_expected(count: StockCountDB, can_approve: bool) -> bool:
    """Counters of a blind count do not see what the system expects; the
    one who reviews it does, and everyone once it is closed."""
    if not count.blind or count.status in ("approved", "cancelled"):
        return True
    return can_approve and count.status == "review"


def _value(difference: Decimal | None, price: Decimal | None) -> Decimal | None:
    if difference is None or price is None:
        return None
    return (difference * price).quantize(Decimal("0.01"))


# -------------------------
# Responses
# -------------------------

def _summary_query(tenant_id: uuid.UUID):
    line_count = (
        select(func.count()).select_from(StockCountLineDB)
        .where(StockCountLineDB.count_id == StockCountDB.id)
        .correlate(StockCountDB).scalar_subquery()
    )
    entry = exists().where(
        StockCountEntryDB.line_id == StockCountLineDB.id,
        StockCountEntryDB.round == StockCountLineDB.round,
    )
    counted_count = (
        select(func.count()).select_from(StockCountLineDB)
        .where(StockCountLineDB.count_id == StockCountDB.id, entry)
        .correlate(StockCountDB).scalar_subquery()
    )
    open_unknown_count = (
        select(func.count()).select_from(StockCountUnknownDB)
        .where(StockCountUnknownDB.count_id == StockCountDB.id, StockCountUnknownDB.resolution.is_(None))
        .correlate(StockCountDB).scalar_subquery()
    )
    return (
        select(StockCountDB, line_count, counted_count, open_unknown_count)
        .where(StockCountDB.tenant_id == tenant_id)
    )


_SUMMARY_FIELDS = (
    "id", "name", "kind", "blind", "location_id", "status", "notes", "created_by", "created_at",
    "submitted_by", "submitted_at", "approved_by", "approved_at", "cancelled_by", "cancelled_at",
)


def _summary(count: StockCountDB, line_count: int, counted_count: int, open_unknown_count: int) -> dict:
    return {
        **{field: getattr(count, field) for field in _SUMMARY_FIELDS},
        "line_count": line_count,
        "counted_count": counted_count,
        "open_unknown_count": open_unknown_count,
    }


def _line_rows(db: Session, count: StockCountDB, lines: list[StockCountLineDB],
               visible: bool) -> list[dict]:
    sums = _counted(db, [line.id for line in lines])
    # Stock moved since a snapshot matters until the count is decided; after
    # approval the count's own movements would show as moved.
    live = visible and count.status in OPEN_STATUSES
    moved = _moved_since(db, count.id) if live else {}
    emails = _emails(db, {entry.user_id for line in lines for entry in line.entries})
    rows = []
    for line in lines:
        counted = sums.get(line.id)
        expected = line.expected_quantity if visible else None
        difference = counted - expected if counted is not None and expected is not None else None
        price = line.part.purchase_price
        rows.append({
            "id": line.id,
            "part_id": line.part_id,
            "article_number": line.part.article_number,
            "part_name": line.part.name,
            "unit": line.part.unit,
            "whole_units": line.part.whole_units,
            "tracking": line.part.tracking,
            "location_id": line.location_id,
            "location_code": line.location.code,
            "lot_id": line.lot_id,
            "lot_number": line.lot.number if line.lot else None,
            "lot_best_before": line.lot.best_before if line.lot else None,
            "round": line.round,
            "found": line.found,
            "recount": line.recount,
            "reason": line.reason,
            "note": line.note,
            "counted": counted,
            "expected": expected,
            "difference": difference,
            "purchase_price": price,
            "difference_value": _value(difference, price) if visible else None,
            "moved_since": (
                moved.get(line.id, Decimal("0")) if live and line.expected_sequence is not None else None
            ),
            "entries": [
                {
                    "id": entry.id, "round": entry.round, "quantity": entry.quantity,
                    "comment": entry.comment, "user_id": entry.user_id,
                    "user_email": emails.get(entry.user_id, ""), "created_at": entry.created_at,
                }
                for entry in line.entries
            ],
        })
    return rows


def _unknown_rows(db: Session, tenant_id: uuid.UUID, unknowns: list[StockCountUnknownDB]) -> list[dict]:
    emails = _emails(db, {unknown.user_id for unknown in unknowns})
    codes = dict(db.execute(
        select(StockLocationDB.id, StockLocationDB.code).where(
            StockLocationDB.tenant_id == tenant_id,
            StockLocationDB.id.in_({unknown.location_id for unknown in unknowns}),
        )
    ).all()) if unknowns else {}
    return [
        {
            "id": unknown.id, "location_id": unknown.location_id,
            "location_code": codes.get(unknown.location_id, ""),
            "description": unknown.description, "code": unknown.code, "quantity": unknown.quantity,
            "user_id": unknown.user_id, "user_email": emails.get(unknown.user_id, ""),
            "created_at": unknown.created_at, "resolution": unknown.resolution,
            "line_id": unknown.line_id, "resolved_by": unknown.resolved_by,
            "resolved_at": unknown.resolved_at, "resolution_comment": unknown.resolution_comment,
        }
        for unknown in unknowns
    ]


def _line_order(line: StockCountLineDB):
    return (line.location.code, line.part.article_number, line.lot.number if line.lot else "")


class StockCountService:

    @staticmethod
    def list_counts(db: Session, tenant_id: uuid.UUID, status_filter: str | None,
                    limit: int) -> list[dict]:
        query = _summary_query(tenant_id)
        if status_filter is not None:
            query = query.where(StockCountDB.status == status_filter)
        rows = db.execute(query.order_by(StockCountDB.created_at.desc()).limit(limit)).all()
        return [_summary(*row) for row in rows]

    @staticmethod
    def get_count(db: Session, tenant_id: uuid.UUID, count_id: uuid.UUID,
                  user_id: uuid.UUID, can_approve: bool) -> dict:
        row = db.execute(_summary_query(tenant_id).where(StockCountDB.id == count_id)).first()
        if row is None:
            raise not_found("Stock count")
        count = row[0]
        visible = shows_expected(count, can_approve)
        lines = sorted(count.lines, key=_line_order)
        line_rows = _line_rows(db, count, lines, visible)
        values = [line["difference_value"] for line in line_rows if line["difference_value"] is not None]
        return {
            **_summary(*row),
            "shows_expected": visible,
            "counted_by_you": _counted_by(db, count.id, user_id),
            "difference_value": sum(values, Decimal("0.00")) if visible else None,
            "lines": line_rows,
            "unknowns": _unknown_rows(db, tenant_id, list(count.unknowns)),
        }

    @staticmethod
    def create_count(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID, data) -> StockCountDB:
        try:
            lock_stock_counts(db, tenant_id)
            if data.location_id is not None:
                active_location(db, tenant_id, data.location_id)
            scope = _scope(db, tenant_id, data.location_id)

            query = select(StockBalanceDB.part_id, StockBalanceDB.location_id).where(
                StockBalanceDB.tenant_id == tenant_id,
            )
            if data.kind == "flagged":
                query = query.where(StockBalanceDB.needs_count)
            else:
                query = query.where((StockBalanceDB.quantity != 0) | StockBalanceDB.needs_count)
            if scope is not None:
                query = query.where(StockBalanceDB.location_id.in_(scope))
            if data.part_ids:
                query = query.where(StockBalanceDB.part_id.in_(data.part_ids))

            busy = set(db.execute(
                select(StockCountLineDB.part_id, StockCountLineDB.location_id)
                .join(StockCountDB, StockCountDB.id == StockCountLineDB.count_id)
                .where(StockCountDB.tenant_id == tenant_id, StockCountDB.status.in_(OPEN_STATUSES))
            ).all())
            balances = [
                (part_id, location_id) for part_id, location_id in db.execute(query)
                if (part_id, location_id) not in busy
            ]
            if data.kind == "rolling":
                chosen = _longest_uncounted(
                    db, tenant_id, {part_id for part_id, _ in balances},
                    data.parts if data.parts is not None else DEFAULT_ROLLING_PARTS,
                )
                balances = [balance for balance in balances if balance[0] in chosen]

            lines = _lines_for(db, tenant_id, balances)
            if not lines:
                raise conflict(NOTHING_TO_COUNT)

            count = StockCountDB(
                tenant_id=tenant_id, name=data.name, kind=data.kind, blind=data.blind,
                location_id=data.location_id, status="counting", notes=data.notes,
                created_by=user_id,
            )
            db.add(count)
            db.flush()
            db.add_all(
                StockCountLineDB(
                    tenant_id=tenant_id, count_id=count.id, part_id=part_id,
                    location_id=location_id, lot_id=lot_id, round=1, found=False, recount=False,
                )
                for part_id, location_id, lot_id in lines
            )
            commit(db)
            return count

        except Exception:
            db.rollback()
            raise

    @staticmethod
    def add_entries(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID,
                    count_id: uuid.UUID, data, can_approve: bool) -> list[dict]:
        """Add what was counted, in one transaction: all entries or none."""
        try:
            count = _get_count(db, tenant_id, count_id, lock="share")
            if count.status != "counting":
                raise conflict(NOT_COUNTING)
            lock_stock_counts(db, tenant_id)

            wanted = {entry.line_id for entry in data.entries if entry.line_id is not None}
            known = {
                line.id: line for line in db.scalars(
                    select(StockCountLineDB).where(
                        StockCountLineDB.count_id == count.id, StockCountLineDB.id.in_(wanted),
                    )
                )
            } if wanted else {}
            if len(known) != len(wanted):
                raise not_found("Count line")

            part_ids = {line.part_id for line in known.values()}
            part_ids |= {entry.part_id for entry in data.entries if entry.part_id is not None}
            # Sorted, so two requests locking the same parts cannot deadlock.
            parts = {part_id: lock_part(db, tenant_id, part_id) for part_id in sorted(part_ids)}

            touched: dict[uuid.UUID, StockCountLineDB] = {}
            for entry in data.entries:
                if entry.line_id is not None:
                    line = known[entry.line_id]
                else:
                    part = parts[entry.part_id]
                    location = _counted_location(db, tenant_id, count, entry.location_id)
                    lot_id = _lot_for(db, tenant_id, user_id, part, entry.lot_number, entry.best_before)
                    line = _line_of(db, count, part.id, location.id, lot_id)
                part = parts[line.part_id]
                _check_tracking(line, part)
                check_quantity(part, abs(entry.quantity))
                _snapshot(db, line)
                db.add(StockCountEntryDB(
                    tenant_id=tenant_id, count_id=count.id, line_id=line.id, round=line.round,
                    quantity=entry.quantity, comment=entry.comment, user_id=user_id,
                ))
                line.recount = False
                touched[line.id] = line
            db.flush()
            _check_line_totals(db, touched.values(), parts)
            commit(db)

            lines = sorted(
                db.scalars(select(StockCountLineDB).where(StockCountLineDB.id.in_(touched))),
                key=_line_order,
            )
            count = _get_count(db, tenant_id, count_id)
            return _line_rows(db, count, lines, shows_expected(count, can_approve))

        except Exception:
            db.rollback()
            raise

    @staticmethod
    def add_unknown(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID,
                    count_id: uuid.UUID, data) -> dict:
        try:
            count = _get_count(db, tenant_id, count_id, lock="share")
            if count.status != "counting":
                raise conflict(NOT_COUNTING)
            location = _counted_location(db, tenant_id, count, data.location_id)
            unknown = StockCountUnknownDB(
                tenant_id=tenant_id, count_id=count.id, location_id=location.id,
                description=data.description, code=data.code, quantity=data.quantity,
                user_id=user_id,
            )
            db.add(unknown)
            commit(db)
            db.refresh(unknown)
            return _unknown_rows(db, tenant_id, [unknown])[0]

        except Exception:
            db.rollback()
            raise

    @staticmethod
    def resolve_unknown(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID,
                        count_id: uuid.UUID, unknown_id: uuid.UUID, data) -> dict:
        """Link goods registered as unknown to a part, which counts their
        quantity on the part's line at the location (as counted by the one
        who found them), or dismiss them."""
        try:
            count = _get_count(db, tenant_id, count_id, lock="share")
            if count.status not in OPEN_STATUSES:
                raise conflict(COUNT_CLOSED)
            lock_stock_counts(db, tenant_id)
            unknown = db.scalar(
                select(StockCountUnknownDB)
                .where(StockCountUnknownDB.id == unknown_id, StockCountUnknownDB.count_id == count.id)
                .with_for_update()
            )
            if unknown is None:
                raise not_found("Unknown item")
            if unknown.resolution is not None:
                raise conflict(UNKNOWN_RESOLVED)

            if data.resolution == "linked":
                part = lock_part(db, tenant_id, data.part_id)
                location = active_location(db, tenant_id, unknown.location_id)
                check_quantity(part, unknown.quantity)
                lot_id = _lot_for(db, tenant_id, user_id, part, data.lot_number, data.best_before)
                line = _line_of(db, count, part.id, location.id, lot_id)
                _check_tracking(line, part)
                _snapshot(db, line)
                db.add(StockCountEntryDB(
                    tenant_id=tenant_id, count_id=count.id, line_id=line.id, round=line.round,
                    quantity=unknown.quantity, comment=unknown.description, user_id=unknown.user_id,
                ))
                line.recount = False
                db.flush()
                _check_line_totals(db, [line], {part.id: part})
                unknown.line_id = line.id

            unknown.resolution = data.resolution
            unknown.resolved_by = user_id
            unknown.resolved_at = now()
            unknown.resolution_comment = data.comment
            commit(db)
            db.refresh(unknown)
            return _unknown_rows(db, tenant_id, [unknown])[0]

        except Exception:
            db.rollback()
            raise

    @staticmethod
    def update_line(db: Session, tenant_id: uuid.UUID, count_id: uuid.UUID,
                    line_id: uuid.UUID, data, can_approve: bool) -> dict:
        """Give a line its reason for a difference, or a note."""
        try:
            count = _get_count(db, tenant_id, count_id, lock="share")
            if count.status not in OPEN_STATUSES:
                raise conflict(COUNT_CLOSED)
            line = db.scalar(
                select(StockCountLineDB)
                .where(StockCountLineDB.id == line_id, StockCountLineDB.count_id == count.id)
                .with_for_update()
            )
            if line is None:
                raise not_found("Count line")
            for field in data.model_fields_set & {"reason", "note"}:
                setattr(line, field, getattr(data, field))
            commit(db)
            count = _get_count(db, tenant_id, count_id)
            return _line_rows(db, count, [line], shows_expected(count, can_approve))[0]

        except Exception:
            db.rollback()
            raise

    @staticmethod
    def submit(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID, count_id: uuid.UUID) -> None:
        """Send the count for review once every line is counted."""
        try:
            count = _get_count(db, tenant_id, count_id, lock="update")
            if count.status != "counting":
                raise conflict(NOT_COUNTING)
            uncounted = _uncounted(db, count.id)
            if uncounted:
                raise conflict(lines_not_counted(uncounted))
            count.status = "review"
            count.submitted_by = user_id
            count.submitted_at = now()
            commit(db)

        except Exception:
            db.rollback()
            raise

    @staticmethod
    def recount(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID,
                count_id: uuid.UUID, data) -> None:
        """Send lines back to be counted again: a new round, whose entries
        alone count. The count is counting again."""
        try:
            count = _get_count(db, tenant_id, count_id, lock="update")
            if count.status != "review":
                raise conflict(NOT_IN_REVIEW)
            wanted = set(data.line_ids)
            lines = list(db.scalars(
                select(StockCountLineDB).where(
                    StockCountLineDB.count_id == count.id, StockCountLineDB.id.in_(wanted),
                )
            ))
            if len(lines) != len(wanted):
                raise not_found("Count line")
            for line in lines:
                line.round += 1
                line.expected_quantity = None
                line.expected_sequence = None
                line.recount = True
            db.flush()
            count.status = "counting"
            record(
                db, AuditAction.STOCK_COUNT_RECOUNT_REQUESTED,
                tenant_id=tenant_id, actor_id=user_id,
                entity_type="stock_count", entity_id=count.id,
                details={"name": count.name, "lines": len(lines)},
            )
            commit(db)

        except Exception:
            db.rollback()
            raise

    @staticmethod
    def approve(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID, count_id: uuid.UUID) -> None:
        """Post every difference to the ledger and lock the count, in one
        transaction."""
        try:
            count = _get_count(db, tenant_id, count_id, lock="update")
            if count.status != "review":
                raise conflict(NOT_IN_REVIEW)
            if _counted_by(db, count.id, user_id):
                raise conflict(SELF_APPROVAL)
            open_unknowns = _open_unknowns(db, count.id)
            if open_unknowns:
                raise conflict(unknowns_open(open_unknowns))
            uncounted = _uncounted(db, count.id)
            if uncounted:
                raise conflict(lines_not_counted(uncounted))

            lines = list(db.scalars(
                select(StockCountLineDB).where(StockCountLineDB.count_id == count.id)
            ))
            parts = {
                part_id: lock_part(db, tenant_id, part_id)
                for part_id in sorted({line.part_id for line in lines})
            }
            stale = _stale_lines(db, count.id) + sum(
                1 for line in lines if (line.lot_id is not None) != lots.is_tracked(parts[line.part_id])
            )
            if stale:
                raise conflict(counted_since(stale))

            sums = _counted(db, [line.id for line in lines])
            adjusted = 0
            value = Decimal("0.00")
            balances = set()
            for line in sorted(lines, key=lambda line: (line.part_id, line.location_id, str(line.lot_id))):
                difference = sums[line.id] - line.expected_quantity
                balances.add((line.part_id, line.location_id))
                if not difference:
                    continue
                ledger.post(
                    db, tenant_id=tenant_id, part_id=line.part_id, location_id=line.location_id,
                    kind="stock_count", quantity=difference, user_id=user_id,
                    stock_count_id=count.id, lot_id=line.lot_id,
                )
                adjusted += 1
                value += _value(difference, parts[line.part_id].purchase_price) or Decimal("0")
            for part_id, location_id in sorted(balances):
                ledger.clear_count_flag(db, tenant_id, part_id, location_id)

            count.status = "approved"
            count.approved_by = user_id
            count.approved_at = now()
            record(
                db, AuditAction.STOCK_COUNT_APPROVED,
                tenant_id=tenant_id, actor_id=user_id,
                entity_type="stock_count", entity_id=count.id,
                details={
                    "name": count.name, "kind": count.kind, "lines": len(lines),
                    "adjusted": adjusted, "value": f"{value:.2f}",
                },
            )
            commit(db)

        except Exception:
            db.rollback()
            raise

    @staticmethod
    def cancel(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID,
               count_id: uuid.UUID, can_approve: bool) -> None:
        try:
            count = _get_count(db, tenant_id, count_id, lock="update")
            if count.status not in OPEN_STATUSES:
                raise conflict(COUNT_CLOSED)
            if count.created_by != user_id and not can_approve:
                raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=CANCEL_NOT_ALLOWED)
            count.status = "cancelled"
            count.cancelled_by = user_id
            count.cancelled_at = now()
            record(
                db, AuditAction.STOCK_COUNT_CANCELLED,
                tenant_id=tenant_id, actor_id=user_id,
                entity_type="stock_count", entity_id=count.id,
                details={"name": count.name, "kind": count.kind},
            )
            commit(db)

        except Exception:
            db.rollback()
            raise


stock_count_service = StockCountService()
