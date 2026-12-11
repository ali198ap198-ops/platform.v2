"""Dagens läge: the 3–6 things the signed-in user should deal with first.

Deterministic and fast: plain queries through the assistant's tools, no
language model. It works the same with AI_PROVIDER=none or Ollama down.
"""

from datetime import datetime
from decimal import Decimal

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.security.permissions import Permission, has_permission
from app.services.assistant import tools
from app.services.assistant.facts import Source, kronor, number
from app.workshop.common import CLOSED_STATUSES, now
from app.workshop.dependencies import WorkshopActor
from app.workshop.lots import today
from app.workshop.models import WorkOrderDB, WorkSessionDB

MAX_ITEMS = 6
SEVERITY_ORDER = {"high": 0, "normal": 1, "info": 2}


def _item(key: str, severity: str, title: str, detail: str, question: str,
          source: Source | None = None) -> dict:
    # The source gets its route for the caller's role in briefing().
    return {
        "key": key,
        "severity": severity,
        "title": title,
        "detail": detail,
        "question": question,
        "source": source,
    }


def _plural(count: int, one: str, many: str) -> str:
    return f"{count} {one if count == 1 else many}"


def _office(db: Session, actor: WorkshopActor) -> list[dict]:
    items = []
    queue = tools.billing_queue(db, actor)
    if queue:
        total = sum((basis["net_amount"] for _, basis in queue), Decimal("0"))
        items.append(_item(
            "billing", "high", f"{_plural(len(queue), 'jobb väntar', 'jobb väntar')} på fakturering",
            f"Totalt {kronor(total)} exkl. moms.", "Vilka jobb väntar på fakturering?",
            tools.order_source(queue[0][0]),
        ))
    orders = tools.open_orders(db, actor)
    late = [o for o in orders if o.planned_date is not None and o.planned_date < today()]
    if late:
        items.append(_item(
            "late", "high", f"{_plural(len(late), 'försenad order', 'försenade ordrar')}",
            "Planerat datum har passerat: " + ", ".join(o.order_number for o in late[:5]) + ".",
            "Vilka ordrar är försenade och vem kan ta dem?", tools.order_source(late[0]),
        ))
    unassigned = [o for o in orders if o.assigned_to is None]
    if unassigned:
        items.append(_item(
            "unassigned", "normal", f"{_plural(len(unassigned), 'order saknar', 'ordrar saknar')} tekniker",
            ", ".join(o.order_number for o in unassigned[:5]) + ".",
            "Vilka ordrar är otilldelade och hur ser beläggningen ut?", tools.order_source(unassigned[0]),
        ))
    if has_permission(actor.role, Permission.APPROVE_COUNTS):
        counts = tools.counts_to_review(db, actor.tenant_id)
        singles = tools.pending_reconciliations(db, actor.tenant_id)
        if counts or singles:
            source = (Source("stock_count", counts[0].id, counts[0].name) if counts
                      else Source("reconciliation", singles[0].id, "Avstämning"))
            items.append(_item(
                "review", "normal", "Inventering väntar på granskning",
                f"{_plural(len(counts), 'inventering', 'inventeringar')} och "
                f"{_plural(len(singles), 'avstämning', 'avstämningar')} att granska.",
                "Vilka inventeringsavvikelser väntar på granskning?", source,
            ))
    return items


def _warehouse(db: Session, actor: WorkshopActor) -> list[dict]:
    items = []
    negative = tools.negative_balances(db, actor.tenant_id)
    if negative:
        part, location, quantity = negative[0]
        items.append(_item(
            "negative", "high", f"{_plural(len(negative), 'saldo är negativt', 'saldon är negativa')}",
            f"Kontrollinventera. Störst: {part.article_number} {part.name} {number(quantity)} {part.unit} "
            f"på {location.name}.",
            "Vilka artiklar har negativt saldo och behöver kontrollinventeras?", tools.part_source(part),
        ))
    low = tools.below_minimum(db, actor.tenant_id)
    if low:
        part, quantity = low[0]
        items.append(_item(
            "below_min", "normal", f"{_plural(len(low), 'artikel', 'artiklar')} under miniminivå",
            f"Till exempel {part.article_number} {part.name}: {number(quantity)} av minst "
            f"{number(part.min_level)} {part.unit}.",
            "Vad behöver beställas?", tools.part_source(part),
        ))
    lots = tools.expiring_lots(db, actor.tenant_id)
    expired = [item for item in lots if item[1].best_before < tools.today()]
    soon = [item for item in lots if item[1].best_before >= tools.today()]
    if expired:
        part, lot, _ = expired[0]
        items.append(_item(
            "expired", "high", f"{_plural(len(expired), 'parti har', 'partier har')} gått ut",
            f"Kassera eller kontrollera. Först: {part.name}, parti {lot.number}, bäst före "
            f"{lot.best_before.isoformat()}.",
            "Vilka partier har gått ut och hur många finns kvar?", tools.part_source(part),
        ))
    if soon:
        part, lot, _ = soon[0]
        items.append(_item(
            "expiring", "normal", f"{_plural(len(soon), 'parti går', 'partier går')} snart ut",
            f"Först: {part.name}, parti {lot.number}, bäst före {lot.best_before.isoformat()}.",
            "Vilka partier går snart ut?", tools.part_source(part),
        ))
    return items


def _technician(db: Session, actor: WorkshopActor) -> list[dict]:
    items = []
    running = db.scalar(
        select(WorkOrderDB)
        .join(WorkSessionDB, WorkSessionDB.work_order_id == WorkOrderDB.id)
        .where(WorkSessionDB.tenant_id == actor.tenant_id, WorkSessionDB.user_id == actor.user_id,
               WorkSessionDB.started_at.is_not(None), WorkSessionDB.ended_at.is_(None))
    )
    if running is not None:
        started = running.timer_started_at or now()
        minutes = max(0, int((now() - started).total_seconds() // 60))
        items.append(_item(
            "clock", "high", f"Klockan går på order {running.order_number}",
            f"Startad för {minutes} min sedan. Pausa eller klarmarkera när du är klar.",
            "Vad återstår på jobbet jag har igång?", tools.order_source(running),
        ))
    mine = list(db.scalars(
        select(WorkOrderDB)
        .where(WorkOrderDB.tenant_id == actor.tenant_id, WorkOrderDB.assigned_to == actor.user_id,
               WorkOrderDB.status.not_in(CLOSED_STATUSES),
               or_(WorkOrderDB.planned_date.is_(None), WorkOrderDB.planned_date <= today()))
        .order_by(WorkOrderDB.planned_date.asc().nulls_last(), WorkOrderDB.order_number)
    ))
    if mine:
        items.append(_item(
            "today", "normal", f"{_plural(len(mine), 'jobb', 'jobb')} för dig idag",
            ", ".join(f"{o.order_number} {o.description or ''}".strip() for o in mine[:4]) + ".",
            "Vad ska jag ta tag i först idag?", tools.order_source(mine[0]),
        ))
    van = tools.van_of(db, actor)
    if van is not None:
        short = tools.van_shortages(db, actor.tenant_id, van)
        if short:
            part, quantity = short[0]
            items.append(_item(
                "van", "normal", f"{_plural(len(short), 'artikel', 'artiklar')} slut i {van.name}",
                f"Till exempel {part.article_number} {part.name}: {number(quantity)} {part.unit}. Fyll på från lagret.",
                "Vad saknas i min servicebil?", tools.part_source(part),
            ))
    return items


def briefing(db: Session, actor: WorkshopActor) -> dict:
    """The role's most important items, most urgent first."""
    items: list[dict] = []
    if tools.sees_finance(actor):
        items += _office(db, actor)
    if has_permission(actor.role, Permission.MANAGE_PARTS) or has_permission(actor.role, Permission.COUNT_STOCK):
        items += _warehouse(db, actor)
    if has_permission(actor.role, Permission.WORK_ON_JOBS):
        items += _technician(db, actor)
    items.sort(key=lambda item: SEVERITY_ORDER[item["severity"]])
    if not items:
        items.append(_item("calm", "info", "Inget brådskande just nu",
                           "Inga försenade jobb, negativa saldon eller väntande granskningar.",
                           "Vad ska jag ta tag i först idag?"))
    items = items[:MAX_ITEMS]
    for item in items:
        if item["source"] is not None:
            item["source"] = item["source"].as_dict(actor.role)
    generated: datetime = now()
    return {"generated_at": generated, "items": items}


def as_text(result: dict) -> str:
    return "\n".join(f"- {item['title']}: {item['detail']}" for item in result["items"])
