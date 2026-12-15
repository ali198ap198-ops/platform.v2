"""Verksamhetsassistentens realtidsläge: lageravvikelser, maskinutbyte med
inhämtningstid och dagens viktigaste punkter.

Allt räknas här, i Python och databasen, varje gång det frågas efter: inga
egna tabeller och ingen språkmodell. Varje fråga filtreras på anroparens
tenant_id, och priser, kostnader och fakturering visas bara för roller med
INVOICE (app/security/permissions.py), aldrig för tekniker.
"""

import uuid

from collections import defaultdict
from datetime import timedelta
from decimal import Decimal

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.security.permissions import Permission, has_permission
from app.services.assistant import tools
from app.services.assistant.facts import Source, ToolResult, kronor, number
from app.workshop.billing import company_prices, order_rate
from app.workshop.integration import service as integration_service
from app.workshop.common import CLOSED_STATUSES, now
from app.workshop.dependencies import WorkshopActor
from app.workshop.lots import today as today_date
from app.workshop.models import (
    CustomerDB,
    IntegrationRunDB,
    MachineDB,
    PartDB,
    PartWithdrawalDB,
    ReconciliationDB,
    StockBalanceDB,
    StockLocationDB,
    StockMovementDB,
    WorkOrderDB,
    WorkOrderPlannedPartDB,
    WorkSessionDB,
)
from app.workshop.work_order_service import billable_hours

# Maskinutbyte: jobb och loggade timmar på maskinen de senaste 12 månaderna.
WINDOW_DAYS = 365
REPLACE_JOBS, REPLACE_HOURS = 5, Decimal("40")
WATCH_JOBS, WATCH_HOURS = 3, Decimal("15")
# Inhämtning/byte när maskinen saknar historik, även för modellen.
STANDARD_HOURS = Decimal("3")
STANDARD_TEXT = "schablon 3 h (ingen jobbhistorik finns)"

# Ovanligt högt uttag: senaste 30 dagarna mot snittet per 30 dagar under
# de 90 dagarna innan; minst dubbelt så mycket och minst 3 enheter mer.
USAGE_DAYS, USAGE_BASE_DAYS = 30, 90
USAGE_FACTOR, USAGE_MIN_EXTRA = Decimal("2"), Decimal("3")
# Ett fel räknas som återkommande när samma beskrivning finns minst så här
# många gånger på maskinen de senaste 12 månaderna.
RECURRING_MIN = 2

STATUS_TEXT = {"ok": "OK", "bevaka": "Bevaka", "byt_snart": "Byt snart"}
STATUS_ORDER = {"byt_snart": 0, "bevaka": 1, "ok": 2}
MAX_POINTS = 5
LIST_LIMIT = 8

ERP_MISSING = ("Inget företagssaldo från affärssystemet är inläst ännu. Läs in en saldofil från Pyramid "
               "eller Winbas under Affärssystem → Saldon för att jämföra. Avvikelserna nedan jämför "
               "systemets saldo med senast räknade saldo.")


def sees_prices(actor: WorkshopActor) -> bool:
    """Priser, kostnader och fakturering: kontor och administratör."""
    return has_permission(actor.role, Permission.INVOICE)


def _hours(seconds: int) -> Decimal:
    return (Decimal(seconds) / Decimal(3600)).quantize(Decimal("0.1"))


# ---------------------------------------------------------------------------
# Lager och realtidsavvikelser
# ---------------------------------------------------------------------------

def _erp_status(db: Session, tenant_id: uuid.UUID, finance: bool = False) -> dict:
    """Jämförelse mot senast inlästa saldofil från affärssystemet, om en
    finns; annars senaste artikelimport (som inte bär saldon)."""
    compared = integration_service.stock_comparison(db, tenant_id, finance)
    if compared is not None:
        day = compared["read_at"].astimezone().strftime("%Y-%m-%d")
        return {
            "available": True, "last_parts_import": None, "system_label": "affärssystemet",
            "note": (f"Jämfört med affärssystemets saldon i {compared['file_name']} (inläst {day}), "
                     f"{compared['articles']} artiklar. Fältkolls saldo = huvudlager + servicebilar."),
            "diffs": [{**each, "source": Source("part", each["part_id"],
                                                f"{each['article_number']} {each['name']}")}
                      for each in compared["diffs"]],
        }
    last = db.scalar(
        select(IntegrationRunDB.created_at)
        .where(IntegrationRunDB.tenant_id == tenant_id, IntegrationRunDB.direction == "import",
               IntegrationRunDB.entity == "parts", IntegrationRunDB.status == "succeeded",
               IntegrationRunDB.dry_run.is_(False))
        .order_by(IntegrationRunDB.created_at.desc())
        .limit(1)
    )
    return {"available": False, "last_parts_import": last, "note": ERP_MISSING}


def _count_diffs(db: Session, tenant_id: uuid.UUID) -> list[dict]:
    """Öppna avstämningar: räknat saldo mot systemets saldo just nu."""
    rows = db.execute(
        select(ReconciliationDB, PartDB, StockLocationDB)
        .join(PartDB, (PartDB.id == ReconciliationDB.part_id) & (PartDB.tenant_id == tenant_id))
        .join(StockLocationDB, StockLocationDB.id == ReconciliationDB.location_id)
        .where(ReconciliationDB.tenant_id == tenant_id, ReconciliationDB.status == "pending")
        .order_by(ReconciliationDB.created_at)
    ).all()
    balances = dict(
        ((part_id, location_id), quantity)
        for part_id, location_id, quantity in db.execute(
            select(StockBalanceDB.part_id, StockBalanceDB.location_id, StockBalanceDB.quantity)
            .where(StockBalanceDB.tenant_id == tenant_id)
        ).all()
    )
    found = []
    for reconciliation, part, location in rows:
        system = Decimal(balances.get((part.id, location.id), 0))
        diff = Decimal(reconciliation.actual_quantity) - system
        if diff == 0:
            continue
        found.append({"part": part, "location": location, "counted": reconciliation.actual_quantity,
                      "system": system, "diff": diff})
    return found


def _order_shortages(db: Session, tenant_id: uuid.UUID) -> list[tuple[PartDB, WorkOrderDB, Decimal]]:
    """Uttag till öppna arbetsordrar som tog mer än det fanns i lager."""
    return [
        (part, order, Decimal(shortfall))
        for part, order, shortfall in db.execute(
            select(PartDB, WorkOrderDB, func.sum(PartWithdrawalDB.shortfall))
            .join(PartWithdrawalDB, (PartWithdrawalDB.part_id == PartDB.id) & (PartWithdrawalDB.tenant_id == tenant_id))
            .join(WorkOrderDB, (WorkOrderDB.id == PartWithdrawalDB.work_order_id) & (WorkOrderDB.tenant_id == tenant_id))
            .where(PartDB.tenant_id == tenant_id, PartWithdrawalDB.shortfall > 0,
                   WorkOrderDB.status.not_in(CLOSED_STATUSES))
            .group_by(PartDB.id, WorkOrderDB.id)
            .order_by(WorkOrderDB.order_number, PartDB.article_number)
        ).all()
    ]


def _planned_shortages(db: Session, tenant_id: uuid.UUID) -> list[dict]:
    """Planerat material på öppna ordrar (minus det som redan tagits ut till
    dem) som är mer än hela lagret har, huvudlager och bilar ihop."""
    planned = db.execute(
        select(WorkOrderPlannedPartDB.part_id, WorkOrderPlannedPartDB.work_order_id, WorkOrderPlannedPartDB.quantity)
        .join(WorkOrderDB, (WorkOrderDB.id == WorkOrderPlannedPartDB.work_order_id) & (WorkOrderDB.tenant_id == tenant_id))
        .where(WorkOrderPlannedPartDB.tenant_id == tenant_id, WorkOrderDB.status.not_in(CLOSED_STATUSES))
    ).all()
    if not planned:
        return []
    taken = dict(
        ((part_id, order_id), Decimal(total))
        for part_id, order_id, total in db.execute(
            select(PartWithdrawalDB.part_id, PartWithdrawalDB.work_order_id, func.sum(PartWithdrawalDB.quantity))
            .where(PartWithdrawalDB.tenant_id == tenant_id,
                   PartWithdrawalDB.work_order_id.in_({order_id for _, order_id, _ in planned}))
            .group_by(PartWithdrawalDB.part_id, PartWithdrawalDB.work_order_id)
        ).all()
    )
    needed: dict[uuid.UUID, Decimal] = defaultdict(Decimal)
    orders: dict[uuid.UUID, int] = defaultdict(int)
    for part_id, order_id, quantity in planned:
        rest = Decimal(quantity) - taken.get((part_id, order_id), Decimal("0"))
        if rest > 0:
            needed[part_id] += rest
            orders[part_id] += 1
    if not needed:
        return []
    stock = dict(db.execute(
        select(StockBalanceDB.part_id, func.sum(StockBalanceDB.quantity))
        .where(StockBalanceDB.tenant_id == tenant_id, StockBalanceDB.part_id.in_(set(needed)))
        .group_by(StockBalanceDB.part_id)
    ).all())
    parts = {p.id: p for p in db.scalars(select(PartDB).where(PartDB.tenant_id == tenant_id,
                                                                 PartDB.id.in_(set(needed))))}
    found = []
    for part_id, quantity in needed.items():
        have = max(Decimal(stock.get(part_id) or 0), Decimal("0"))
        if quantity > have:
            found.append({"part": parts[part_id], "needed": quantity, "have": have,
                          "missing": quantity - have, "orders": orders[part_id]})
    return sorted(found, key=lambda each: (-each["missing"], each["part"].article_number))


def _high_usage(db: Session, tenant_id: uuid.UUID) -> list[dict]:
    """Artiklar som tagits ut ovanligt mycket de senaste 30 dagarna."""
    current = now()
    recent_from = current - timedelta(days=USAGE_DAYS)
    base_from = recent_from - timedelta(days=USAGE_BASE_DAYS)
    rows = db.execute(
        select(PartWithdrawalDB.part_id,
               func.sum(PartWithdrawalDB.quantity).filter(PartWithdrawalDB.created_at >= recent_from),
               func.sum(PartWithdrawalDB.quantity).filter(PartWithdrawalDB.created_at < recent_from))
        .where(PartWithdrawalDB.tenant_id == tenant_id, PartWithdrawalDB.created_at >= base_from)
        .group_by(PartWithdrawalDB.part_id)
    ).all()
    flagged = {}
    for part_id, recent, before in rows:
        recent = Decimal(recent or 0)
        baseline = (Decimal(before or 0) * USAGE_DAYS / USAGE_BASE_DAYS).quantize(Decimal("0.01"))
        if baseline > 0 and recent >= baseline * USAGE_FACTOR and recent - baseline >= USAGE_MIN_EXTRA:
            flagged[part_id] = (recent, baseline)
    if not flagged:
        return []
    parts = db.scalars(select(PartDB).where(PartDB.tenant_id == tenant_id, PartDB.id.in_(flagged)))
    return sorted(
        ({"part": part, "recent": flagged[part.id][0], "baseline": flagged[part.id][1]} for part in parts),
        key=lambda each: (-(each["recent"] - each["baseline"]), each["part"].article_number),
    )


def _shrinkage(db: Session, tenant_id: uuid.UUID) -> list[dict]:
    """Svinn: saldo som inventering eller avstämning skrivit ned de senaste
    30 dagarna, per artikel."""
    since = now() - timedelta(days=USAGE_DAYS)
    rows = db.execute(
        select(PartDB, func.sum(StockMovementDB.quantity))
        .join(StockMovementDB, (StockMovementDB.part_id == PartDB.id) & (StockMovementDB.tenant_id == tenant_id))
        .where(PartDB.tenant_id == tenant_id, StockMovementDB.created_at >= since,
               StockMovementDB.kind.in_(("count_adjustment", "stock_count")), StockMovementDB.quantity < 0)
        .group_by(PartDB.id)
        .order_by(func.sum(StockMovementDB.quantity), PartDB.article_number)
    ).all()
    return [{"part": part, "quantity": -Decimal(total)} for part, total in rows]


def stock_deviations(db: Session, actor: WorkshopActor) -> dict:
    """Alla lageravvikelser just nu, med källor."""
    tenant_id = actor.tenant_id
    negative = tools.negative_balances(db, tenant_id)
    low = tools.below_minimum(db, tenant_id)
    counted = _count_diffs(db, tenant_id)
    short = _order_shortages(db, tenant_id)
    booked = _planned_shortages(db, tenant_id)
    usage = _high_usage(db, tenant_id)
    shrink = _shrinkage(db, tenant_id)
    finance = sees_prices(actor)
    erp = _erp_status(db, tenant_id, finance)
    items = []
    for part, location, quantity in negative:
        items.append({"kind": "negative", "text": f"{part.article_number} {part.name}: {number(quantity)} {part.unit} "
                      f"på {location.name} (negativt saldo)", "source": tools.part_source(part)})
    for each in counted:
        part = each["part"]
        sign = "+" if each["diff"] > 0 else ""
        text = (f"{part.article_number} {part.name} på {each['location'].name}: räknat {number(each['counted'])}, "
                f"systemet {number(each['system'])} ({sign}{number(each['diff'])} {part.unit})")
        if sees_prices(actor):
            text += f", värde {kronor(each['diff'] * (part.purchase_price or part.unit_price))}"
        items.append({"kind": "count", "text": text, "source": tools.part_source(part)})
    for part, order, shortfall in short:
        items.append({"kind": "order_shortage", "text": f"{part.article_number} {part.name}: {number(shortfall)} "
                      f"{part.unit} saknades vid uttag till öppen order {order.order_number}",
                      "source": tools.order_source(order)})
    for each in booked:
        part = each["part"]
        items.append({"kind": "booked_shortage", "text": f"{part.article_number} {part.name}: {number(each['needed'])} "
                      f"{part.unit} planerat på {each['orders']} öppna ordrar, {number(each['have'])} i lager "
                      f"(saknas {number(each['missing'])})", "source": tools.part_source(part)})
    for each in usage:
        part = each["part"]
        items.append({"kind": "high_usage", "text": f"{part.article_number} {part.name}: {number(each['recent'])} "
                      f"{part.unit} uttaget senaste {USAGE_DAYS} dagarna, normalt cirka {number(each['baseline'])} "
                      f"(ovanligt högt uttag)", "source": tools.part_source(part)})
    for each in shrink:
        part = each["part"]
        text = (f"{part.article_number} {part.name}: {number(each['quantity'])} {part.unit} nedskrivet vid "
                f"inventering senaste {USAGE_DAYS} dagarna (svinn)")
        if finance:
            text += f", värde {kronor(each['quantity'] * (part.purchase_price or part.unit_price))}"
        items.append({"kind": "shrinkage", "text": text, "source": tools.part_source(part)})
    for part, quantity in low:
        items.append({"kind": "below_min", "text": f"{part.article_number} {part.name}: {number(quantity)} av minst "
                      f"{number(part.min_level)} {part.unit}", "source": tools.part_source(part)})
    for each in erp.get("diffs", []):
        text = (f"{each['article_number']} {each['name']}: Fältkoll {number(each['ours'])}, "
                f"{erp['system_label']} {number(each['theirs'])} ({'+' if each['diff'] > 0 else ''}"
                f"{number(each['diff'])} {each['unit']})")
        if finance and each.get("value") is not None:
            text += f", värde {kronor(each['value'])}"
        items.append({"kind": "erp_diff", "text": text, "source": each["source"]})
    erp_diffs = len(erp.get("diffs", []))
    return {
        "erp": {key: value for key, value in erp.items() if key != "diffs"},
        "counts": {"negative": len(negative), "below_min": len(low), "count_diffs": len(counted),
                   "order_shortages": len(short) + len(booked), "high_usage": len(usage), "shrinkage": len(shrink),
                   "erp_diffs": erp_diffs},
        "total": len(negative) + len(low) + len(counted) + len(short) + len(booked) + len(usage) + len(shrink) + erp_diffs,
        "items": items,
    }


# ---------------------------------------------------------------------------
# Maskinutbyte och inhämtningstid
# ---------------------------------------------------------------------------

def classify(jobs: int, hours: Decimal) -> tuple[str, str]:
    """Klass och kort motivering ur jobb och timmar senaste 12 månaderna."""
    basis = f"{jobs} jobb och {number(hours)} h senaste 12 mån"
    if jobs >= REPLACE_JOBS or hours >= REPLACE_HOURS:
        return "byt_snart", f"{basis}: över gränsen {REPLACE_JOBS} jobb eller {number(REPLACE_HOURS)} h."
    if jobs >= WATCH_JOBS or hours >= WATCH_HOURS:
        return "bevaka", f"{basis}: över gränsen {WATCH_JOBS} jobb eller {number(WATCH_HOURS)} h."
    return "ok", f"{basis}."


def _order_seconds(db: Session, tenant_id: uuid.UUID) -> dict[uuid.UUID, int]:
    """Loggade sekunder per arbetsorder (avslutade arbetspass)."""
    return {
        order_id: int(seconds or 0)
        for order_id, seconds in db.execute(
            select(WorkSessionDB.work_order_id, func.sum(WorkSessionDB.seconds))
            .where(WorkSessionDB.tenant_id == tenant_id, WorkSessionDB.ended_at.is_not(None))
            .group_by(WorkSessionDB.work_order_id)
        ).all()
    }


def pickup_estimate(machine: MachineDB, orders: list[WorkOrderDB], seconds: dict[uuid.UUID, int],
                    model_orders: list[WorkOrderDB]) -> dict:
    """Uppskattad tid att hämta in och åtgärda: snittid för avslutade jobb
    på maskinen, annars på modellen, annars en tydligt märkt schablon."""
    for basis, group in (("maskin", orders), ("modell", model_orders)):
        done = [seconds.get(order.id, 0) for order in group if order.status in CLOSED_STATUSES]
        done = [each for each in done if each > 0]
        if done:
            hours = _hours(sum(done) // len(done))
            label = f"maskinens {len(done)} jobb" if basis == "maskin" else f"{len(done)} jobb på {machine.model}"
            return {"hours": hours, "basis": basis, "text": f"cirka {number(hours)} h (snitt av {label})"}
    return {"hours": STANDARD_HOURS, "basis": "schablon", "text": STANDARD_TEXT}


def replacement_in_stock(db: Session, tenant_id: uuid.UUID, machine: MachineDB) -> list[dict]:
    """Artiklar i eget lager som nämner maskinens modell eller MK-nummer."""
    words = [word for word in (machine.model, machine.machine_number) if word and len(word) >= 3]
    if not words:
        return []
    total = (select(StockBalanceDB.part_id, func.sum(StockBalanceDB.quantity).label("quantity"))
             .where(StockBalanceDB.tenant_id == tenant_id).group_by(StockBalanceDB.part_id).subquery())
    matches = or_(*(column.ilike(f"%{word}%") for word in words for column in (PartDB.name, PartDB.description)))
    return [
        {"part": part, "quantity": Decimal(quantity)}
        for part, quantity in db.execute(
            select(PartDB, total.c.quantity).join(total, total.c.part_id == PartDB.id)
            .where(PartDB.tenant_id == tenant_id, matches, total.c.quantity > 0)
            .order_by(PartDB.article_number).limit(3)
        ).all()
    ]


def recurring_faults(orders: list[WorkOrderDB]) -> list[dict]:
    """Samma felbeskrivning flera gånger, t.ex. "Hydraulläckage" 3 gånger."""
    seen: dict[str, list[str]] = defaultdict(list)
    for order in orders:
        text = " ".join((order.description or "").lower().replace(",", " ").replace(".", " ").split())
        if text:
            seen[text].append(order.description.strip())
    return sorted(
        ({"text": texts[0], "times": len(texts)} for texts in seen.values() if len(texts) >= RECURRING_MIN),
        key=lambda each: (-each["times"], each["text"]),
    )


def procurement(db: Session, tenant_id: uuid.UUID, machine: MachineDB, in_stock: list[dict]) -> dict:
    """Anskaffning: 0 dagar om ersättning finns i eget lager, annars den
    kortaste registrerade ledtiden på en artikel för modellen. Saknas den
    flaggas det; ingen siffra gissas."""
    if in_stock:
        return {"days": 0, "missing_data": False, "text": "0 dagar (finns i eget lager)"}
    words = [word for word in (machine.model, machine.machine_number) if word and len(word) >= 3]
    if words:
        matches = or_(*(column.ilike(f"%{word}%") for word in words for column in (PartDB.name, PartDB.description)))
        part = db.scalar(
            select(PartDB).where(PartDB.tenant_id == tenant_id, matches, PartDB.lead_time_days.is_not(None))
            .order_by(PartDB.lead_time_days, PartDB.article_number).limit(1)
        )
        if part is not None:
            return {"days": part.lead_time_days, "missing_data": False,
                    "text": f"{part.lead_time_days} dagar (registrerad ledtid för {part.article_number} {part.name})"}
    return {"days": None, "missing_data": True,
            "text": "ledtid saknas: registrera ledtid på ersättningsartikeln för modellen"}


def machines(db: Session, actor: WorkshopActor) -> list[dict]:
    """Alla aktiva maskiner, mest kritiska först."""
    tenant_id = actor.tenant_id
    all_machines = list(db.scalars(select(MachineDB).where(
        MachineDB.tenant_id == tenant_id, MachineDB.archived_at.is_(None))))
    if not all_machines:
        return []
    orders = list(db.scalars(select(WorkOrderDB).where(
        WorkOrderDB.tenant_id == tenant_id, WorkOrderDB.machine_id.is_not(None))))
    seconds = _order_seconds(db, tenant_id)
    per_machine: dict[uuid.UUID, list[WorkOrderDB]] = defaultdict(list)
    for order in orders:
        per_machine[order.machine_id].append(order)
    per_model: dict[str, list[WorkOrderDB]] = defaultdict(list)
    for machine in all_machines:
        per_model[machine.model.lower()] += per_machine[machine.id]
    since = now() - timedelta(days=WINDOW_DAYS)
    finance = sees_prices(actor)
    if finance:
        prices = company_prices(db, tenant_id)
        customers = {c.id: c for c in db.scalars(select(CustomerDB).where(CustomerDB.tenant_id == tenant_id))}

    result = []
    for machine in all_machines:
        recent = [o for o in per_machine[machine.id] if o.created_at >= since]
        worked = sum(seconds.get(o.id, 0) for o in recent)
        hours = _hours(worked)
        status, reason = classify(len(recent), hours)
        repeated = recurring_faults(recent)
        if repeated:
            reason += " Återkommande fel: " + ", ".join(f"{r['text']} ({r['times']} ggr)" for r in repeated[:3]) + "."
        entry = {
            "machine": machine,
            "id": str(machine.id),
            "label": f"{machine.machine_number} {machine.model}",
            "status": status,
            "reason": reason,
            "jobs_12m": len(recent),
            "hours_12m": hours,
            "open_orders": sum(1 for o in per_machine[machine.id] if o.status not in CLOSED_STATUSES),
            "pickup": pickup_estimate(machine, per_machine[machine.id], seconds, per_model[machine.model.lower()]),
            "recurring": repeated,
            "in_stock": [],
            "procurement": None,
        }
        if finance:
            cost = Decimal("0")
            for order in recent:
                if seconds.get(order.id, 0) > 0:
                    rate, _ = order_rate(order, customers.get(machine.customer_id), prices)
                    cost += billable_hours(seconds[order.id]) * rate
            entry["cost_12m"] = cost
        result.append(entry)
    result.sort(key=lambda e: (STATUS_ORDER[e["status"]], -e["jobs_12m"], -e["hours_12m"], e["label"]))
    for entry in result:
        if entry["status"] != "ok":
            entry["in_stock"] = [
                {"article_number": f["part"].article_number, "name": f["part"].name,
                 "quantity": f["quantity"], "unit": f["part"].unit}
                for f in replacement_in_stock(db, tenant_id, entry["machine"])
            ]
            entry["procurement"] = procurement(db, tenant_id, entry["machine"], entry["in_stock"])
    return result


def _machine_line(entry: dict, finance: bool) -> str:
    line = f"{entry['label']}: {STATUS_TEXT[entry['status']]}. {entry['reason']}"
    if finance and "cost_12m" in entry:
        line += f" Arbetskostnad 12 mån: {kronor(entry['cost_12m'])}."
    line += f" Inhämtning/byte i fält: {entry['pickup']['text']}."
    if entry.get("procurement"):
        line += f" Anskaffning: {entry['procurement']['text']}."
    if entry["status"] != "ok":
        stock = entry["in_stock"]
        line += (" I eget lager nu: " + ", ".join(
            f"{s['article_number']} {s['name']} {number(s['quantity'])} {s['unit']}" for s in stock) + "."
            if stock else " Ingen ersättningsdel/maskin för modellen finns i eget lager.")
    return line


# ---------------------------------------------------------------------------
# Dagens läge
# ---------------------------------------------------------------------------

def today_points(db: Session, actor: WorkshopActor, stock: dict, fleet: list[dict]) -> list[dict]:
    """Dagens 3–5 viktigaste punkter, mest akut först."""
    points = []
    orders = tools.open_orders(db, actor)
    urgent = [o for o in orders if o.priority in ("urgent", "high")]
    if urgent:
        points.append({"key": "urgent", "severity": "high",
                       "title": f"{len(urgent)} akuta/högprioriterade ordrar öppna",
                       "detail": ", ".join(f"{o.order_number} {o.description or ''}".strip() for o in urgent[:4]) + ".",
                       "question": "Vad ska jag ta tag i först idag?", "source": tools.order_source(urgent[0])})
    late = [o for o in orders if o.planned_date is not None and o.planned_date < today_date()]
    if late:
        points.append({"key": "late", "severity": "high", "title": f"{len(late)} försenade ordrar",
                       "detail": ", ".join(o.order_number for o in late[:5]) + ".",
                       "question": "Vilka ordrar är försenade eller otilldelade?", "source": tools.order_source(late[0])})
    if stock["total"]:
        c = stock["counts"]
        points.append({"key": "stock", "severity": "high" if c["negative"] or c["order_shortages"] else "normal",
                       "title": f"{stock['total']} lageravvikelser",
                       "detail": f"{c['negative']} negativa saldon, {c['count_diffs']} räkneavvikelser, "
                                 f"{c['order_shortages']} brister mot öppna ordrar, {c['below_min']} under miniminivå.",
                       "question": "Vilka lageravvikelser har vi mot företagets saldo just nu?",
                       "source": stock["items"][0]["source"] if stock["items"] else None})
    replace = [m for m in fleet if m["status"] == "byt_snart"]
    if replace:
        points.append({"key": "machines", "severity": "normal",
                       "title": f"{len(replace)} maskiner bör bytas snart",
                       "detail": ", ".join(m["label"] for m in replace[:4]) + ".",
                       "question": "Vilka maskiner bör bytas ut snart?",
                       "source": Source("machine", replace[0]["machine"].id, replace[0]["label"])})
    if sees_prices(actor):
        queue = tools.billing_queue(db, actor)
        if queue:
            total = sum((basis["net_amount"] for _, basis in queue), Decimal("0"))
            points.append({"key": "billing", "severity": "normal",
                           "title": f"{len(queue)} ofakturerade jobb",
                           "detail": f"Totalt {kronor(total)} exkl. moms väntar på fakturering.",
                           "question": "Vilka jobb väntar på fakturering?",
                           "source": tools.order_source(queue[0][0])})
    points.sort(key=lambda p: 0 if p["severity"] == "high" else 1)
    if not points:
        points.append({"key": "calm", "severity": "info", "title": "Inget brådskande just nu",
                       "detail": "Inga akuta ordrar, lageravvikelser eller maskiner nära byte.",
                       "question": "Vad ska jag ta tag i först idag?"})
    return points[:MAX_POINTS]


def snapshot(db: Session, actor: WorkshopActor) -> dict:
    """Hela realtidsläget för rollen, som JSON-vänliga värden."""
    stock = stock_deviations(db, actor)
    fleet = machines(db, actor)
    finance = sees_prices(actor)
    return {
        "generated_at": now(),
        "today": [{**point, "source": point["source"].as_dict(actor.role) if point.get("source") else None}
                  for point in today_points(db, actor, stock, fleet)],
        "stock": {
            "erp": stock["erp"],
            "counts": stock["counts"],
            "total": stock["total"],
            "items": [{"kind": i["kind"], "text": i["text"], "source": i["source"].as_dict(actor.role)}
                      for i in stock["items"][:LIST_LIMIT]],
        },
        "machines": {
            "counts": {status: sum(1 for m in fleet if m["status"] == status) for status in STATUS_TEXT},
            "items": [
                {k: v for k, v in m.items() if k != "machine" and (finance or k != "cost_12m")}
                | {"source": Source("machine", m["machine"].id, m["label"]).as_dict(actor.role)}
                for m in fleet if m["status"] != "ok"
            ][:LIST_LIMIT],
        },
        "sees_prices": finance,
    }


# ---------------------------------------------------------------------------
# Fakta till chatten och svar utan språkmodell
# ---------------------------------------------------------------------------

def stock_result(db: Session, actor: WorkshopActor, stock: dict | None = None) -> ToolResult:
    stock = stock or stock_deviations(db, actor)
    result = ToolResult("stock_deviations", "Lageravvikelser just nu")
    result.add(stock["erp"]["note"])
    if not stock["items"]:
        result.add("Inga lageravvikelser just nu.")
    for item in stock["items"][:LIST_LIMIT]:
        result.add(item["text"], item["source"])
    return result


def machines_result(db: Session, actor: WorkshopActor, fleet: list[dict] | None = None) -> ToolResult:
    fleet = machines(db, actor) if fleet is None else fleet
    result = ToolResult("machine_replacement", "Maskiner att byta eller bevaka")
    flagged = [m for m in fleet if m["status"] != "ok"]
    if not fleet:
        result.add("Inga maskiner finns registrerade.")
    elif not flagged:
        result.add(f"Alla {len(fleet)} maskiner är OK utifrån de senaste 12 månaderna.")
    finance = sees_prices(actor)
    for entry in flagged[:LIST_LIMIT]:
        result.add(_machine_line(entry, finance),
                   Source("machine", entry["machine"].id, entry["label"]))
    return result


def today_result(points: list[dict]) -> ToolResult:
    result = ToolResult("today", "Dagens viktigaste punkter")
    for index, point in enumerate(points, 1):
        result.add(f"{index}. {point['title']}: {point['detail']}")
    return result


def wants(question: str) -> set[str]:
    """Vilka delar av läget frågan gäller; alla när inget sticker ut."""
    text = question.lower()
    found = set()
    if any(w in text for w in ("lager", "saldo", "avvik", "erp", "pyramid", "winbas", "brist", "inventer", "uttag", "svinn", "beställ")):
        found.add("stock")
    if any(w in text for w in ("maskin", "byt", "utbyte", "hämta in", "inhämt", "kritisk")):
        found.add("machines")
    if any(w in text for w in ("först", "idag", "dag", "prioriter", "läge", "ta tag")):
        found.add("today")
    return found or {"today", "stock", "machines"}


def live_results(db: Session, actor: WorkshopActor, question: str) -> list[ToolResult]:
    """Det levande läget som fakta, för de delar frågan gäller."""
    topics = wants(question)
    stock = stock_deviations(db, actor)
    fleet = machines(db, actor)
    results = []
    if "today" in topics:
        results.append(today_result(today_points(db, actor, stock, fleet)))
    if "stock" in topics:
        results.append(stock_result(db, actor, stock))
    if "machines" in topics:
        results.append(machines_result(db, actor, fleet))
    return results


def fallback_answer(question: str, results: list[ToolResult]) -> str:
    """Ett tydligt svar direkt ur siffrorna, när ingen modell svarar."""
    lines = ["AI-motorn svarar inte just nu, så här är läget direkt ur systemet:"]
    for result in results:
        if result.facts:
            lines.append("")
            lines.append(result.as_text())
    return "\n".join(lines)
