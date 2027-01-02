"""Service kits by model, serial number and service interval.

A kit is never changed once it is in use: a change is the next version. On an
order it becomes planned material, with the contents and prices it had; what
was used is registered as usual."""

import re
import uuid

from collections import defaultdict

from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from app.workshop.addons import schemas
from app.workshop.addons.models import AddonKitDB, AddonKitLineDB, AddonMachineFactsDB, AddonOrderKitDB
from app.workshop.addons.shared import exact, guarded, invalid, log, named, people, quantity
from app.workshop.common import check_may_work_on, check_quantity, commit, conflict, get_open_work_order, get_work_order, not_found
from app.workshop.dependencies import WorkshopActor
from app.workshop.models import MachineDB, PartDB, StockBalanceDB, StockLocationDB, WorkOrderPlannedPartDB
from app.workshop.part_history import part_history


NOT_DRAFT = "Only a draft can be taken into use"
NOT_ACTIVE = "The kit is not in use"
ALREADY_PLANNED = "The kit is already planned on the work order"
DOES_NOT_FIT = "The kit does not fit the machine on the work order"
NOT_A_SUBSTITUTE = "That part is not an approved substitute in the kit"
SUBSTITUTE_OF_NOTHING = "A substitute has to replace a part in the kit"
TWICE = "The same part is listed twice"
BAD_RANGE = "The serial numbers of the interval cannot be compared"


def _serial(text: str) -> tuple[str, int] | None:
    """"VCE-0012345" -> ("VCE", 12345): comparable within one prefix."""
    squashed = re.sub(r"[^A-Z0-9]", "", text.upper())
    found = re.fullmatch(r"(.*?)(\d+)", squashed)
    return (found[1], int(found[2])) if found else None


def serial_fits(serial: str | None, first: str | None, last: str | None) -> bool | None:
    """Whether the machine is in the kit's interval; None when that cannot
    be said, which never counts as a yes."""
    if first is None and last is None:
        return True
    known = _serial(serial) if serial else None
    if known is None:
        return None
    for bound, outside in ((first, lambda edge: known[1] < edge), (last, lambda edge: known[1] > edge)):
        if bound is None:
            continue
        edge = _serial(bound)
        if edge is None or edge[0] != known[0]:
            return None
        if outside(edge[1]):
            return False
    return True


def _same_model(one: str, other: str) -> bool:
    return re.sub(r"\W", "", one).casefold() == re.sub(r"\W", "", other).casefold()


def _shown(db: Session, tenant_id: uuid.UUID, kits: list[AddonKitDB], serial: str | None = None, for_machine: bool = False) -> list[dict]:
    lines = defaultdict(list)
    for line in db.scalars(select(AddonKitLineDB).where(
            AddonKitLineDB.tenant_id == tenant_id, AddonKitLineDB.kit_id.in_([kit.id for kit in kits])).order_by(AddonKitLineDB.position)):
        lines[line.kit_id].append(line)
    ids = {line.part_id for each in lines.values() for line in each}
    parts = {row.id: row for row in db.scalars(select(PartDB).where(PartDB.tenant_id == tenant_id, PartDB.id.in_(ids))
                                               .options(selectinload(PartDB.balances)))} if ids else {}
    places = named(db, StockLocationDB, tenant_id, (part.default_location_id for part in parts.values()))
    lying = defaultdict(list)
    for part_id, name, amount in db.execute(
            select(StockBalanceDB.part_id, StockLocationDB.name, StockBalanceDB.quantity)
            .join(StockLocationDB, StockLocationDB.id == StockBalanceDB.location_id)
            .where(StockBalanceDB.tenant_id == tenant_id, StockBalanceDB.part_id.in_(ids), StockBalanceDB.quantity > 0)):
        lying[part_id].append({"location_name": name, "quantity": quantity(amount)})
    prices = {part_id: next(iter(part_history(db, tenant_id, part_id)["prices"]), None) for part_id in ids}
    names = people(db, (kit.created_by for kit in kits))

    def row(line: AddonKitLineDB) -> dict:
        part, last = parts[line.part_id], prices[line.part_id]
        home = places.get(part.default_location_id)
        return {"part_id": part.id, "article_number": part.article_number, "part_name": part.name, "unit": part.unit,
                "quantity": quantity(line.quantity), "stock": quantity(part.stock_quantity), "home_code": home.code if home else None,
                "places": lying[part.id], "unit_price": part.unit_price,
                "price_change": {key: last[key] for key in ("created_at", "before", "after", "price_file")} if last else None}

    return [{
        "id": kit.id, "family": kit.family, "version": kit.version, "status": kit.status, "name": kit.name, "model": kit.model,
        "serial_from": kit.serial_from, "serial_to": kit.serial_to, "interval_hours": kit.interval_hours, "source": kit.source,
        "created_by": names.get(kit.created_by), "created_at": kit.created_at,
        "fits": serial_fits(serial, kit.serial_from, kit.serial_to) if for_machine else None,
        "lines": [{**row(line), "substitutes": [row(each) for each in lines[kit.id] if each.substitute_for == line.part_id]}
                  for line in lines[kit.id] if line.substitute_for is None],
    } for kit in kits]


def listed(db: Session, actor: WorkshopActor) -> list[dict]:
    return exact(_shown(db, actor.tenant_id, list(db.scalars(select(AddonKitDB).where(AddonKitDB.tenant_id == actor.tenant_id)
                                                             .order_by(AddonKitDB.name, AddonKitDB.version.desc())))))


def for_machine(db: Session, actor: WorkshopActor, machine_id: uuid.UUID) -> dict:
    """The kits in use for the machine's model, those for its serial number
    first. Without a serial number on the card, what is missing is said."""
    machine = named(db, MachineDB, actor.tenant_id, [machine_id]).get(machine_id)
    if machine is None:
        raise not_found("Machine")
    fact = db.get(AddonMachineFactsDB, machine.id)
    serial = fact.serial_number if fact else None
    kits = [kit for kit in db.scalars(select(AddonKitDB).where(AddonKitDB.tenant_id == actor.tenant_id, AddonKitDB.status == "active"))
            if _same_model(kit.model, machine.model)]
    shown = _shown(db, actor.tenant_id, kits, serial, for_machine=True)
    return exact({"machine_id": machine.id, "machine_number": machine.machine_number, "model": machine.model, "serial_number": serial,
                  "meter_hours": fact.meter_hours if fact else None,
                  "kits": sorted(shown, key=lambda kit: ({True: 0, None: 1, False: 2}[kit["fits"]], kit["interval_hours"] or 0))})


@guarded
def save(db: Session, actor: WorkshopActor, data: schemas.Kit, kit_id: uuid.UUID | None) -> list[dict]:
    """A new kit, or the next version of one, as a draft."""
    if len({line.part_id for line in data.lines}) != len(data.lines):
        raise invalid(TWICE)
    own = {line.part_id for line in data.lines if line.substitute_for is None}
    if any(line.substitute_for and line.substitute_for not in own for line in data.lines):
        raise invalid(SUBSTITUTE_OF_NOTHING)
    for bound in (data.serial_from, data.serial_to):
        if bound and _serial(bound) is None:
            raise invalid(BAD_RANGE)
    if data.serial_from and data.serial_to:
        first, last = _serial(data.serial_from), _serial(data.serial_to)
        if first[0] != last[0] or first[1] > last[1]:
            raise invalid(BAD_RANGE)
    parts = named(db, PartDB, actor.tenant_id, (line.part_id for line in data.lines))
    if len(parts) != len(data.lines):
        raise not_found("Part")
    for line in data.lines:
        check_quantity(parts[line.part_id], line.quantity)
    family, version = uuid.uuid4(), 1
    if kit_id:
        known = db.scalar(select(AddonKitDB).where(AddonKitDB.id == kit_id, AddonKitDB.tenant_id == actor.tenant_id).with_for_update())
        if known is None:
            raise not_found("Kit")
        family = known.family
        version = db.scalar(select(func.max(AddonKitDB.version)).where(
            AddonKitDB.tenant_id == actor.tenant_id, AddonKitDB.family == family)) + 1
    kit = AddonKitDB(id=uuid.uuid4(), tenant_id=actor.tenant_id, family=family, version=version, status="draft", created_by=actor.user_id,
                     **data.model_dump(exclude={"lines"}))
    db.add(kit)
    db.flush()
    db.add_all(AddonKitLineDB(tenant_id=actor.tenant_id, kit_id=kit.id, position=place, **line.model_dump())
               for place, line in enumerate(data.lines))
    log(db, actor, "kit_saved", "kit", kit.id, name=kit.name, version=version)
    commit(db, unique_constraint="uq_addon_kits_family_version", duplicate_detail="The change conflicted with a concurrent change. Try again.")
    return listed(db, actor)


@guarded
def set_status(db: Session, actor: WorkshopActor, kit_id: uuid.UUID, status: str) -> list[dict]:
    """Take a draft into use (the version before it retires), or retire one."""
    kit = db.scalar(select(AddonKitDB).where(AddonKitDB.id == kit_id, AddonKitDB.tenant_id == actor.tenant_id).with_for_update())
    if kit is None:
        raise not_found("Kit")
    if status == "active":
        if kit.status != "draft":
            raise conflict(NOT_DRAFT)
        for other in db.scalars(select(AddonKitDB).where(
                AddonKitDB.tenant_id == actor.tenant_id, AddonKitDB.family == kit.family, AddonKitDB.status == "active").with_for_update()):
            other.status = "retired"
    kit.status = status
    log(db, actor, f"kit_{status}", "kit", kit.id, name=kit.name, version=kit.version)
    commit(db)
    return listed(db, actor)


@guarded
def plan(db: Session, actor: WorkshopActor, kit_id: uuid.UUID, data: schemas.KitUse) -> dict:
    """The whole kit as planned material on the order. Takes nothing out of
    the stock and bills nothing."""
    kit = db.scalar(select(AddonKitDB).where(AddonKitDB.id == kit_id, AddonKitDB.tenant_id == actor.tenant_id))
    if kit is None:
        raise not_found("Kit")
    order = get_open_work_order(db, actor.tenant_id, data.work_order_id, lock=True)
    check_may_work_on(order, actor.user_id, actor.role)
    if kit.status != "active":
        raise conflict(NOT_ACTIVE)
    machine = named(db, MachineDB, actor.tenant_id, [order.machine_id]).get(order.machine_id)
    fact = db.get(AddonMachineFactsDB, order.machine_id) if machine else None
    if machine is None or not _same_model(kit.model, machine.model) or not serial_fits(
            fact.serial_number if fact else None, kit.serial_from, kit.serial_to):
        raise conflict(DOES_NOT_FIT)
    if db.scalar(select(AddonOrderKitDB.id).where(AddonOrderKitDB.work_order_id == order.id, AddonOrderKitDB.kit_id == kit.id)):
        raise conflict(ALREADY_PLANNED)
    shown, contents = _shown(db, actor.tenant_id, [kit])[0], []
    for line in shown["lines"]:
        chosen = line
        instead = data.substitutes.get(line["part_id"])
        if instead:
            chosen = next((each for each in line["substitutes"] if each["part_id"] == instead), None)
            if chosen is None:
                raise conflict(NOT_A_SUBSTITUTE)
        contents.append({"part_id": str(chosen["part_id"]), "article_number": chosen["article_number"], "part_name": chosen["part_name"],
                         "unit": chosen["unit"], "quantity": str(chosen["quantity"]), "unit_price": str(chosen["unit_price"]),
                         "instead_of": line["article_number"] if instead else None})
        planned = db.scalar(select(WorkOrderPlannedPartDB).where(
            WorkOrderPlannedPartDB.work_order_id == order.id, WorkOrderPlannedPartDB.part_id == chosen["part_id"]))
        if planned is not None:
            planned.quantity += chosen["quantity"]
        else:
            db.add(WorkOrderPlannedPartDB(tenant_id=actor.tenant_id, work_order_id=order.id, part_id=chosen["part_id"],
                                          quantity=chosen["quantity"], created_by=actor.user_id))
    db.add(AddonOrderKitDB(tenant_id=actor.tenant_id, work_order_id=order.id, kit_id=kit.id, contents=contents, created_by=actor.user_id))
    log(db, actor, "kit_planned", "work_order", order.id, order_number=order.order_number, name=kit.name, version=kit.version)
    commit(db, unique_constraint="uq_addon_order_kits_kit", duplicate_detail=ALREADY_PLANNED)
    return of_order(db, actor, order.id)


def of_order(db: Session, actor: WorkshopActor, order_id: uuid.UUID) -> dict:
    """The kits planned on the order, as they were then."""
    order = get_work_order(db, actor.tenant_id, order_id)
    rows = list(db.scalars(select(AddonOrderKitDB).where(
        AddonOrderKitDB.tenant_id == actor.tenant_id, AddonOrderKitDB.work_order_id == order.id).order_by(AddonOrderKitDB.created_at)))
    kits, names = named(db, AddonKitDB, actor.tenant_id, (row.kit_id for row in rows)), people(db, (row.created_by for row in rows))
    return exact({"work_order_id": order.id, "order_number": order.order_number, "machine_id": order.machine_id,
                  "kits": [{"id": row.id, "kit_id": row.kit_id, "name": kits[row.kit_id].name, "version": kits[row.kit_id].version,
                            "contents": row.contents, "created_by": names.get(row.created_by), "created_at": row.created_at} for row in rows]})
