"""Stock locations: the warehouse tree and the technicians' vans.

Also decides where a movement happens when the request does not say:
a technician's withdrawals and returns use their van, receipts and counts
use the part's default location, and everything else falls back to the
tenant's default location.
"""

import uuid

from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from fastapi import HTTPException, status

from app.security.models import UserDB
from app.security.permissions import Permission, has_permission
from app.workshop.common import commit, conflict, constraint_name, lock_stock_counts, not_found, now
from app.workshop.models import PartDB, StockBalanceDB, StockLocationDB
from app.workshop.open_counts import LOCATION_BEING_COUNTED, location_in_open_count


DEFAULT_CODE = "HUVUDLAGER"
DEFAULT_NAME = "Huvudlager"

# Kinds a location of each kind may be placed in. Mirrored by the trigger
# stock_locations_check_parent.
PARENT_KINDS: dict[str, tuple[str, ...]] = {
    "warehouse": (),
    "vehicle": (),
    "zone": ("warehouse",),
    "shelf": ("warehouse", "zone"),
    "bin": ("shelf",),
}

PARENT_RULES = {
    "warehouse": "A warehouse is not placed in another location",
    "vehicle": "A vehicle is not placed in another location",
    "zone": "A zone must be in a warehouse",
    "shelf": "A shelf must be in a warehouse or a zone",
    "bin": "A bin must be on a shelf",
}

CODE_EXISTS = "Location code already exists"
TECHNICIAN_HAS_VAN = "The technician already has a vehicle"
NOT_A_TECHNICIAN = "The vehicle's technician must be an active user in your company who works on jobs"
TECHNICIAN_ONLY_FOR_VEHICLES = "Only a vehicle has a technician"
PARENT_ARCHIVED = "The parent location is archived"
DEFAULT_CANNOT_BE_ARCHIVED = "The default location cannot be archived. Make another location the default first."
HOLDS_STOCK = "The location still holds stock. Move or count it first."
FLAGGED_FOR_COUNT = "The location has stock flagged for a count. Count it first."
HAS_CHILDREN = "The location has active locations in it. Archive them first."
VEHICLE_CANNOT_BE_DEFAULT = "A vehicle cannot be the default location"

_UNIQUE_MESSAGES = {
    "uq_stock_locations_tenant_code_active": CODE_EXISTS,
    "uq_stock_locations_tenant_vehicle_technician": TECHNICIAN_HAS_VAN,
}


def _unprocessable(detail: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=detail)


def _commit(db: Session) -> None:
    try:
        db.commit()
    except IntegrityError as error:
        db.rollback()
        detail = _UNIQUE_MESSAGES.get(constraint_name(error) or "")
        raise conflict(detail or "The change conflicts with existing data") from error


def get_location(db: Session, tenant_id: uuid.UUID, location_id: uuid.UUID,
                 lock: bool = False) -> StockLocationDB:
    query = select(StockLocationDB).where(
        StockLocationDB.id == location_id,
        StockLocationDB.tenant_id == tenant_id,
    )
    if lock:
        query = query.with_for_update()
    location = db.scalar(query)
    if location is None:
        raise not_found("Location")
    return location


def active_location(db: Session, tenant_id: uuid.UUID, location_id: uuid.UUID) -> StockLocationDB:
    """The location, or 404; 409 if it is archived."""
    location = get_location(db, tenant_id, location_id)
    if location.archived_at is not None:
        raise conflict("The location is archived")
    return location


def ensure_default_location(db: Session, tenant_id: uuid.UUID) -> StockLocationDB:
    """The tenant's default location, created as "Huvudlager" if missing.

    Every tenant gets one when it is created; this also covers tenants
    made some other way. An advisory lock on the tenant serializes the
    creation, so two requests cannot both create it.
    """
    location = db.scalar(
        select(StockLocationDB).where(
            StockLocationDB.tenant_id == tenant_id,
            StockLocationDB.is_default.is_(True),
        )
    )
    if location is not None:
        return location

    key = f"default-location:{tenant_id}"
    db.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(key, 0))))
    location = db.scalar(
        select(StockLocationDB).where(
            StockLocationDB.tenant_id == tenant_id,
            StockLocationDB.is_default.is_(True),
        )
    )
    if location is not None:
        return location

    code = DEFAULT_CODE
    taken = set(db.scalars(
        select(StockLocationDB.code).where(
            StockLocationDB.tenant_id == tenant_id,
            StockLocationDB.archived_at.is_(None),
            StockLocationDB.code.like(f"{DEFAULT_CODE}%"),
        )
    ))
    suffix = 2
    while code in taken:
        code = f"{DEFAULT_CODE}-{suffix}"
        suffix += 1

    location = StockLocationDB(
        tenant_id=tenant_id, kind="warehouse", code=code, name=DEFAULT_NAME,
        is_default=True,
    )
    db.add(location)
    db.flush()
    return location


def vehicle_of(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID) -> StockLocationDB | None:
    """The user's active van, if they have one."""
    return db.scalar(
        select(StockLocationDB).where(
            StockLocationDB.tenant_id == tenant_id,
            StockLocationDB.technician_id == user_id,
            StockLocationDB.archived_at.is_(None),
        )
    )


def _part_default(db: Session, tenant_id: uuid.UUID, part: PartDB) -> StockLocationDB:
    if part.default_location_id is not None:
        location = get_location(db, tenant_id, part.default_location_id)
        if location.archived_at is None:
            return location
    return ensure_default_location(db, tenant_id)


def location_for_taking(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID,
                        part: PartDB, location_id: uuid.UUID | None) -> StockLocationDB:
    """Where a withdrawal or return happens: the given location, else the
    user's van, else the part's default location, else the tenant's."""
    if location_id is not None:
        return active_location(db, tenant_id, location_id)
    van = vehicle_of(db, tenant_id, user_id)
    if van is not None:
        return van
    return _part_default(db, tenant_id, part)


def location_for_part(db: Session, tenant_id: uuid.UUID, part: PartDB,
                      location_id: uuid.UUID | None) -> StockLocationDB:
    """Where a receipt or count happens: the given location, else the
    part's default location, else the tenant's."""
    if location_id is not None:
        return active_location(db, tenant_id, location_id)
    return _part_default(db, tenant_id, part)


def _check_technician(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID) -> None:
    user = db.scalar(select(UserDB).where(UserDB.id == user_id, UserDB.tenant_id == tenant_id))
    if user is None or not user.is_active or not has_permission(user.role, Permission.WORK_ON_JOBS):
        raise _unprocessable(NOT_A_TECHNICIAN)


def _check_parent(db: Session, tenant_id: uuid.UUID, kind: str,
                  parent_id: uuid.UUID | None) -> None:
    allowed = PARENT_KINDS[kind]
    if parent_id is None:
        if allowed:
            raise _unprocessable(PARENT_RULES[kind])
        return
    if not allowed:
        raise _unprocessable(PARENT_RULES[kind])
    parent = get_location(db, tenant_id, parent_id)
    if parent.kind not in allowed:
        raise _unprocessable(PARENT_RULES[kind])
    if parent.archived_at is not None:
        raise conflict(PARENT_ARCHIVED)


def path_names(locations: list[StockLocationDB]) -> dict[uuid.UUID, str]:
    """Location id -> "Huvudlager › Zon A › 14B", from the given locations."""
    by_id = {location.id: location for location in locations}
    paths: dict[uuid.UUID, str] = {}
    for location in locations:
        names = []
        current: StockLocationDB | None = location
        while current is not None:
            names.append(current.name)
            current = by_id.get(current.parent_id) if current.parent_id else None
        paths[location.id] = " › ".join(reversed(names))
    return paths


class LocationsService:

    @staticmethod
    def list_locations(db: Session, tenant_id: uuid.UUID) -> list[StockLocationDB]:
        """All locations, archived ones included (documents point at them).
        Ensures the default location exists."""
        ensure_default_location(db, tenant_id)
        db.commit()
        return list(db.scalars(
            select(StockLocationDB)
            .where(StockLocationDB.tenant_id == tenant_id)
            .order_by(StockLocationDB.kind, StockLocationDB.code)
        ))

    @staticmethod
    def create_location(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID, data) -> StockLocationDB:
        try:
            _check_parent(db, tenant_id, data.kind, data.parent_id)
            if data.kind == "vehicle":
                if data.technician_id is None:
                    raise _unprocessable(NOT_A_TECHNICIAN)
                _check_technician(db, tenant_id, data.technician_id)
            elif data.technician_id is not None:
                raise _unprocessable(TECHNICIAN_ONLY_FOR_VEHICLES)

            location = StockLocationDB(
                tenant_id=tenant_id, kind=data.kind, code=data.code, name=data.name,
                parent_id=data.parent_id, technician_id=data.technician_id,
                created_by=user_id,
            )
            db.add(location)
            _commit(db)
            db.refresh(location)
            return location
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def update_location(db: Session, tenant_id: uuid.UUID, location_id: uuid.UUID, data) -> StockLocationDB:
        try:
            location = get_location(db, tenant_id, location_id, lock=True)
            if location.archived_at is not None:
                raise conflict("The location is archived")
            fields = data.model_fields_set

            if "parent_id" in fields:
                _check_parent(db, tenant_id, location.kind, data.parent_id)
                location.parent_id = data.parent_id
            if "technician_id" in fields:
                if location.kind != "vehicle":
                    raise _unprocessable(TECHNICIAN_ONLY_FOR_VEHICLES)
                if data.technician_id is None:
                    raise _unprocessable(NOT_A_TECHNICIAN)
                _check_technician(db, tenant_id, data.technician_id)
                location.technician_id = data.technician_id
            if "code" in fields and data.code is not None:
                location.code = data.code
            if "name" in fields and data.name is not None:
                location.name = data.name

            _commit(db)
            db.refresh(location)
            return location
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def make_default(db: Session, tenant_id: uuid.UUID, location_id: uuid.UUID) -> StockLocationDB:
        try:
            location = get_location(db, tenant_id, location_id, lock=True)
            if location.archived_at is not None:
                raise conflict("The location is archived")
            if location.kind == "vehicle":
                raise _unprocessable(VEHICLE_CANNOT_BE_DEFAULT)
            # The old default first: one default per tenant (unique index).
            db.execute(
                update(StockLocationDB)
                .where(
                    StockLocationDB.tenant_id == tenant_id,
                    StockLocationDB.is_default.is_(True),
                    StockLocationDB.id != location.id,
                )
                .values(is_default=False)
            )
            location.is_default = True
            _commit(db)
            db.refresh(location)
            return location
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def archive_location(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID,
                         location_id: uuid.UUID) -> StockLocationDB:
        try:
            # No count adds a line or an unknown item at the location while
            # it is checked.
            lock_stock_counts(db, tenant_id)
            # The ledger trigger reads the location FOR SHARE, so a movement
            # in progress finishes before this check, and none starts after.
            location = get_location(db, tenant_id, location_id, lock=True)
            if location.archived_at is not None:
                raise conflict("The location is archived")
            if location.is_default:
                raise conflict(DEFAULT_CANNOT_BE_ARCHIVED)
            children = db.scalar(
                select(func.count()).select_from(StockLocationDB).where(
                    StockLocationDB.tenant_id == tenant_id,
                    StockLocationDB.parent_id == location.id,
                    StockLocationDB.archived_at.is_(None),
                )
            )
            if children:
                raise conflict(HAS_CHILDREN)
            balances = db.execute(
                select(StockBalanceDB.quantity, StockBalanceDB.needs_count).where(
                    StockBalanceDB.tenant_id == tenant_id,
                    StockBalanceDB.location_id == location.id,
                )
            ).all()
            if any(quantity != 0 for quantity, _ in balances):
                raise conflict(HOLDS_STOCK)
            if any(flagged for _, flagged in balances):
                raise conflict(FLAGGED_FOR_COUNT)
            if location_in_open_count(db, tenant_id, location.id):
                raise conflict(LOCATION_BEING_COUNTED)

            location.archived_at = now()
            location.archived_by = user_id
            commit(db)
            db.refresh(location)
            return location
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def get_balances(db: Session, tenant_id: uuid.UUID, location_id: uuid.UUID | None,
                     part_id: uuid.UUID | None, flagged_only: bool) -> list[StockBalanceDB]:
        """Balances that hold stock or are flagged, for a location and/or a
        part."""
        query = select(StockBalanceDB).where(
            StockBalanceDB.tenant_id == tenant_id,
            (StockBalanceDB.quantity != 0) | StockBalanceDB.needs_count,
        )
        if location_id is not None:
            get_location(db, tenant_id, location_id)
            query = query.where(StockBalanceDB.location_id == location_id)
        if part_id is not None:
            query = query.where(StockBalanceDB.part_id == part_id)
        if flagged_only:
            query = query.where(StockBalanceDB.needs_count)
        return list(db.scalars(
            query.order_by(StockBalanceDB.location_id, StockBalanceDB.part_id)
        ))


locations_service = LocationsService()
