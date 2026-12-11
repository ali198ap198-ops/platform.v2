"""Parts: numbers (primary, aliases, full history), barcodes, prices and
the image.

Lock order for part number and barcode changes (see the lock analysis in
the tests):
  0. the advisory lock on the code being given to a part (claim_code),
     taken first and at most once per transaction;
  1. the part's own row (lock_part), never another part's row;
  2. row locks on the part's own number rows;
  3. a row lock on another part's number only in the pre-checks of
     create_part and add_alias, which then either abort at once (409) or,
     if the row was retired meanwhile, hold no lock on it;
  4. unique keys: parts.article_number before part_numbers.
No transaction waits for a lock while holding one that another number
change can wait for in the opposite order, so no cycle can form. Any
deadlock that still occurs becomes 409 via _number_transaction.
"""

import uuid

from contextlib import contextmanager
from decimal import Decimal

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session, selectinload

from app.audit.service import AuditAction, record
from app.workshop import part_images
from app.workshop.common import (
    CONCURRENCY_SQLSTATES,
    CONCURRENT_CHANGE,
    CONFLICTS_WITH_EXISTING,
    WHOLE_UNITS_ONLY,
    check_quantity,
    claim_code,
    commit,
    conflict,
    constraint_name,
    lock_part,
    lock_stock_counts,
    not_found,
    now,
    quantity_text,
    sqlstate,
)
from app.workshop import ledger, lots
from app.workshop.locations_service import active_location, ensure_default_location
from app.workshop.open_counts import PART_BEING_COUNTED, part_in_open_count
from app.workshop.models import (
    PartBarcodeDB,
    PartDB,
    PartNumberDB,
    PartTrackingChangeDB,
    StockBalanceDB,
    StockLocationDB,
    StockLotBalanceDB,
    SupplierDB,
)
from app.workshop.schemas import (
    BEST_BEFORE_NEEDS_TRACKING,
    SERIAL_NEEDS_WHOLE_UNITS,
)


ARTICLE_NUMBER_EXISTS = "Article number already exists"
CODE_IS_BARCODE = "The number is already a barcode of a part"
CODE_IS_NUMBER = "The code is already an article number or alias of a part"
BARCODE_EXISTS = "The barcode already exists"
HAS_DECIMALS = (
    "The part has a quantity with decimals (stock at a location, minimum "
    "level or a barcode factor). Change it first."
)
TRACKING_UNCHANGED = "The part already has this tracking"
COUNT_FIRST = (
    "Count the part first: its stock at a location is below zero or "
    "flagged for a count"
)
SWAP_NEEDS_EMPTY_LOTS = (
    "Batch and serial numbers can only be swapped while the part has no "
    "stock in lots"
)
NO_STOCK_AT_LOCATION = "The part has no stock at a location in the list"


def lots_do_not_match_stock(code: str, quantity: Decimal) -> str:
    return f"The lots at {code} must add up to its stock of {quantity_text(quantity)}"

# Unique constraints that mean "this number is already active in the tenant".
# The pre-checks give the same message in the common case; these are the
# real guards against concurrent changes.
_NUMBER_CONSTRAINTS = {
    "uq_parts_tenant_article_number": ARTICLE_NUMBER_EXISTS,
    "uq_part_numbers_active_number": ARTICLE_NUMBER_EXISTS,
    "uq_part_numbers_active_primary":
        "The part's primary number was changed concurrently",
    "uq_part_barcodes_tenant_code": BARCODE_EXISTS,
}


@contextmanager
def _number_transaction(db: Session):
    """Run a part number change as one transaction.

    Any failure rolls back (releasing row locks). Unique index violations
    become 409 with a specific message; a deadlock or other concurrency
    abort becomes 409 asking the client to retry, instead of a 500.
    """
    try:
        yield

    except HTTPException:
        db.rollback()
        raise

    except IntegrityError as error:
        db.rollback()
        raise conflict(
            _NUMBER_CONSTRAINTS.get(constraint_name(error), CONFLICTS_WITH_EXISTING)
        ) from error

    except OperationalError as error:
        db.rollback()
        if sqlstate(error) in CONCURRENCY_SQLSTATES:
            raise conflict(CONCURRENT_CHANGE) from error
        raise

    except Exception:
        db.rollback()
        raise


def _normalize(db: Session, number: str) -> str:
    # Same expression as the part_numbers.normalized_number column, so
    # application checks and the unique index always agree.
    return db.scalar(select(func.upper(func.btrim(number))))


def _active_number(
    db: Session,
    tenant_id: uuid.UUID,
    normalized: str,
    lock: bool = False,
) -> PartNumberDB | None:
    query = select(PartNumberDB).where(
        PartNumberDB.tenant_id == tenant_id,
        PartNumberDB.normalized_number == normalized,
        PartNumberDB.retired_at.is_(None),
    )
    if lock:
        query = query.with_for_update()
    return db.scalar(query)


def _barcode(db: Session, tenant_id: uuid.UUID, normalized: str) -> PartBarcodeDB | None:
    return db.scalar(
        select(PartBarcodeDB).where(
            PartBarcodeDB.tenant_id == tenant_id,
            PartBarcodeDB.normalized_code == normalized,
        )
    )


def _claim_number(db: Session, tenant_id: uuid.UUID, number: str) -> str:
    """Take the code lock for a new article number or alias and refuse a
    number that is already a barcode. Returns the normalized number."""
    normalized = _normalize(db, number)
    claim_code(db, tenant_id, normalized)
    if _barcode(db, tenant_id, normalized) is not None:
        raise conflict(CODE_IS_BARCODE)
    return normalized


def _retire(number: PartNumberDB, user_id: uuid.UUID | None) -> None:
    # The only permitted change to an existing history row.
    number.retired_at = now()
    number.retired_by = user_id


def _money(value) -> str | None:
    return None if value is None else f"{Decimal(value):.2f}"


def _is_whole(value: Decimal | None) -> bool:
    return value is None or value == value.to_integral_value()


def _record_price(db: Session, part: PartDB, user_id: uuid.UUID, kind: str,
                  old: Decimal | None, new: Decimal | None) -> None:
    record(db, AuditAction.PART_PRICE_CHANGED, tenant_id=part.tenant_id,
           actor_id=user_id, entity_type="part", entity_id=part.id,
           details={"article_number": part.article_number, "price": kind,
                    "from": _money(old), "to": _money(new)})


def _with_details(db: Session, tenant_id: uuid.UUID, part_id: uuid.UUID) -> PartDB:
    """The part with its numbers and barcodes loaded, for a PartResponse."""
    return db.scalars(
        select(PartDB)
        .where(PartDB.id == part_id, PartDB.tenant_id == tenant_id)
        .options(selectinload(PartDB.numbers), selectinload(PartDB.barcodes))
        .execution_options(populate_existing=True)
    ).one()


def _lot_balances(db: Session, tenant_id: uuid.UUID, part_id: uuid.UUID) -> list[StockLotBalanceDB]:
    """The part's lot balances that are not zero."""
    return db.scalars(
        select(StockLotBalanceDB).where(
            StockLotBalanceDB.tenant_id == tenant_id,
            StockLotBalanceDB.part_id == part_id,
            StockLotBalanceDB.quantity != 0,
        )
    ).all()


def _into_lots(db: Session, tenant_id: uuid.UUID, part: PartDB, change: PartTrackingChangeDB,
               lines, user_id: uuid.UUID) -> list[dict]:
    """Put the stock at every location into the lots named for it."""
    balances = db.scalars(
        select(StockBalanceDB).where(
            StockBalanceDB.tenant_id == tenant_id,
            StockBalanceDB.part_id == part.id,
        )
    ).all()
    if any(balance.quantity < 0 or balance.needs_count for balance in balances):
        raise conflict(COUNT_FIRST)
    stock = {balance.location_id: balance.quantity for balance in balances if balance.quantity > 0}

    by_location: dict[uuid.UUID, list] = {}
    for line in lines:
        if line.location_id not in stock:
            raise lots.unprocessable(NO_STOCK_AT_LOCATION)
        by_location.setdefault(line.location_id, []).append(line)
    codes = dict(db.execute(
        select(StockLocationDB.id, StockLocationDB.code).where(
            StockLocationDB.tenant_id == tenant_id,
            StockLocationDB.id.in_(list(stock)),
        )
    ).all()) if stock else {}

    moved = []
    serials: set[uuid.UUID] = set()
    for location_id, quantity in stock.items():
        location_lines = by_location.get(location_id, [])
        if sum((line.quantity for line in location_lines), Decimal("0")) != quantity:
            raise lots.unprocessable(lots_do_not_match_stock(codes[location_id], quantity))
        resolved = lots.resolve_lines(
            db, tenant_id, part, location_lines, user_id, require_best_before=True,
        )
        ledger.post(
            db, tenant_id=tenant_id, part_id=part.id, location_id=location_id,
            kind="tracking_change", quantity=-quantity, user_id=user_id,
            tracking_change_id=change.id,
        )
        for lot, lot_quantity in resolved:
            if part.tracking == "serial":
                if lot.id in serials:
                    raise lots.unprocessable(lots.lot_listed_twice(lot.number))
                serials.add(lot.id)
            ledger.post(
                db, tenant_id=tenant_id, part_id=part.id, location_id=location_id,
                kind="tracking_change", quantity=lot_quantity, user_id=user_id,
                tracking_change_id=change.id, lot_id=lot.id,
            )
            moved.append({"location": codes[location_id], "lot": lot.number,
                          "quantity": quantity_text(lot_quantity)})
    return moved


def _out_of_lots(db: Session, tenant_id: uuid.UUID, part: PartDB, change: PartTrackingChangeDB,
                 user_id: uuid.UUID) -> list[dict]:
    """Merge the lots at every location into stock without lots."""
    by_location: dict[uuid.UUID, list[StockLotBalanceDB]] = {}
    for balance in _lot_balances(db, tenant_id, part.id):
        by_location.setdefault(balance.location_id, []).append(balance)

    moved = []
    for location_id, balances in by_location.items():
        total = sum((balance.quantity for balance in balances), Decimal("0"))
        # In first, then out (lots below zero first), so the location's
        # balance never dips on the way.
        if total:
            ledger.post(
                db, tenant_id=tenant_id, part_id=part.id, location_id=location_id,
                kind="tracking_change", quantity=total, user_id=user_id,
                tracking_change_id=change.id,
            )
        for balance in sorted(balances, key=lambda b: b.quantity):
            ledger.post(
                db, tenant_id=tenant_id, part_id=part.id, location_id=location_id,
                kind="tracking_change", quantity=-balance.quantity, user_id=user_id,
                tracking_change_id=change.id, lot_id=balance.lot_id,
            )
            moved.append({"location": balance.location_code, "lot": balance.lot.number,
                          "quantity": quantity_text(balance.quantity)})
    return moved



MAX_BELOW_MIN = "The maximum level cannot be below the minimum level"


def _clean_text(value: str | None) -> str | None:
    if value is None:
        return None
    return value.strip() or None


def _check_purchasing(db: Session, tenant_id: uuid.UUID, part: PartDB) -> None:
    """422 for a maximum below the minimum; 404 for a supplier of another
    company or none."""
    if part.max_level is not None and part.min_level is not None and part.max_level < part.min_level:
        raise HTTPException(status_code=422, detail=MAX_BELOW_MIN)
    if part.whole_units and not _is_whole(part.max_level):
        raise HTTPException(status_code=422, detail=WHOLE_UNITS_ONLY)
    if part.supplier_id is not None and db.scalar(
        select(SupplierDB.id).where(SupplierDB.id == part.supplier_id, SupplierDB.tenant_id == tenant_id)
    ) is None:
        raise not_found("Supplier")


class PartsService:

    @staticmethod
    def create_part(
        db: Session,
        tenant_id: uuid.UUID,
        data,
        created_by: uuid.UUID | None = None,
    ) -> PartDB:

        with _number_transaction(db):
            # Where the initial stock goes: checked before the code lock,
            # which is the last lock taken before the part's own rows.
            if data.default_location_id is not None:
                location = active_location(db, tenant_id, data.default_location_id)
            else:
                location = ensure_default_location(db, tenant_id)

            normalized = _claim_number(db, tenant_id, data.article_number)

            # Active numbers include other parts' aliases, not only their
            # primary numbers. Retired numbers may be reused. Locked so a
            # concurrent retirement is waited for and re-checked; this takes
            # no lock on any part row, so it cannot form a lock cycle.
            existing = _active_number(db, tenant_id, normalized, lock=True)

            if existing:
                raise conflict(ARTICLE_NUMBER_EXISTS)

            part = PartDB(
                id=uuid.uuid4(),
                tenant_id=tenant_id,
                article_number=data.article_number,
                name=data.name,
                description=data.description,
                unit=data.unit,
                whole_units=data.whole_units,
                unit_price=data.unit_price,
                purchase_price=data.purchase_price,
                min_level=data.min_level,
                max_level=data.max_level,
                supplier_id=data.supplier_id,
                supplier_article_number=_clean_text(data.supplier_article_number),
                lead_time_days=data.lead_time_days,
                default_location_id=data.default_location_id,
                tracking=data.tracking,
                tracks_best_before=data.tracks_best_before,
            )
            _check_purchasing(db, tenant_id, part)
            if part.whole_units and not (
                _is_whole(data.initial_stock) and _is_whole(data.min_level)
            ):
                raise HTTPException(status_code=422, detail=WHOLE_UNITS_ONLY)

            db.add(part)
            # The part row must exist before the composite foreign key of
            # its primary number row can reference it.
            db.flush()

            db.add(PartNumberDB(
                tenant_id=tenant_id,
                part_id=part.id,
                number=data.article_number,
                kind="primary",
                created_by=created_by,
                created_at=part.created_at,
            ))

            if data.initial_stock:
                # The starting stock is the first row of the part's ledger.
                ledger.post(
                    db, tenant_id=tenant_id, part_id=part.id, location_id=location.id,
                    kind="opening_balance", quantity=data.initial_stock,
                    user_id=created_by,
                )

            db.commit()

            return _with_details(db, tenant_id, part.id)

    @staticmethod
    def get_parts(db: Session, tenant_id: uuid.UUID):
        return db.scalars(
            select(PartDB)
            .where(PartDB.tenant_id == tenant_id)
            .options(selectinload(PartDB.numbers), selectinload(PartDB.barcodes))
            .order_by(PartDB.article_number)
        ).all()

    @staticmethod
    def update_part(db: Session, tenant_id: uuid.UUID, part_id: uuid.UUID, data,
                    user_id: uuid.UUID) -> PartDB:
        """Name, description, unit, prices, minimum level and default
        location.

        Numbers, barcodes, the image and stock have their own operations.
        A change of the sales or purchase price is recorded in the audit
        log.
        """
        try:
            part = lock_part(db, tenant_id, part_id)
            fields = data.model_fields_set
            if "name" in fields and data.name is not None:
                part.name = data.name
            if "description" in fields:
                part.description = data.description
            if "unit" in fields and data.unit is not None:
                part.unit = data.unit
            if "min_level" in fields:
                part.min_level = data.min_level
            if "whole_units" in fields and data.whole_units is not None:
                if part.tracking == "serial" and not data.whole_units:
                    raise lots.unprocessable(SERIAL_NEEDS_WHOLE_UNITS)
                part.whole_units = data.whole_units
            if "tracks_best_before" in fields and data.tracks_best_before is not None:
                if part.tracking == "none" and data.tracks_best_before:
                    raise lots.unprocessable(BEST_BEFORE_NEEDS_TRACKING)
                part.tracks_best_before = data.tracks_best_before
            if part.whole_units and (
                any(not _is_whole(balance.quantity) for balance in part.balances)
                or not _is_whole(part.min_level)
                or any(not _is_whole(code.factor) for code in part.barcodes)
            ):
                raise HTTPException(status_code=409, detail=HAS_DECIMALS)
            if (
                "unit_price" in fields
                and data.unit_price is not None
                and data.unit_price != part.unit_price
            ):
                _record_price(db, part, user_id, "sales", part.unit_price, data.unit_price)
                part.unit_price = data.unit_price
            if "purchase_price" in fields and data.purchase_price != part.purchase_price:
                _record_price(db, part, user_id, "purchase",
                              part.purchase_price, data.purchase_price)
                part.purchase_price = data.purchase_price
            if "default_location_id" in fields and data.default_location_id != part.default_location_id:
                if data.default_location_id is not None:
                    active_location(db, tenant_id, data.default_location_id)
                part.default_location_id = data.default_location_id
            if "max_level" in fields:
                part.max_level = data.max_level
            if "supplier_id" in fields:
                part.supplier_id = data.supplier_id
            if "supplier_article_number" in fields:
                part.supplier_article_number = _clean_text(data.supplier_article_number)
            if "lead_time_days" in fields:
                part.lead_time_days = data.lead_time_days
            _check_purchasing(db, tenant_id, part)
            commit(db)
            return _with_details(db, tenant_id, part.id)
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def change_tracking(db: Session, tenant_id: uuid.UUID, part_id: uuid.UUID, data,
                        user_id: uuid.UUID) -> PartDB:
        """Give the part batch or serial numbers, or take them away.

        The stock stays where it is: tracking_change rows in the ledger
        move it into the lots named (from no tracking) or out of its lots
        (back to no tracking), so every location's balance is unchanged.
        Recorded in the audit log.
        """
        try:
            # A count's lines are per lot or not: none may be open on the part.
            lock_stock_counts(db, tenant_id)
            part = lock_part(db, tenant_id, part_id)
            if part_in_open_count(db, tenant_id, part.id):
                raise conflict(PART_BEING_COUNTED)
            old, new = part.tracking, data.tracking
            if new == old:
                raise conflict(TRACKING_UNCHANGED)
            if new == "serial" and not part.whole_units:
                raise lots.unprocessable(SERIAL_NEEDS_WHOLE_UNITS)

            change = PartTrackingChangeDB(
                tenant_id=tenant_id, part_id=part.id,
                from_tracking=old, to_tracking=new, user_id=user_id,
            )
            db.add(change)
            # The ledger trigger reads the part's new tracking.
            part.tracking = new
            part.tracks_best_before = data.tracks_best_before
            db.flush()

            if old == "none":
                moved = _into_lots(db, tenant_id, part, change, data.lots, user_id)
            elif new == "none":
                moved = _out_of_lots(db, tenant_id, part, change, user_id)
            else:
                if _lot_balances(db, tenant_id, part.id):
                    raise conflict(SWAP_NEEDS_EMPTY_LOTS)
                moved = []

            record(db, AuditAction.PART_TRACKING_CHANGED, tenant_id=tenant_id,
                   actor_id=user_id, entity_type="part", entity_id=part.id,
                   details={"article_number": part.article_number, "from": old, "to": new,
                            "tracks_best_before": part.tracks_best_before, "lots": moved})
            commit(db)
            return _with_details(db, tenant_id, part.id)
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def add_barcode(db: Session, tenant_id: uuid.UUID, part_id: uuid.UUID,
                    user_id: uuid.UUID, data) -> PartBarcodeDB:
        """Give the part a barcode, unless the code already means
        something: another barcode, or any active article number or alias
        (also the part's own: scanning those already finds it)."""
        with _number_transaction(db):
            normalized = _normalize(db, data.code)
            claim_code(db, tenant_id, normalized)
            part = lock_part(db, tenant_id, part_id)
            check_quantity(part, data.factor)
            if _active_number(db, tenant_id, normalized) is not None:
                raise conflict(CODE_IS_NUMBER)
            if _barcode(db, tenant_id, normalized) is not None:
                raise conflict(BARCODE_EXISTS)
            barcode = PartBarcodeDB(
                tenant_id=tenant_id,
                part_id=part.id,
                code=data.code,
                symbology=data.symbology,
                package=data.package,
                factor=data.factor,
                created_by=user_id,
                created_at=now(),
            )
            db.add(barcode)
            db.commit()
            db.refresh(barcode)
            return barcode

    @staticmethod
    def remove_barcode(db: Session, tenant_id: uuid.UUID, part_id: uuid.UUID,
                       barcode_id: uuid.UUID) -> None:
        try:
            part = lock_part(db, tenant_id, part_id)
            barcode = db.scalar(
                select(PartBarcodeDB).where(
                    PartBarcodeDB.id == barcode_id,
                    PartBarcodeDB.part_id == part.id,
                    PartBarcodeDB.tenant_id == tenant_id,
                )
            )
            if barcode is None:
                raise not_found("Barcode")
            db.delete(barcode)
            commit(db)
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def set_image(db: Session, tenant_id: uuid.UUID, part_id: uuid.UUID,
                  content: bytes) -> PartDB:
        """Replace the part's image with `content` (any accepted format).

        The new file is written before the row points to it and the old
        file is removed after the commit, so the row never names a missing
        file. If the commit fails, the new file is removed again.
        """
        image = part_images.process_image(content)
        try:
            part = lock_part(db, tenant_id, part_id)
        except Exception:
            db.rollback()
            raise
        old_file = part.image_file
        new_file = part_images.write_image(tenant_id, image)
        try:
            part.image_file = new_file
            commit(db)
        except Exception:
            part_images.delete_image(tenant_id, new_file)
            raise
        part_images.delete_image(tenant_id, old_file)
        return _with_details(db, tenant_id, part_id)

    @staticmethod
    def remove_image(db: Session, tenant_id: uuid.UUID, part_id: uuid.UUID) -> PartDB:
        try:
            part = lock_part(db, tenant_id, part_id)
            old_file = part.image_file
            part.image_file = None
            commit(db)
        except Exception:
            db.rollback()
            raise
        part_images.delete_image(tenant_id, old_file)
        return _with_details(db, tenant_id, part_id)

    @staticmethod
    def image_file(db: Session, tenant_id: uuid.UUID, part_id: uuid.UUID):
        """Path of the part's image file, or 404."""
        part = db.scalar(
            select(PartDB).where(PartDB.id == part_id, PartDB.tenant_id == tenant_id)
        )
        if part is None:
            raise not_found("Part")
        if part.image_file is None:
            raise not_found("Image")
        path = part_images.image_path(tenant_id, part.image_file)
        if not path.is_file():
            raise not_found("Image")
        return path

    @staticmethod
    def get_part_numbers(
        db: Session,
        tenant_id: uuid.UUID,
        part_id: uuid.UUID,
    ):
        """Full history of a part's numbers, in insertion order."""
        part = db.scalar(
            select(PartDB).where(
                PartDB.id == part_id,
                PartDB.tenant_id == tenant_id,
            )
        )

        if not part:
            raise not_found("Part")

        return db.scalars(
            select(PartNumberDB)
            .where(
                PartNumberDB.part_id == part.id,
                PartNumberDB.tenant_id == tenant_id,
            )
            .order_by(PartNumberDB.sequence)
        ).all()

    @staticmethod
    def add_alias(
        db: Session,
        tenant_id: uuid.UUID,
        part_id: uuid.UUID,
        user_id: uuid.UUID,
        data,
    ) -> PartNumberDB:

        with _number_transaction(db):
            _claim_number(db, tenant_id, data.number)
            part = lock_part(db, tenant_id, part_id)

            # Any active number in the tenant blocks the alias, including
            # this part's own numbers and other parts' aliases: an active
            # alias is never moved implicitly, it must be retired first.
            # Locking another part's row here cannot form a cycle, because
            # no operation that holds a number-row lock waits for a lock on
            # another part's number (see change_primary_number).
            if _active_number(
                db, tenant_id, _normalize(db, data.number), lock=True,
            ):
                raise conflict(ARTICLE_NUMBER_EXISTS)

            alias = PartNumberDB(
                tenant_id=tenant_id,
                part_id=part.id,
                number=data.number,
                kind="alias",
                note=data.note,
                created_by=user_id,
                created_at=now(),
            )

            db.add(alias)
            db.commit()
            db.refresh(alias)

            return alias

    @staticmethod
    def retire_alias(
        db: Session,
        tenant_id: uuid.UUID,
        part_id: uuid.UUID,
        number_id: uuid.UUID,
        user_id: uuid.UUID,
    ) -> PartNumberDB:

        with _number_transaction(db):
            part = lock_part(db, tenant_id, part_id)

            number = db.scalar(
                select(PartNumberDB)
                .where(
                    PartNumberDB.id == number_id,
                    PartNumberDB.part_id == part.id,
                    PartNumberDB.tenant_id == tenant_id,
                )
                .with_for_update()
            )

            if not number:
                raise not_found("Part number")

            if number.kind == "primary":
                raise conflict(
                    "The primary number cannot be retired. "
                    "Change the primary number instead."
                )

            if number.retired_at is not None:
                raise conflict("Part number is already retired")

            _retire(number, user_id)

            db.commit()
            db.refresh(number)

            return number

    @staticmethod
    def change_primary_number(
        db: Session,
        tenant_id: uuid.UUID,
        part_id: uuid.UUID,
        user_id: uuid.UUID,
        data,
    ) -> PartDB:

        with _number_transaction(db):
            _claim_number(db, tenant_id, data.number)
            part = lock_part(db, tenant_id, part_id)

            current = db.scalar(
                select(PartNumberDB)
                .where(
                    PartNumberDB.part_id == part.id,
                    PartNumberDB.tenant_id == tenant_id,
                    PartNumberDB.kind == "primary",
                    PartNumberDB.retired_at.is_(None),
                )
                .with_for_update()
            )

            if current is None:
                # Every part gets a primary row on creation and from the
                # migration backfill; a missing row is a data error.
                raise conflict("Part has no active primary number")

            if data.number == current.number:
                raise conflict("The new primary number is the same as the current one")

            normalized = _normalize(db, data.number)
            case_only = normalized == current.normalized_number

            if not case_only:
                # Ownership is checked WITHOUT a lock. This transaction
                # already holds locks on this part and its primary row;
                # waiting for a lock on another part's number here is what
                # allowed two parts swapping numbers to deadlock.
                existing = _active_number(db, tenant_id, normalized)

                if existing and existing.part_id != part.id:
                    # Never take over another part's active number. If it
                    # is being retired concurrently, the caller retries.
                    raise conflict(ARTICLE_NUMBER_EXISTS)

                if existing:
                    # This part's own active alias is promoted. Its rows
                    # only change under this part's lock, which we hold, so
                    # locking it cannot wait on anyone else.
                    own = db.scalar(
                        select(PartNumberDB)
                        .where(
                            PartNumberDB.id == existing.id,
                            PartNumberDB.retired_at.is_(None),
                        )
                        .with_for_update()
                    )
                    if own is not None:
                        _retire(own, user_id)

                # A number inserted concurrently by another part after the
                # check above is caught by uq_part_numbers_active_number.

            _retire(current, user_id)
            # Retirements must reach the database before the inserts below,
            # because the partial unique indexes are checked per statement.
            db.flush()

            # Unique keys are taken in the same order as create_part: first
            # parts.article_number, then part_numbers. Otherwise a concurrent
            # create_part of the same number could hold one key while waiting
            # for the other (deadlock). Flushed explicitly so the order does
            # not depend on the ORM's statement ordering.
            part.article_number = data.number
            db.flush()

            created_at = now()

            # A case-only correction is the same number, so it never
            # becomes an alias of itself.
            if data.keep_old_as_alias and not case_only:
                db.add(PartNumberDB(
                    tenant_id=tenant_id,
                    part_id=part.id,
                    number=current.number,
                    kind="alias",
                    note=data.note,
                    created_by=user_id,
                    created_at=created_at,
                ))
                # Flushed on its own so its sequence precedes the new
                # primary's.
                db.flush()

            db.add(PartNumberDB(
                tenant_id=tenant_id,
                part_id=part.id,
                number=data.number,
                kind="primary",
                note=data.note,
                created_by=user_id,
                created_at=created_at,
            ))

            db.commit()

            return _with_details(db, tenant_id, part.id)


parts_service = PartsService()
