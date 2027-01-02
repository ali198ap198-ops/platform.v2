"""Kontroll av underlag: what was used on a job against the invoice basis.

What was used is withdrawn minus returned. What is on the basis is what the
receiver has, when the office has entered what the other system shows, else
Havra's own basis. What is missing is the difference, less what somebody has
decided about it. A person decides, here: to bill it in a supplement, that it
is already included, or that it is not to be billed. The stock, Havra's own
basis and a sent invoice are never changed.

The deviation that follows it is an ordinary one (Avvikelser), written in the
same transaction, so the list and the order say the same.
"""

import hashlib
import json
import uuid

from collections import defaultdict
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.workshop import backorders, billing, templates_service
from app.workshop.addons import schemas
from app.workshop.addons.models import AddonBasisDecisionDB, AddonBasisDocumentDB, AddonBasisDocumentLineDB, AddonQuestionDB
from app.workshop.addons.shared import UNIT_WORDS, ZERO, comma, convert, exact, forbidden, guarded, invalid, log, named, people, quantity
from app.workshop.common import INTERNAL_ORDER_NUMBERS, check_may_work_on, check_quantity, commit, conflict, get_work_order, is_office, not_found, now
from app.workshop.dependencies import WorkshopActor
from app.workshop.deviations import materials, records
from app.workshop.deviations.kinds import Finding, score
from app.workshop.models import (
    DeviationDB,
    EconomyInvoiceDB,
    IntegrationRunDB,
    IntegrationRunOrderDB,
    MachineDB,
    PartDB,
    PartReturnDB,
    PartWithdrawalDB,
    StockLocationDB,
    WorkOrderDB,
)
from app.workshop.work_order_service import priced_basis


CHANGED = "What you saw has changed. Look at the order again."
ORDER_OPEN = "The work order is open. Add the material there instead."
NOT_MISSING = "That is more than what is missing on the basis"
UNIT_UNKNOWN = "The units cannot be compared without a conversion factor"
NO_PRICE = "The part has no price on the order. Set a price first."
KNOWN_REFERENCE = "The document is already registered"
ALREADY_UNDONE = "The decision is already undone"
ALREADY_ANSWERED = "The question is already answered"
NOT_YOUR_QUESTION = "The question is for another technician"
INTERNAL = "Internal orders are never invoiced"
LISTED_TWICE = "The same part is listed twice"

CLOSED = ("completed", "invoiced")


def _key(order_id: uuid.UUID, part_id: uuid.UUID) -> str:
    # "manual:" is what people report: the search for deviations leaves it alone.
    return f"manual:basis:{order_id}:{part_id}"


def _unit(unit: str) -> str:
    return UNIT_WORDS.get(unit, unit)


def _documents(db: Session, tenant_id: uuid.UUID, order_id: uuid.UUID) -> tuple[list[AddonBasisDocumentDB], dict]:
    rows = list(db.scalars(select(AddonBasisDocumentDB).where(
        AddonBasisDocumentDB.tenant_id == tenant_id, AddonBasisDocumentDB.work_order_id == order_id)
        .order_by(AddonBasisDocumentDB.created_at)))
    lines = defaultdict(list)
    for line in db.scalars(select(AddonBasisDocumentLineDB).where(
            AddonBasisDocumentLineDB.tenant_id == tenant_id, AddonBasisDocumentLineDB.document_id.in_([row.id for row in rows]))):
        lines[line.document_id].append(line)
    return rows, lines


def _decisions(db: Session, tenant_id: uuid.UUID, order_id: uuid.UUID) -> list[AddonBasisDecisionDB]:
    return list(db.scalars(select(AddonBasisDecisionDB).where(
        AddonBasisDecisionDB.tenant_id == tenant_id, AddonBasisDecisionDB.work_order_id == order_id)
        .order_by(AddonBasisDecisionDB.created_at.desc())))


def _questions(db: Session, where: list) -> list[dict]:
    rows = list(db.scalars(select(AddonQuestionDB).where(*where).order_by(AddonQuestionDB.asked_at.desc())))
    if not rows:
        return []
    tenant_id = rows[0].tenant_id
    parts = named(db, PartDB, tenant_id, (row.part_id for row in rows))
    orders = named(db, WorkOrderDB, tenant_id, (row.work_order_id for row in rows))
    names = people(db, (user for row in rows for user in (row.asked_by, row.asked_to, row.answered_by)))
    return [{"id": row.id, "work_order_id": row.work_order_id, "order_number": orders[row.work_order_id].order_number,
             "part_id": row.part_id, "part_name": parts[row.part_id].name if row.part_id else None,
             "unit": parts[row.part_id].unit if row.part_id else None, "question": row.question,
             "asked_by": names.get(row.asked_by), "asked_to": names.get(row.asked_to), "asked_at": row.asked_at,
             "answer": row.answer, "quantity": quantity(row.quantity), "comment": row.comment,
             "answered_by": names.get(row.answered_by), "answered_at": row.answered_at} for row in rows]


def _lines(db: Session, order: WorkOrderDB, basis: dict) -> tuple[list[dict], str]:
    """Every article on the order or on the basis, and what the comparison
    was made with."""
    tenant_id = order.tenant_id
    taken, returned, sources = defaultdict(lambda: ZERO), defaultdict(lambda: ZERO), defaultdict(list)
    moves = [(kind, row) for kind, model in (("withdrawal", PartWithdrawalDB), ("return", PartReturnDB))
             for row in db.scalars(select(model).where(model.tenant_id == tenant_id, model.work_order_id == order.id)
                                   .order_by(model.created_at))]
    places = named(db, StockLocationDB, tenant_id, (row.location_id for _, row in moves))
    names = people(db, (row.user_id for _, row in moves))
    for kind, row in moves:
        (taken if kind == "withdrawal" else returned)[row.part_id] += row.quantity
        sources[row.part_id].append({"kind": kind, "id": row.id, "quantity": quantity(row.quantity), "created_at": row.created_at,
                                     "user_name": names.get(row.user_id), "location_name": places[row.location_id].name})

    documents, document_lines = _documents(db, tenant_id, order.id)
    valid = [row for row in documents if row.withdrawn_at is None]
    # What is invoiced is what counts once there is an invoice; a credit is
    # money given back on purpose, and says nothing about the goods.
    counted = [row for row in valid if row.kind == "invoice"] or [row for row in valid if row.kind == "received"]
    listed = defaultdict(list)
    for document in counted:
        for line in document_lines[document.id]:
            listed[line.part_id].append((document, line))
    own = {line["ref_id"]: line for line in basis["lines"] if line["kind"] == "part"}
    decided = defaultdict(lambda: defaultdict(lambda: ZERO))
    for row in _decisions(db, tenant_id, order.id):
        if row.reversed_at is None:
            decided[row.part_id][row.kind] += row.quantity

    found = []
    parts = named(db, PartDB, tenant_id, {*taken, *listed, *own, *decided})
    for part in sorted(parts.values(), key=lambda each: each.name.lower()):
        unknown, on_basis = None, ZERO
        if counted:
            for document, line in listed[part.id]:
                converted = convert(line.quantity, line.unit, part.unit)
                if converted is None:
                    unknown = line.unit
                else:
                    on_basis += converted
                sources[part.id].append({"kind": "document", "id": document.id, "quantity": quantity(line.quantity), "unit": line.unit,
                                         "converted": quantity(converted), "reference": f"{document.system} {document.reference}",
                                         "created_at": document.created_at})
        elif part.id in own:
            on_basis = own[part.id]["quantity"]
            sources[part.id].append({"kind": "basis", "id": order.id, "quantity": quantity(on_basis), "reference": "Havras underlag"})
        used, mine = taken[part.id] - returned[part.id], decided[part.id]
        decisions = mine["supplement"] + mine["included"] + mine["rejected"]
        missing = None if unknown else used - on_basis - decisions
        unit, word = part.unit, _unit(part.unit)
        sums = f"{comma(taken[part.id])} {unit} uttaget − {comma(returned[part.id])} {unit} återlämnat"
        if unknown:
            summary = f"Kan inte jämföras: underlaget anger {unknown}, artikeln räknas i {unit}. Omräkningsfaktor saknas."
            calculation = f"{sums}, underlaget i {unknown}"
        else:
            calculation = f"{sums} − {comma(on_basis)} {unit} på underlaget"
            for kind, text in (("supplement", "kompletterat"), ("included", "markerat som inkluderat"), ("rejected", "ska inte debiteras")):
                if mine[kind]:
                    calculation += f" − {comma(mine[kind])} {unit} {text}"
            calculation += f" = {comma(missing)} {unit}"
            summary = (f"{comma(missing)} {word} saknas på underlaget" if missing > 0
                       else f"{comma(-missing)} {word} mer på underlaget än vad som använts" if missing < 0 else "Underlaget stämmer")
        found.append({
            "part_id": part.id, "article_number": part.article_number, "part_name": part.name, "unit": unit,
            "taken": quantity(taken[part.id]), "returned": quantity(returned[part.id]), "used": quantity(used),
            "on_basis": quantity(on_basis), "supplemented": quantity(mine["supplement"]), "included": quantity(mine["included"]),
            "rejected": quantity(mine["rejected"]),
            "covered": quantity(on_basis + mine["supplement"] + mine["included"]), "missing": quantity(missing),
            "unknown_unit": unknown, "summary": summary, "calculation": calculation, "sources": sources[part.id],
        })
    return found, "documents" if counted else "havra"


def _version(lines: list[dict], order: WorkOrderDB) -> str:
    """Changes as soon as anything the decision rests on does."""
    seen = [order.status, [[str(line["part_id"]), line["calculation"], [str(each["id"]) for each in line["sources"]]] for line in lines]]
    return hashlib.sha256(json.dumps(seen).encode()).hexdigest()[:32]


def _follow(db: Session, order: WorkOrderDB, lines: list[dict], user_id: uuid.UUID) -> dict[uuid.UUID, DeviationDB]:
    """Keep the deviations in step with what is missing now. One that
    somebody has settled in Avvikelser stays so until the numbers change."""
    known = {row.key: row for row in db.scalars(select(DeviationDB).where(
        DeviationDB.tenant_id == order.tenant_id, DeviationDB.work_order_id == order.id, DeviationDB.key.startswith("manual:basis:")))}
    at, found = now(), {}
    for line in lines:
        key = _key(order.id, line["part_id"])
        row = known.get(key)
        open_now = line["missing"] is None or line["missing"] != 0
        if row is None and not open_now:
            continue
        signature = f"{line['missing']}|{line['calculation']}"[:200]
        description = f"{line['summary']}: {line['part_name']}. {line['calculation']}."
        if row is None:
            severity, reasons = score(Finding("unbilled_material", key, description, quantity=line["missing"]), at, 1, at)
            row = DeviationDB(
                id=uuid.uuid4(), tenant_id=order.tenant_id, key=key, kind="unbilled_material", signature=signature,
                title="Material saknas på underlaget", description=description, severity=severity, reasons=reasons, status="open",
                part_id=line["part_id"], work_order_id=order.id, machine_id=order.machine_id, quantity=line["missing"],
                sources=[], causes=["Underlaget skickades innan allt material var registrerat.", "Raden ändrades hos mottagaren."],
                action="Öppna Tillägg, Kontroll av underlag, och komplettera eller förklara skillnaden.",
                created_by=user_id, detected_at=at)
            db.add(row)
            db.flush()
            records.event(db, row, "found", user_id)
        elif row.signature != signature:
            row.signature, row.description, row.quantity = signature, description, line["missing"]
            if open_now and row.status not in records.ACTIVE:
                row.status, row.decision, row.decided_at, row.decided_by = "open", None, None, None
                records.event(db, row, "reopened", user_id, description)
            elif open_now:
                records.event(db, row, "changed", user_id)
            elif row.status in records.ACTIVE:
                row.status = "dismissed" if line["rejected"] and not line["supplemented"] and not line["included"] else "resolved"
                row.decided_at, row.decided_by = at, user_id
                records.event(db, row, row.status, user_id, line["calculation"])
        found[line["part_id"]] = row
    return found


def _steps(db: Session, order: WorkOrderDB, documents: list[AddonBasisDocumentDB], supplements: Decimal) -> list[dict]:
    """The order's way through the economy: approved, exported, received,
    invoiced, credited. What is not known is said, never assumed."""
    bases = billing.bases_of(db, order.tenant_id, order.id)
    current = billing.basis_of(db, order.tenant_id, order.id)
    names = people(db, [order.approved_by, *(each.created_by for each in bases), *(each.created_by for each in documents)])
    steps = [{"step": "approved", "title": "Godkänt i Havra", "owner": "Havra", "done": order.approved_at is not None or current is not None,
              "at": order.approved_at, "by": names.get(order.approved_by),
              "details": [f"Underlag version {each.version}: {'faktura' if each.kind == 'invoice' else 'återtagen'}" for each in bases]}]
    runs = db.execute(select(IntegrationRunDB, IntegrationRunOrderDB.basis_id).join(
        IntegrationRunOrderDB, IntegrationRunOrderDB.run_id == IntegrationRunDB.id).where(
        IntegrationRunOrderDB.tenant_id == order.tenant_id, IntegrationRunOrderDB.work_order_id == order.id)
        .order_by(IntegrationRunDB.created_at)).all()
    drafts = list(db.scalars(select(EconomyInvoiceDB).where(
        EconomyInvoiceDB.tenant_id == order.tenant_id, EconomyInvoiceDB.basis_id.in_([each.id for each in bases])))) if bases else []
    steps.append({"step": "exported", "title": "Skickat", "owner": "Havra", "done": bool(runs or drafts),
                  "at": runs[-1][0].created_at if runs else drafts[-1].created_at if drafts else None, "by": None,
                  "details": [f"Fil {run.file_name} till {run.system}" for run, _ in runs]
                  + [f"Utkast i {each.system}: {DRAFT_TEXT.get(each.state, each.state)}" + (f", nr {each.number}" if each.number else "")
                     for each in drafts]})
    valid = [each for each in documents if each.withdrawn_at is None]
    for kind, title in (("received", "Mottaget underlag"), ("invoice", "Faktura"), ("credit", "Kredit")):
        rows = [each for each in valid if each.kind == kind]
        details = [f"{each.system} {each.reference}" + (f", {each.net_amount:.2f} kr".replace(".", ",") if each.net_amount is not None else "")
                   for each in rows]
        if kind == "credit" and rows:
            details.append("En kredit betyder inte att varan har återlämnats. En retur registreras för sig.")
        steps.append({"step": kind, "title": title, "owner": rows[-1].system if rows else "Ekonomisystemet", "done": bool(rows),
                      "at": rows[-1].created_at if rows else None, "by": names.get(rows[-1].created_by) if rows else None,
                      "details": details, "optional": kind == "credit"})
    unknown = [each for each in drafts if each.state in ("sending", "uncertain")]
    if unknown:
        steps[1]["warning"] = ("Svaret från mottagaren uteblev. Kontrollera i ekonomisystemet om utkastet finns innan något skickas igen, "
                               "och registrera det som ett mottaget underlag.")
    if supplements:
        steps[0]["details"].append(f"Kompletteringsunderlag {supplements:.2f} kr".replace(".", ","))
    return steps


DRAFT_TEXT = {"sending": "skickas", "uncertain": "okänt utfall", "draft": "utkast", "booked": "bokförd", "paid": "betald", "cancelled": "makulerad"}


def _shown(db: Session, order: WorkOrderDB, actor: WorkshopActor) -> dict:
    """The control as it is now. Writes the deviations; the caller commits."""
    lines, compared = _lines(db, order, priced_basis(db, order.tenant_id, order))
    follow = _follow(db, order, lines, actor.user_id) if order.order_number not in INTERNAL_ORDER_NUMBERS else {}
    for line in lines:
        row = follow.get(line["part_id"])
        line["deviation"] = {"id": row.id, "status": row.status} if row else None
    documents, document_lines = _documents(db, order.tenant_id, order.id)
    decisions = _decisions(db, order.tenant_id, order.id)
    parts = named(db, PartDB, order.tenant_id, [*(each.part_id for each in decisions),
                                               *(line.part_id for rows in document_lines.values() for line in rows)])
    names = people(db, (user for row in decisions for user in (row.created_by, row.reversed_by)))
    machine, customer = billing.machine_and_customer(db, order.tenant_id, order)
    total = sum((row.amount for row in decisions if row.kind == "supplement" and row.reversed_at is None), Decimal("0.00"))
    hints = materials.missing(db, order.tenant_id, [order])[order.id] if order.order_number not in INTERNAL_ORDER_NUMBERS else []
    listed = records.of_order(db, order.tenant_id, order.id)
    return exact({
        "work_order_id": order.id, "order_number": order.order_number, "order_status": order.status,
        "machine": billing.describe_machine(machine) if isinstance(machine, MachineDB) else None,
        "customer_name": customer.name if customer else None,
        "locked": order.status == "invoiced" or any(row.kind == "invoice" and row.withdrawn_at is None for row in documents),
        "may_decide": order.status in CLOSED, "compared_with": compared, "version": _version(lines, order), "materials": lines,
        "decisions": [{
            "id": row.id, "part_id": row.part_id, "part_name": parts[row.part_id].name, "article_number": parts[row.part_id].article_number,
            "kind": row.kind, "quantity": quantity(row.quantity), "unit": row.unit, "unit_price": row.unit_price,
            "discount_percent": row.discount_percent, "vat_percent": row.vat_percent, "amount": row.amount, "separate": row.separate,
            "sources": row.sources, "calculation": row.calculation, "reason": row.reason, "created_by": names.get(row.created_by),
            "created_at": row.created_at, "reversed_at": row.reversed_at, "reversed_by": names.get(row.reversed_by),
            "reversed_reason": row.reversed_reason} for row in decisions],
        "supplement_total": total,
        "documents": [{
            "id": row.id, "kind": row.kind, "system": row.system, "reference": row.reference, "document_date": row.document_date,
            "net_amount": row.net_amount, "note": row.note, "created_at": row.created_at, "withdrawn_at": row.withdrawn_at,
            "withdrawn_reason": row.withdrawn_reason,
            "lines": [{"part_id": line.part_id, "part_name": parts[line.part_id].name, "quantity": quantity(line.quantity), "unit": line.unit}
                      for line in document_lines[row.id]]} for row in documents],
        "questions": _questions(db, [AddonQuestionDB.tenant_id == order.tenant_id, AddonQuestionDB.work_order_id == order.id]),
        # Only the text says so: the technician is asked, nothing is booked.
        "text_hints": [{"text": each.description, "part_id": each.part_id, "quantity": quantity(each.quantity),
                        "deviation_id": listed[each.key].id if each.key in listed else None}
                       for each in hints if not materials.only_history(each)],
        "steps": _steps(db, order, documents, total),
    })


def _changing(db: Session, actor: WorkshopActor, order_id: uuid.UUID) -> WorkOrderDB:
    # The same order of locks as in Avvikelser: the deviations, then the order.
    records.lock(db, actor.tenant_id)
    order = get_work_order(db, actor.tenant_id, order_id, lock=True)
    if order.order_number in INTERNAL_ORDER_NUMBERS:
        raise conflict(INTERNAL)
    return order


def _finish(db: Session, order: WorkOrderDB, actor: WorkshopActor, **constraint) -> dict:
    db.flush()
    shown = _shown(db, order, actor)
    commit(db, **constraint)
    return shown


@guarded
def control(db: Session, actor: WorkshopActor, order_id: uuid.UUID) -> dict:
    records.lock(db, actor.tenant_id)
    return _finish(db, get_work_order(db, actor.tenant_id, order_id), actor)


def listed(db: Session, actor: WorkshopActor) -> list[dict]:
    """Finished orders, and every order the office has entered a document
    for, with what does not add up first."""
    documented = select(AddonBasisDocumentDB.work_order_id).where(AddonBasisDocumentDB.tenant_id == actor.tenant_id)
    orders = list(db.scalars(select(WorkOrderDB).where(
        WorkOrderDB.tenant_id == actor.tenant_id, WorkOrderDB.order_number.not_in(INTERNAL_ORDER_NUMBERS),
        (WorkOrderDB.status.in_(CLOSED)) | (WorkOrderDB.id.in_(documented)))
        .order_by(WorkOrderDB.completed_at.desc().nulls_last()).limit(200)))
    waiting = defaultdict(int)
    for order_id in db.scalars(select(AddonQuestionDB.work_order_id).where(
            AddonQuestionDB.tenant_id == actor.tenant_id, AddonQuestionDB.answer.is_(None))):
        waiting[order_id] += 1
    rows = []
    for order in orders:
        lines, compared = _lines(db, order, priced_basis(db, actor.tenant_id, order))
        differs = [line for line in lines if line["missing"] is None or line["missing"] != 0]
        rows.append({"work_order_id": order.id, "order_number": order.order_number, "order_status": order.status,
                     "description": order.description, "completed_at": order.completed_at, "compared_with": compared,
                     "differences": [f"{line['part_name']}: {line['summary']}" for line in differs], "open_questions": waiting[order.id]})
    return sorted(rows, key=lambda row: (not row["differences"], not row["open_questions"]))


def material_check(db: Session, actor: WorkshopActor, order_id: uuid.UUID) -> dict:
    """Three questions before a job is handed over or invoiced, each with
    its source: what has not been delivered, what was taken but is not on the
    basis, and what the text says was used. Registering what was used and
    billing it are two things: with a fixed price the first is enough."""
    order = get_work_order(db, actor.tenant_id, order_id)
    check_may_work_on(order, actor.user_id, actor.role)
    waiting = [{"part_id": each["part_id"], "article_number": each["article_number"], "part_name": each["name"], "unit": each["unit"],
                "quantity": quantity(each["quantity"] - each["received_quantity"]), "status": each["status"],
                "source": "Restorder på jobbet"} for each in backorders.listed(db, actor.tenant_id, order)
               if each["status"] != "cancelled" and each["quantity"] > each["received_quantity"]]
    lines, compared = _lines(db, order, priced_basis(db, actor.tenant_id, order))
    uncovered = [{key: line[key] for key in ("part_id", "article_number", "part_name", "unit", "missing", "summary", "calculation", "sources")}
                 for line in lines if line["missing"] is None or line["missing"] != 0]
    known = records.of_order(db, actor.tenant_id, order.id)
    text = [{"kind": each.kind, "text": each.description, "part_id": each.part_id, "quantity": quantity(each.quantity),
             "deviation_id": known[each.key].id if each.key in known else None}
            for each in materials.missing(db, actor.tenant_id, [order])[order.id] if not materials.only_history(each)] \
        if order.order_number not in INTERNAL_ORDER_NUMBERS else []
    template = templates_service.of_order(db, order)["template"]
    billing_rule = template.billing if template is not None else None
    return exact({"work_order_id": order.id, "order_number": order.order_number, "order_status": order.status,
                  "not_delivered": waiting, "not_on_basis": uncovered, "compared_with": compared, "text_suggests": text,
                  "billing": billing_rule, "fixed_price": billing_rule == "fixed_price"})


@guarded
def add_document(db: Session, actor: WorkshopActor, order_id: uuid.UUID, data: schemas.BasisDocument) -> dict:
    order = _changing(db, actor, order_id)
    ids = [line.part_id for line in data.lines]
    if len(set(ids)) != len(ids):
        raise invalid(LISTED_TWICE)
    if set(named(db, PartDB, actor.tenant_id, ids)) != set(ids):
        raise not_found("Part")
    if db.scalar(select(AddonBasisDocumentDB.id).where(
            AddonBasisDocumentDB.tenant_id == actor.tenant_id, AddonBasisDocumentDB.system == data.system,
            AddonBasisDocumentDB.kind == data.kind, AddonBasisDocumentDB.reference == data.reference)):
        raise conflict(KNOWN_REFERENCE)
    document = AddonBasisDocumentDB(id=uuid.uuid4(), tenant_id=actor.tenant_id, work_order_id=order.id, created_by=actor.user_id,
                                    **data.model_dump(exclude={"lines"}))
    db.add(document)
    db.flush()
    db.add_all(AddonBasisDocumentLineDB(tenant_id=actor.tenant_id, document_id=document.id, **line.model_dump()) for line in data.lines)
    log(db, actor, "basis_document", "work_order", order.id, order_number=order.order_number, reference=f"{data.system} {data.reference}")
    return _finish(db, order, actor, unique_constraint="uq_addon_basis_documents_reference", duplicate_detail=KNOWN_REFERENCE)


@guarded
def withdraw_document(db: Session, actor: WorkshopActor, order_id: uuid.UUID, document_id: uuid.UUID, reason: str) -> dict:
    order = _changing(db, actor, order_id)
    document = db.scalar(select(AddonBasisDocumentDB).where(
        AddonBasisDocumentDB.id == document_id, AddonBasisDocumentDB.tenant_id == actor.tenant_id,
        AddonBasisDocumentDB.work_order_id == order.id))
    if document is None:
        raise not_found("Document")
    if document.withdrawn_at is not None:
        raise conflict(ALREADY_UNDONE)
    document.withdrawn_at, document.withdrawn_by, document.withdrawn_reason = now(), actor.user_id, reason
    log(db, actor, "basis_document_withdrawn", "work_order", order.id, order_number=order.order_number, reason=reason,
        reference=f"{document.system} {document.reference}")
    return _finish(db, order, actor)


@guarded
def decide(db: Session, actor: WorkshopActor, order_id: uuid.UUID, data: schemas.BasisDecision) -> dict:
    order = _changing(db, actor, order_id)
    basis = priced_basis(db, actor.tenant_id, order)
    lines, _ = _lines(db, order, basis)
    line = next((each for each in lines if each["part_id"] == data.part_id), None)
    if line is None:
        raise not_found("Part")
    if data.version != _version(lines, order):
        raise conflict(CHANGED)
    if order.status not in CLOSED:
        raise conflict(ORDER_OPEN)
    if line["missing"] is None:
        raise conflict(UNIT_UNKNOWN)
    part = db.get(PartDB, data.part_id)
    check_quantity(part, data.quantity)
    if data.quantity > line["missing"]:
        raise conflict(NOT_MISSING)
    priced = {}
    if data.kind == "supplement":
        # The price and discount the customer got on the order's own row.
        own = next((each for each in basis["lines"] if each["ref_id"] == part.id), None)
        price = own["unit_price"] if own else billing.part_prices(db, actor.tenant_id, order.id).get(part.id, part.unit_price)
        discount = own["discount_percent"] if own else basis["parts_discount_percent"]
        # Priced at 0 kr on purpose, or not priced: either way nothing to bill.
        if not price:
            raise conflict(NO_PRICE)
        priced = {"unit_price": price, "discount_percent": discount, "vat_percent": basis["vat_percent"],
                  "amount": billing.discounted(price * data.quantity, discount)}
    documents, _ = _documents(db, actor.tenant_id, order.id)
    row = AddonBasisDecisionDB(
        id=uuid.uuid4(), tenant_id=actor.tenant_id, work_order_id=order.id, part_id=part.id, kind=data.kind, quantity=data.quantity,
        unit=part.unit, **priced,
        separate=order.status == "invoiced" or any(each.kind == "invoice" and each.withdrawn_at is None for each in documents),
        sources=[{"kind": each["kind"], "id": str(each["id"]), "quantity": str(each["quantity"])} for each in line["sources"]],
        calculation=line["calculation"], reason=data.reason, created_by=actor.user_id)
    db.add(row)
    log(db, actor, f"basis_{data.kind}", "work_order", order.id, order_number=order.order_number, part=part.name,
        quantity=data.quantity, unit=part.unit, amount=row.amount, reason=data.reason)
    return _finish(db, order, actor)


@guarded
def reverse(db: Session, actor: WorkshopActor, order_id: uuid.UUID, decision_id: uuid.UUID, reason: str) -> dict:
    order = _changing(db, actor, order_id)
    row = db.scalar(select(AddonBasisDecisionDB).where(
        AddonBasisDecisionDB.id == decision_id, AddonBasisDecisionDB.tenant_id == actor.tenant_id,
        AddonBasisDecisionDB.work_order_id == order.id))
    if row is None:
        raise not_found("Decision")
    if row.reversed_at is not None:
        raise conflict(ALREADY_UNDONE)
    row.reversed_at, row.reversed_by, row.reversed_reason = now(), actor.user_id, reason
    log(db, actor, "basis_reversed", "work_order", order.id, order_number=order.order_number, quantity=row.quantity, unit=row.unit,
        reason=reason)
    return _finish(db, order, actor)


@guarded
def ask(db: Session, actor: WorkshopActor, order_id: uuid.UUID, data: schemas.Question) -> dict:
    order = _changing(db, actor, order_id)
    if data.part_id is not None and not named(db, PartDB, actor.tenant_id, [data.part_id]):
        raise not_found("Part")
    db.add(AddonQuestionDB(tenant_id=actor.tenant_id, work_order_id=order.id, part_id=data.part_id, question=data.question,
                           asked_to=order.completed_by or order.assigned_to, asked_by=actor.user_id))
    log(db, actor, "basis_question", "work_order", order.id, order_number=order.order_number)
    return _finish(db, order, actor)


def questions(db: Session, actor: WorkshopActor) -> list[dict]:
    """What the person has to answer: their own, and for the office all."""
    where = [AddonQuestionDB.tenant_id == actor.tenant_id, AddonQuestionDB.answer.is_(None)]
    if not is_office(actor.role):
        where.append((AddonQuestionDB.asked_to == actor.user_id) | AddonQuestionDB.asked_to.is_(None))
    return exact(_questions(db, where))


@guarded
def answer(db: Session, actor: WorkshopActor, question_id: uuid.UUID, data: schemas.Answer) -> dict:
    """What the technician says happened. Books and bills nothing."""
    row = db.scalar(select(AddonQuestionDB).where(
        AddonQuestionDB.id == question_id, AddonQuestionDB.tenant_id == actor.tenant_id).with_for_update())
    if row is None:
        raise not_found("Question")
    if not is_office(actor.role) and row.asked_to not in (None, actor.user_id):
        raise forbidden(NOT_YOUR_QUESTION)
    if row.answer is not None:
        raise conflict(ALREADY_ANSWERED)
    row.answer, row.quantity, row.comment = data.answer, data.quantity, data.comment
    row.answered_by, row.answered_at = actor.user_id, now()
    log(db, actor, "basis_answer", "work_order", row.work_order_id, answer=data.answer, quantity=data.quantity)
    db.flush()
    shown = exact(_questions(db, [AddonQuestionDB.tenant_id == actor.tenant_id, AddonQuestionDB.id == row.id])[0])
    commit(db)
    return shown
