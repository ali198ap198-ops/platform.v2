"""Planeringstavla: the open work orders, what stops each one and when it
can start at the earliest.

Everything follows from what is already registered: planned material, stock
per place, backorders, delivery dates and who has the job. A date nobody has
given is said to be missing, never guessed."""

import uuid

from collections import defaultdict
from datetime import date, timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.security.models import UserDB
from app.security.permissions import Permission, has_permission
from app.workshop import backorders, billing
from app.workshop.addons.machine import facts
from app.workshop.addons.models import AddonTransitDB
from app.workshop.addons.shared import ZERO, comma, exact
from app.workshop.availability import reservations
from app.workshop.common import CLOSED_STATUSES, INTERNAL_ORDER_NUMBERS, now
from app.workshop.dependencies import WorkshopActor
from app.workshop.models import (
    CustomerDB,
    MachineDB,
    PartDB,
    PurchaseOrderDB,
    PurchaseOrderLineDB,
    StockBalanceDB,
    StockLocationDB,
    WorkOrderDB,
)


def _coming(db: Session, tenant_id: uuid.UUID) -> dict[uuid.UUID, list[list]]:
    """Part id -> [left, order number, expected date] of sent orders, those
    with a date first."""
    found = defaultdict(list)
    for part_id, left, number, expected in db.execute(
            select(PurchaseOrderLineDB.part_id, PurchaseOrderLineDB.quantity - PurchaseOrderLineDB.received_quantity,
                   PurchaseOrderDB.number, PurchaseOrderDB.expected_date)
            .join(PurchaseOrderDB, (PurchaseOrderDB.id == PurchaseOrderLineDB.purchase_order_id)
                  & (PurchaseOrderDB.tenant_id == PurchaseOrderLineDB.tenant_id))
            .where(PurchaseOrderLineDB.tenant_id == tenant_id, PurchaseOrderDB.status == "ordered",
                   PurchaseOrderLineDB.received_quantity < PurchaseOrderLineDB.quantity)
            .order_by(PurchaseOrderDB.expected_date.asc().nulls_last(), PurchaseOrderDB.number)):
        found[part_id].append([left, number, expected])
    return found


def _take(deliveries: list[list], wanted) -> tuple[bool, int | None, date | None]:
    """Whether the deliveries cover it, with which order the last of it
    comes, and when."""
    left, number, expected = wanted, None, None
    for delivery in deliveries:
        used = min(left, delivery[0])
        if used > 0:
            delivery[0] -= used
            left -= used
            number, expected = delivery[1], delivery[2]
    return left <= 0, number, expected


def board(db: Session, actor: WorkshopActor) -> dict:
    tenant_id, today = actor.tenant_id, billing.local_day(now())
    orders = {row.id: row for row in db.scalars(select(WorkOrderDB).where(
        WorkOrderDB.tenant_id == tenant_id, WorkOrderDB.status.not_in(CLOSED_STATUSES),
        WorkOrderDB.order_number.not_in(INTERNAL_ORDER_NUMBERS)))}
    parts = {row.id: row for row in db.scalars(select(PartDB).where(PartDB.tenant_id == tenant_id))}
    places = {row.id: row for row in db.scalars(select(StockLocationDB).where(StockLocationDB.tenant_id == tenant_id))}
    users = {row.id: row for row in db.scalars(select(UserDB).where(UserDB.tenant_id == tenant_id))}
    transit = db.get(AddonTransitDB, tenant_id)
    vans = {row.technician_id: row.id for row in places.values() if row.technician_id and row.archived_at is None}
    stock, per_place = defaultdict(lambda: ZERO), defaultdict(lambda: ZERO)
    for part_id, place, amount in db.execute(select(StockBalanceDB.part_id, StockBalanceDB.location_id, func.sum(StockBalanceDB.quantity))
                                             .where(StockBalanceDB.tenant_id == tenant_id)
                                             .group_by(StockBalanceDB.part_id, StockBalanceDB.location_id)):
        # What is on the way between two places is in neither.
        if amount > 0 and not (transit and place == transit.location_id):
            stock[part_id] += amount
            per_place[part_id, place] = amount
    coming = _coming(db, tenant_id)
    obstacles, actions = defaultdict(list), defaultdict(list)

    def stop(order_id, kind: str, text: str, ready: date | None, unknown: bool, href: str, action: str) -> None:
        obstacles[order_id].append({"kind": kind, "text": text, "ready": ready, "unknown": unknown, "href": href, "action": action})

    # The backorders first: their goods are promised.
    for order in orders.values():
        if not order.backorders:
            continue
        for line in backorders.listed(db, tenant_id, order):
            left = line["quantity"] - line["received_quantity"]
            if line["status"] in ("cancelled", "received"):
                continue
            _take(coming[line["part_id"]], left)
            what = f"{comma(left)} {line['unit']} {line['name']}"
            if line["status"] == "ordered" and line["expected_date"]:
                late = line["expected_date"] < today
                stop(order.id, "delivery", f"Väntar på {what}, leverans {line['expected_date'].isoformat()}" + (", försenad" if late else ""),
                     None if late else line["expected_date"], late, "/lager/inleverans", "Ta emot leveransen")
            elif line["status"] == "ordered":
                stop(order.id, "delivery", f"Väntar på {what}. Leveransdatum saknas på inköpsorder {line['purchase_order_number']}", None, True,
                     "/lager/inkop", "Ange leveransdatum")
            else:
                stop(order.id, "to_order", f"{what} är inte beställt", None, True, "/lager/inkop", "Beställ")
    # Then what is planned, the job planned first first.
    for part_id, lines in reservations(db, tenant_id).items():
        part = parts[part_id]
        for line in lines:
            order = orders.get(line["work_order_id"])
            if order is None:
                continue
            covered = min(stock[part_id], line["quantity"])
            stock[part_id] -= covered
            short = line["quantity"] - covered
            van = vans.get(order.assigned_to)
            if short > 0:
                enough, number, expected = _take(coming[part_id], short)
                what = f"{comma(short)} {part.unit} {part.name}"
                if enough and expected:
                    late = expected < today
                    stop(order.id, "shortage", f"Saknar {what}, kommer {expected.isoformat()} på inköpsorder {number}" + (", försenad" if late else ""),
                         None if late else expected, late, "/lager/inleverans", "Ta emot leveransen")
                elif enough:
                    stop(order.id, "shortage", f"Saknar {what}. Leveransdatum saknas på inköpsorder {number}", None, True, "/lager/inkop",
                         "Ange leveransdatum")
                else:
                    stop(order.id, "shortage", f"Saknar {what}, inte beställt", None, True, "/lager/inkop", "Beställ")
            if van and covered > 0:
                in_van = min(per_place[part_id, van], covered)
                per_place[part_id, van] -= in_van
                if covered > in_van:
                    actions[order.id].append({"text": f"Lasta {comma(covered - in_van)} {part.unit} {part.name} i {places[van].name}",
                                              "href": "/lager/pafyllning"})
    same_day = defaultdict(int)
    for order in orders.values():
        if order.assigned_to and order.planned_date:
            same_day[order.assigned_to, order.planned_date] += 1
    for order in orders.values():
        if order.assigned_to is None:
            stop(order.id, "staff", "Ingen tekniker är tilldelad", None, True, f"/arbetsordrar/{order.id}", "Tilldela")
        elif not users[order.assigned_to].is_active:
            stop(order.id, "staff", "Teknikern är inte längre aktiv", None, True, f"/arbetsordrar/{order.id}", "Tilldela en annan")
        elif order.planned_date and same_day[order.assigned_to, order.planned_date] > 1:
            actions[order.id].append({"text": f"Teknikern har {same_day[order.assigned_to, order.planned_date]} jobb samma dag", "href": "/schema"})

    known = facts(db, tenant_id)
    machines = {row.id: row for row in db.scalars(select(MachineDB).where(MachineDB.tenant_id == tenant_id))}
    customers = {row.id: row.name for row in db.scalars(select(CustomerDB).where(CustomerDB.tenant_id == tenant_id))}
    rows = []
    for order in orders.values():
        machine, found = machines.get(order.machine_id), obstacles[order.id]
        unknown = [each for each in found if each["unknown"]]
        earliest = None if unknown else max([today, *(each["ready"] for each in found if each["ready"])])
        planned = order.planned_date
        # Late: the day has passed, or the job cannot start by it.
        risk = ("late" if planned and planned < today else "risk" if planned and (unknown or (earliest and earliest > planned)) else None)
        rows.append({
            "id": order.id, "order_number": order.order_number, "status": order.status, "description": order.description, "priority": order.priority,
            "planned_date": planned, "assigned_to": order.assigned_to, "machine_number": machine.machine_number if machine else None,
            "model": machine.model if machine else None, "registration_number": machine.registration_number if machine else None,
            "serial_number": known[machine.id].serial_number if machine and machine.id in known else None,
            "customer_name": customers.get(machine.customer_id if machine else order.customer_id), "obstacles": found, "actions": actions[order.id],
            "earliest_start": earliest, "missing_facts": [each["text"] for each in unknown], "risk": risk,
        })
    rows.sort(key=lambda row: (row["planned_date"] is None, row["planned_date"] or today, row["order_number"]))
    return exact({
        "today": today, "tomorrow": today + timedelta(days=1), "jobs": rows,
        "technicians": [{"id": row.id, "name": billing.person_name(row.email)} for row in sorted(users.values(), key=lambda each: each.email)
                        if row.is_active and has_permission(row.role, Permission.WORK_ON_JOBS)],
    })
