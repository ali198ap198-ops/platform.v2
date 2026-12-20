"""Sending the documents of a work order by e-mail: the service report or
the invoice basis to the customer, the job sheet (arbetsorder) to the
technician, and a day's job sheets to every technician at once.

Every mail sent is in the audit log (work_order.emailed): which document,
to whom and by whom. The message text is not stored.
"""

import uuid

from datetime import date

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.audit.service import AuditAction, record
from app.security.models import UserDB
from app.security.permissions import Permission, has_permission
from app.workshop import documents, mail
from app.workshop.common import commit, get_work_order
from app.workshop.dependencies import WorkshopActor
from app.workshop.models import WorkOrderDB

# Who may send which document. The invoice basis has prices: only those
# who invoice. The service report: those who work on or plan jobs. The job
# sheet: those who plan.
DOCUMENTS = {
    "service_report": ("Servicerapport", documents.service_report,
                       (Permission.WORK_ON_JOBS, Permission.MANAGE_WORK_ORDERS)),
    "invoice_basis": ("Fakturaunderlag", documents.invoice_basis, (Permission.INVOICE,)),
    "job_sheet": ("Arbetsorder", documents.job_sheet, (Permission.MANAGE_WORK_ORDERS,)),
}

INTRO = {
    "service_report": "Här kommer servicerapporten för arbetet vi har utfört.",
    "invoice_basis": "Här kommer underlaget för fakturan. Fakturan skickas separat.",
    "job_sheet": "Här är arbetsordern. Öppna jobbet i appen när du är på plats.",
}


def _company(db: Session, tenant_id: uuid.UUID) -> tuple[str, dict]:
    name, details, _ = documents._seller(db, tenant_id)  # noqa: SLF001 (the same seller as on the PDF)
    return name, details


def _signature(name: str, details: dict) -> str:
    lines = [name] + [value for value in (details.get("phone"), details.get("email")) if value]
    return "\n".join(lines)


def _text(document: str, message: str | None, name: str, details: dict) -> str:
    parts = ["Hej!", message.strip() if message and message.strip() else INTRO[document],
             "Med vänliga hälsningar", _signature(name, details)]
    return "\n\n".join(parts)


def email_document(db: Session, actor: WorkshopActor, work_order_id: uuid.UUID, document: str,
                   to: list[str], message: str | None) -> dict:
    title, make, needs = DOCUMENTS[document]
    if not any(has_permission(actor.role, permission) for permission in needs):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not allowed to send this document")
    order = get_work_order(db, actor.tenant_id, work_order_id)
    pdf, file_name = make(db, actor.tenant_id, work_order_id)
    name, details = _company(db, actor.tenant_id)
    recipients = list(dict.fromkeys(address.strip().lower() for address in to))
    mail.send(mail.build(
        sender_name=name, reply_to=details.get("email"), to=recipients,
        subject=f"{title} {order.order_number} från {name}",
        text=_text(document, message, name, details), attachment=(pdf, file_name),
    ))
    record(db, AuditAction.WORK_ORDER_EMAILED, tenant_id=actor.tenant_id, actor_id=actor.user_id,
           entity_type="work_order", entity_id=order.id,
           details={"order_number": order.order_number, "document": document, "to": recipients})
    commit(db)
    return {"sent_to": recipients, "mode": mail.mode()}


def email_day_sheets(db: Session, actor: WorkshopActor, day: date) -> dict:
    """Every technician with jobs planned on `day` gets one mail with the
    job sheet of each. Jobs without a technician are counted, not sent."""
    orders = list(db.scalars(
        select(WorkOrderDB).where(
            WorkOrderDB.tenant_id == actor.tenant_id,
            WorkOrderDB.planned_date == day,
            WorkOrderDB.status.in_(("open", "in_progress", "paused")),
        ).order_by(WorkOrderDB.order_number)
    ))
    by_person: dict[uuid.UUID, list[WorkOrderDB]] = {}
    unassigned = 0
    for order in orders:
        if order.assigned_to is None:
            unassigned += 1
        else:
            by_person.setdefault(order.assigned_to, []).append(order)
    if not by_person:
        return {"sent": [], "unassigned": unassigned}

    people = dict(db.execute(
        select(UserDB.id, UserDB.email).where(UserDB.tenant_id == actor.tenant_id, UserDB.id.in_(list(by_person)))
    ).all())
    name, details = _company(db, actor.tenant_id)
    sent = []
    for person_id, jobs in by_person.items():
        address = people.get(person_id)
        if not address:
            continue
        message = mail.build(
            sender_name=name, reply_to=details.get("email"), to=[address],
            subject=f"Dina jobb {day.isoformat()} från {name}",
            text="\n\n".join([
                "Hej!",
                f"Här är arbetsordrarna för {day.isoformat()}: "
                + ", ".join(job.order_number for job in jobs) + ".",
                "Öppna jobben i appen när du är på plats.",
                "Med vänliga hälsningar", _signature(name, details),
            ]),
        )
        for job in jobs:
            pdf, file_name = documents.job_sheet(db, actor.tenant_id, job.id)
            message.add_attachment(pdf, maintype="application", subtype="pdf", filename=file_name)
        mail.send(message)
        for job in jobs:
            record(db, AuditAction.WORK_ORDER_EMAILED, tenant_id=actor.tenant_id, actor_id=actor.user_id,
                   entity_type="work_order", entity_id=job.id,
                   details={"order_number": job.order_number, "document": "job_sheet", "to": [address]})
        commit(db)
        sent.append({"user_id": person_id, "email": address, "orders": [job.order_number for job in jobs]})
    return {"sent": sent, "unassigned": unassigned}


def email_status() -> dict:
    """Whether the app can send e-mail; "log" means only written to the log
    (no mail server set up, not production)."""
    current = mail.mode()
    return {"enabled": current != "off", "mode": current}
