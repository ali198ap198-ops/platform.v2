"""Imports from and exports to the ERP (Pyramid).

- Customers and parts are imported from the ERP's files. A file is checked
  as a whole first: one bad row and nothing is saved. A trial import
  checks and counts without saving. Empty cells never clear a value.
- Customers, parts and the invoice bases of invoiced orders are exported.
  An invoiced order is exported once; a new file for the same orders is
  made only on request (repeat_export).
- Every import and export is a run in integration_runs, with the file's
  name, size and SHA-256, the counts, every row error and every change.
  An export keeps its file.
"""

import hashlib
import re
import uuid

from collections import defaultdict
from datetime import date, datetime, time
from decimal import Decimal
from zoneinfo import ZoneInfo

from fastapi import HTTPException, status
from pydantic import TypeAdapter, ValidationError
from sqlalchemy import exists, func, select, text
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session

from app.audit.service import AuditAction, record
from app.core.config import settings
from app.workshop import billing
from app.workshop.common import CONCURRENCY_SQLSTATES, claim_all_codes, conflict, not_found, now, sqlstate
from app.workshop.integration.adapter import InvoiceRecord, RegisterEntity, adapter_for
from app.workshop.integration.fields import CUSTOMER_FIELDS, FIELDS, PART_FIELDS, STOCK_FIELDS, Field, by_name
from app.workshop.integration.files import MAX_FILE_BYTES, OutputFile, Problem, SourceRow
from app.workshop.integration.settings import IntegrationConfig, default_config
from app.workshop.integration.values import ValueProblem, read
from app.workshop.models import (
    CustomerDB,
    IntegrationRunDB,
    IntegrationRunOrderDB,
    IntegrationSettingsDB,
    InvoiceBasisDB,
    PartBarcodeDB,
    PartDB,
    PartNumberDB,
    StockBalanceDB,
    WorkOrderDB,
)
from app.workshop.schemas import ArticleNumber


SYSTEM = "pyramid"
# Row errors kept with a run; the summary counts them all.
MAX_PROBLEMS_KEPT = 500

SETTINGS_DO_NOT_FIT = "The integration settings no longer fit; open them and save them again"
FILE_TOO_LARGE = "The file is larger than 5 MB"
NO_START_DATE = "Set from which invoicing date orders are exported before the first export"
NOTHING_TO_EXPORT = "No invoiced orders are ready to export"
NOT_AN_INVOICE_EXPORT = "Only an export of invoice bases can be made again"
SAVED_CONCURRENTLY = "The settings were saved by someone else at the same time; try again"
CHANGED_DURING_IMPORT = "The data changed during the import; nothing was saved. Try again"

_ARTICLE_NUMBER = TypeAdapter(ArticleNumber)
_CUSTOMER_FIELDS = by_name(CUSTOMER_FIELDS)
_PART_FIELDS = by_name(PART_FIELDS)
_LINE_ARTICLE = {
    "labor": "labor_article", "travel_time": "travel_article",
    "callout": "callout_article", "mileage": "mileage_article",
}
_FILE_NAME_PARTS = {"customers": "kunder", "parts": "artiklar", "invoices": "fakturaunderlag"}


# -------------------------
# Settings
# -------------------------

def _settings_row(db: Session, tenant_id: uuid.UUID, lock: bool = False) -> IntegrationSettingsDB | None:
    query = select(IntegrationSettingsDB).where(IntegrationSettingsDB.tenant_id == tenant_id)
    return db.scalar(query.with_for_update() if lock else query)


def config_of(row: IntegrationSettingsDB | None) -> IntegrationConfig:
    if row is None:
        return default_config()
    try:
        return IntegrationConfig.model_validate(row.config)
    except ValidationError as error:
        raise conflict(SETTINGS_DO_NOT_FIT) from error


def get_settings(db: Session, tenant_id: uuid.UUID) -> dict:
    row = _settings_row(db, tenant_id)
    return {
        "configured": row is not None,
        "system": SYSTEM,
        "config": config_of(row),
        "export_invoices_from": row.export_invoices_from if row else None,
        "updated_at": row.updated_at if row else None,
        "updated_by": row.updated_by if row else None,
        "fields": {
            entity: [
                {"name": field.name, "kind": field.kind, "key": field.key, "required": field.required}
                for field in fields
            ]
            for entity, fields in FIELDS.items()
        },
    }


def save_settings(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID, config: IntegrationConfig,
                  export_invoices_from: date | None) -> dict:
    """Saves the settings; the audit log names every part that changed."""
    try:
        row = _settings_row(db, tenant_id, lock=True)
        new = config.model_dump(mode="json")
        if row is None:
            before, before_from = default_config().model_dump(mode="json"), None
            row = IntegrationSettingsDB(tenant_id=tenant_id, system=SYSTEM, config=new)
            db.add(row)
        else:
            before, before_from = row.config, row.export_invoices_from
        changed = sorted(key for key in new if new.get(key) != before.get(key))
        row.config = new
        row.export_invoices_from = export_invoices_from
        row.updated_at = now()
        row.updated_by = user_id
        details: dict = {"system": SYSTEM, "changed": changed}
        if before_from != export_invoices_from:
            details["export_invoices_from"] = {
                "from": before_from.isoformat() if before_from else None,
                "to": export_invoices_from.isoformat() if export_invoices_from else None,
            }
        record(db, AuditAction.INTEGRATION_SETTINGS_CHANGED, tenant_id=tenant_id, actor_id=user_id,
               entity_type="integration", entity_id=None, details=details)
        db.commit()
    except IntegrityError as error:
        db.rollback()
        raise conflict(SAVED_CONCURRENTLY) from error
    except Exception:
        db.rollback()
        raise
    return get_settings(db, tenant_id)


# -------------------------
# Runs
# -------------------------

def _file_name(name: str | None) -> str:
    """The uploaded file's name without any folder, at most 255 characters."""
    base = re.split(r"[\\/]", name or "")[-1].strip()
    return (base or "fil")[:255]


def _stamp() -> str:
    return datetime.now(ZoneInfo(settings.WORKSHOP_TIMEZONE)).strftime("%Y-%m-%d-%H%M")


def _logged(value):
    if isinstance(value, Decimal):
        return f"{value:.2f}"
    if isinstance(value, (date, datetime)):
        return value.isoformat()
    return value


def _new_run(tenant_id: uuid.UUID, user_id: uuid.UUID, direction: str, entity: str, file_format: str,
             file_name: str, content: bytes, *, dry_run: bool = False) -> IntegrationRunDB:
    return IntegrationRunDB(
        id=uuid.uuid4(), tenant_id=tenant_id, system=SYSTEM, direction=direction, entity=entity,
        file_format=file_format, dry_run=dry_run, status="succeeded", file_name=file_name,
        file_size=len(content), file_sha256=hashlib.sha256(content).hexdigest(),
        created_by=user_id, created_at=now(),
    )


def _fail(run: IntegrationRunDB, problems: list[Problem], summary: dict) -> None:
    run.status = "failed"
    run.errors = [problem.as_dict() for problem in problems[:MAX_PROBLEMS_KEPT]]
    run.summary = {**summary, "errors": len(problems)}


def _run(db: Session, tenant_id: uuid.UUID, run_id: uuid.UUID) -> IntegrationRunDB:
    run = db.scalar(select(IntegrationRunDB).where(
        IntegrationRunDB.id == run_id, IntegrationRunDB.tenant_id == tenant_id,
    ))
    if run is None:
        raise not_found("Run")
    return run


def list_runs(db: Session, tenant_id: uuid.UUID, limit: int, offset: int) -> list[IntegrationRunDB]:
    return list(db.scalars(
        select(IntegrationRunDB)
        .where(IntegrationRunDB.tenant_id == tenant_id)
        .order_by(IntegrationRunDB.created_at.desc(), IntegrationRunDB.id)
        .limit(limit).offset(offset)
    ))


def get_run(db: Session, tenant_id: uuid.UUID, run_id: uuid.UUID) -> IntegrationRunDB:
    return _run(db, tenant_id, run_id)


def run_file(db: Session, tenant_id: uuid.UUID, run_id: uuid.UUID) -> tuple[bytes, str, str]:
    run = _run(db, tenant_id, run_id)
    if run.content is None or run.media_type is None:
        raise not_found("File")
    return run.content, run.media_type, run.file_name


def run_order_numbers(db: Session, tenant_id: uuid.UUID, run_id: uuid.UUID) -> list[str]:
    return list(db.scalars(
        select(WorkOrderDB.order_number)
        .join(IntegrationRunOrderDB, (IntegrationRunOrderDB.work_order_id == WorkOrderDB.id)
              & (IntegrationRunOrderDB.tenant_id == WorkOrderDB.tenant_id))
        .where(IntegrationRunOrderDB.run_id == run_id, IntegrationRunOrderDB.tenant_id == tenant_id)
        .order_by(WorkOrderDB.order_number)
    ))


# -------------------------
# Import
# -------------------------

def _keys(db: Session, values: list[str]) -> dict[str, str]:
    """Each value as the database compares it: upper(btrim(value)), the
    expression of the computed key columns."""
    if not values:
        return {}
    rows = db.execute(
        text("SELECT value, upper(btrim(value)) FROM unnest(CAST(:values AS text[])) AS value"),
        {"values": values},
    ).all()
    return {value: key for value, key in rows}


def _convert(rows: list[SourceRow], fields: dict[str, Field], config: IntegrationConfig,
             columns: dict[str, str]) -> tuple[list[tuple[int, dict]], list[Problem]]:
    """Every row's values read; problems for those that cannot be read and
    for empty keys and required fields. `columns`: each field's column."""
    converted, problems = [], []
    for row in rows:
        values: dict = {}
        for name, text_value in row.values.items():
            field = fields[name]
            if text_value is None:
                if field.key or field.required:
                    problems.append(Problem("required", row=row.number, field=name, column=columns.get(name)))
                continue
            try:
                values[name] = read(field, text_value, config)
            except ValueProblem as problem:
                problems.append(Problem(problem.code, row=row.number, field=name, column=columns.get(name),
                                        value=text_value[:100]))
        converted.append((row.number, values))
    return converted, problems


def _change(current, new) -> dict | None:
    if current == new:
        return None
    return {"from": _logged(current), "to": _logged(new)}


def import_file(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID, entity: RegisterEntity,
                file_name: str | None, content: bytes, dry_run: bool) -> IntegrationRunDB:
    if len(content) > MAX_FILE_BYTES:
        raise HTTPException(status_code=status.HTTP_413_CONTENT_TOO_LARGE, detail=FILE_TOO_LARGE)
    config = config_of(_settings_row(db, tenant_id))
    adapter = adapter_for(config)
    run = _new_run(tenant_id, user_id, "import", entity, adapter.file_format, _file_name(file_name), content,
                   dry_run=dry_run)
    fields = _CUSTOMER_FIELDS if entity == "customers" else _PART_FIELDS
    mapping = config.customers if entity == "customers" else config.parts
    columns = {item.field: item.column for item in mapping.columns}

    parsed = adapter.read(entity, content)
    summary = {"rows": len(parsed.rows)}
    if parsed.problems:
        _fail(run, parsed.problems, summary)
        return _save_run(db, run)

    rows, problems = _convert(parsed.rows, fields, config, columns)
    try:
        if entity == "customers":
            plan = _plan_customers(db, tenant_id, rows, problems, lock=not dry_run)
        else:
            plan = _plan_parts(db, tenant_id, rows, problems, config, lock=not dry_run)
        if problems:
            db.rollback()
            _fail(run, sorted(problems, key=lambda item: (item.row or 0, item.field or "")), summary)
            return _save_run(db, run)

        counts = defaultdict(int)
        for change in plan:
            counts[change["action"]] += 1
        run.summary = {**summary, "created": counts["created"], "updated": counts["updated"],
                       "linked": counts["linked"], "unchanged": counts["unchanged"], "errors": 0}
        run.changes = [
            {key: value for key, value in change.items() if not key.startswith("_")}
            for change in plan if change["action"] != "unchanged"
        ]
        if dry_run:
            db.rollback()
            return _save_run(db, run)

        if entity == "customers":
            _apply_customers(db, tenant_id, user_id, run.id, plan)
        else:
            _apply_parts(db, tenant_id, user_id, run.id, plan, config)
        record(db, AuditAction.INTEGRATION_IMPORTED, tenant_id=tenant_id, actor_id=user_id,
               entity_type="integration_run", entity_id=run.id,
               details={"system": SYSTEM, "entity": entity, "file_name": run.file_name, **run.summary})
        db.add(run)
        db.commit()
        db.refresh(run)
        return run
    except (IntegrityError, OperationalError) as error:
        db.rollback()
        if isinstance(error, OperationalError) and sqlstate(error) not in CONCURRENCY_SQLSTATES:
            raise
        run.changes = []
        _fail(run, [Problem("changed_during_import")], summary)
        _save_run(db, run)
        raise conflict(CHANGED_DURING_IMPORT) from error
    except Exception:
        db.rollback()
        raise


def _save_run(db: Session, run: IntegrationRunDB) -> IntegrationRunDB:
    try:
        db.add(run)
        db.commit()
    except Exception:
        db.rollback()
        raise
    db.refresh(run)
    return run


# Customers

def _plan_customers(db: Session, tenant_id: uuid.UUID, rows: list[tuple[int, dict]], problems: list[Problem],
                    lock: bool) -> list[dict]:
    """What the import does to each customer, without changing anything."""
    query = select(CustomerDB).where(CustomerDB.tenant_id == tenant_id).order_by(CustomerDB.id)
    customers = list(db.scalars(query.with_for_update() if lock else query))
    numbers = [values["customer_number"] for _, values in rows if "customer_number" in values]
    names = [values["name"] for _, values in rows if "name" in values]
    keys = _keys(db, numbers + names + [customer.name for customer in customers])
    by_number = {customer.customer_number_key: customer for customer in customers if customer.customer_number}
    by_name: dict[str, list[CustomerDB]] = defaultdict(list)
    for customer in customers:
        if not customer.customer_number:
            by_name[keys[customer.name]].append(customer)

    plan, seen, linked = [], {}, set()
    for row, values in rows:
        if "customer_number" not in values or "name" not in values:
            continue
        key = keys[values["customer_number"]]
        if key in seen:
            problems.append(Problem("duplicate_key", row=row, field="customer_number",
                                    value=values["customer_number"]))
            continue
        seen[key] = row
        customer = by_number.get(key)
        action = "updated"
        if customer is None:
            candidates = [item for item in by_name.get(keys[values["name"]], []) if item.id not in linked]
            if len(candidates) == 1:
                customer, action = candidates[0], "linked"
                linked.add(customer.id)
            else:
                action = "created"
        fields = {}
        if customer is None:
            for name, value in values.items():
                fields[name] = {"from": None, "to": _logged(value)}
        else:
            for name, value in values.items():
                if name == "customer_number" and action != "linked":
                    continue
                change = _change(getattr(customer, name), value)
                if change:
                    fields[name] = change
            if not fields:
                action = "unchanged"
        plan.append({
            "row": row, "action": action, "key": values["customer_number"], "name": values["name"],
            "fields": fields, "_customer": customer, "_values": values,
        })
    return plan


def _apply_customers(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID, run_id: uuid.UUID,
                     plan: list[dict]) -> None:
    for change in plan:
        values, customer = change["_values"], change["_customer"]
        if change["action"] == "created":
            db.add(CustomerDB(tenant_id=tenant_id, **{
                name: value for name, value in values.items()
            }))
        elif change["action"] in ("updated", "linked"):
            for name, value in values.items():
                setattr(customer, name, value)
            record(db, AuditAction.CUSTOMER_UPDATED, tenant_id=tenant_id, actor_id=user_id,
                   entity_type="customer", entity_id=customer.id,
                   details={"name": customer.name, "changes": change["fields"], "import_run_id": str(run_id)})
    db.flush()


# Parts

def _plan_parts(db: Session, tenant_id: uuid.UUID, rows: list[tuple[int, dict]], problems: list[Problem],
                config: IntegrationConfig, lock: bool) -> list[dict]:
    if lock:
        # No one else can give a part a number or barcode until the import
        # is saved; taken before any row lock.
        claim_all_codes(db, tenant_id)
    numbers: list[str] = []
    for row, values in rows:
        if "article_number" not in values:
            continue
        try:
            values["article_number"] = _ARTICLE_NUMBER.validate_python(values["article_number"])
            numbers.append(values["article_number"])
        except ValidationError:
            problems.append(Problem("invalid_article_number", row=row, field="article_number",
                                    value=values.pop("article_number")[:100]))
    keys = _keys(db, numbers)
    wanted = sorted(set(keys.values()))
    active = dict(db.execute(
        select(PartNumberDB.normalized_number, PartNumberDB.part_id).where(
            PartNumberDB.tenant_id == tenant_id, PartNumberDB.retired_at.is_(None),
            PartNumberDB.normalized_number.in_(wanted),
        )
    ).all()) if wanted else {}
    barcodes = set(db.scalars(
        select(PartBarcodeDB.normalized_code).where(
            PartBarcodeDB.tenant_id == tenant_id, PartBarcodeDB.normalized_code.in_(wanted),
        )
    )) if wanted else set()
    query = select(PartDB).where(PartDB.tenant_id == tenant_id, PartDB.id.in_(set(active.values())))
    parts = {part.id: part for part in db.scalars(
        query.order_by(PartDB.id).with_for_update() if lock else query
    )} if active else {}

    plan, seen = [], set()
    for row, values in rows:
        if "article_number" not in values:
            continue
        key = keys[values["article_number"]]
        if key in seen:
            problems.append(Problem("duplicate_key", row=row, field="article_number", value=values["article_number"]))
            continue
        seen.add(key)
        part = parts.get(active[key]) if key in active else None
        if part is None:
            if key in barcodes:
                problems.append(Problem("number_is_barcode", row=row, field="article_number",
                                        value=values["article_number"]))
                continue
            if "name" not in values:
                problems.append(Problem("required_for_new", row=row, field="name"))
                continue
            unit = values.get("unit", "st")
            new = {"unit": unit, "unit_price": Decimal("0.00"), **values}
            fields = {name: {"from": None, "to": _logged(value)} for name, value in new.items()}
            fields["whole_units"] = {"from": None, "to": unit.lower() not in config.decimal_units}
            plan.append({"row": row, "action": "created", "key": values["article_number"],
                         "name": values["name"], "fields": fields, "_part": None, "_values": new})
            continue
        fields = {}
        for name, value in values.items():
            if name == "article_number":
                continue
            change = _change(getattr(part, name), value)
            if change:
                fields[name] = change
        plan.append({"row": row, "action": "updated" if fields else "unchanged", "key": values["article_number"],
                     "name": values.get("name", part.name), "fields": fields, "_part": part, "_values": values})
    return plan


def _apply_parts(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID, run_id: uuid.UUID | None, plan: list[dict],
                 config: IntegrationConfig) -> None:
    """`run_id`: the ERP import's run; None for Lägg upp lagret
    (setup_import.py), whose price changes say so instead."""
    source = {"import_run_id": str(run_id)} if run_id else {"setup_import": True}
    created = []
    for change in plan:
        values, part = change["_values"], change["_part"]
        if change["action"] == "created":
            part = PartDB(
                id=uuid.uuid4(), tenant_id=tenant_id, article_number=values["article_number"],
                name=values["name"], description=values.get("description"), unit=values["unit"],
                whole_units=values["unit"].lower() not in config.decimal_units,
                unit_price=values["unit_price"], purchase_price=values.get("purchase_price"),
                tracking="none", tracks_best_before=False,
            )
            db.add(part)
            created.append(part)
        elif change["action"] == "updated":
            for name in change["fields"]:
                value = values[name]
                if name in ("unit_price", "purchase_price"):
                    record(db, AuditAction.PART_PRICE_CHANGED, tenant_id=tenant_id, actor_id=user_id,
                           entity_type="part", entity_id=part.id,
                           details={"article_number": part.article_number,
                                    "price": "sales" if name == "unit_price" else "purchase",
                                    "from": _logged(getattr(part, name)), "to": _logged(value),
                                    **source})
                setattr(part, name, value)
    # The parts must exist before their numbers' composite foreign keys.
    db.flush()
    for part in created:
        db.add(PartNumberDB(tenant_id=tenant_id, part_id=part.id, number=part.article_number, kind="primary",
                            created_by=user_id, created_at=part.created_at))
    db.flush()


# -------------------------
# Export
# -------------------------

def _lock_exports(db: Session, tenant_id: uuid.UUID) -> None:
    """One export of invoice bases at a time per company, so that no order
    is put in two files."""
    key = f"integration-export:{tenant_id}"
    db.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(key, 0))))


def _finish_export(db: Session, run: IntegrationRunDB, output: OutputFile, entity: str) -> None:
    run.file_name = f"{_FILE_NAME_PARTS[entity]}-{_stamp()}.{output.extension}"
    run.file_size = len(output.content)
    run.file_sha256 = hashlib.sha256(output.content).hexdigest()
    run.content = output.content
    run.media_type = output.media_type
    record(db, AuditAction.INTEGRATION_EXPORTED, tenant_id=run.tenant_id, actor_id=run.created_by,
           entity_type="integration_run", entity_id=run.id,
           details={"system": SYSTEM, "entity": entity, "file_name": run.file_name, **run.summary})
    db.add(run)


def export_register(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID, entity: RegisterEntity) -> IntegrationRunDB:
    """Every active customer, or every part, for the ERP."""
    try:
        config = config_of(_settings_row(db, tenant_id))
        adapter = adapter_for(config)
        if entity == "customers":
            customers = db.scalars(
                select(CustomerDB)
                .where(CustomerDB.tenant_id == tenant_id, CustomerDB.archived_at.is_(None))
                .order_by(CustomerDB.name, CustomerDB.id)
            ).all()
            records = [{field.name: getattr(customer, field.name) for field in CUSTOMER_FIELDS}
                       for customer in customers]
            summary = {"records": len(records),
                       "without_number": sum(1 for customer in customers if not customer.customer_number)}
        else:
            parts = db.scalars(
                select(PartDB).where(PartDB.tenant_id == tenant_id).order_by(PartDB.article_number, PartDB.id)
            ).all()
            records = [{field.name: getattr(part, field.name) for field in PART_FIELDS} for part in parts]
            summary = {"records": len(records)}
        output = adapter.write(entity, records)
        run = _new_run(tenant_id, user_id, "export", entity, adapter.file_format, "", b"")
        run.summary = summary
        _finish_export(db, run, output, entity)
        db.commit()
    except Exception:
        db.rollback()
        raise
    db.refresh(run)
    return run


def _invoiced_from(day: date) -> datetime:
    """The start of `day` in the workshop's time zone."""
    return datetime.combine(day, time.min, tzinfo=ZoneInfo(settings.WORKSHOP_TIMEZONE))


def _local_date(moment: datetime | None) -> date | None:
    return moment.astimezone(ZoneInfo(settings.WORKSHOP_TIMEZONE)).date() if moment else None


def _pending(db: Session, tenant_id: uuid.UUID, start: date):
    exported = exists().where(
        IntegrationRunOrderDB.tenant_id == tenant_id, IntegrationRunOrderDB.work_order_id == WorkOrderDB.id,
    )
    return db.execute(
        select(WorkOrderDB, InvoiceBasisDB)
        .join(InvoiceBasisDB, (InvoiceBasisDB.work_order_id == WorkOrderDB.id)
              & (InvoiceBasisDB.tenant_id == WorkOrderDB.tenant_id))
        .where(
            WorkOrderDB.tenant_id == tenant_id, WorkOrderDB.status == "invoiced",
            WorkOrderDB.invoiced_at >= _invoiced_from(start), ~exported,
        )
        .order_by(WorkOrderDB.invoiced_at, WorkOrderDB.order_number)
    ).all()


def _customers_by_id(db: Session, tenant_id: uuid.UUID, ids: set[uuid.UUID]) -> dict[uuid.UUID, CustomerDB]:
    if not ids:
        return {}
    return {customer.id: customer for customer in db.scalars(
        select(CustomerDB).where(CustomerDB.tenant_id == tenant_id, CustomerDB.id.in_(ids))
    )}


def _problem(basis: InvoiceBasisDB, customers: dict[uuid.UUID, CustomerDB]) -> str | None:
    if basis.customer_id is None:
        return "no_customer"
    customer = customers.get(basis.customer_id)
    if customer is None or not customer.customer_number:
        return "no_customer_number"
    return None


def pending_invoices(db: Session, tenant_id: uuid.UUID) -> dict:
    """Invoiced orders not yet exported, and why any of them cannot be."""
    row = _settings_row(db, tenant_id)
    start = row.export_invoices_from if row else None
    if start is None:
        return {"export_invoices_from": None, "orders": []}
    pending = _pending(db, tenant_id, start)
    customers = _customers_by_id(db, tenant_id, {basis.customer_id for _, basis in pending if basis.customer_id})
    return {
        "export_invoices_from": start,
        "orders": [
            {
                "work_order_id": order.id, "order_number": order.order_number, "invoiced_at": order.invoiced_at,
                "customer_name": basis.customer_name,
                "customer_number": customers[basis.customer_id].customer_number
                if basis.customer_id in customers else None,
                "total_amount": basis.total_amount, "problem": _problem(basis, customers),
            }
            for order, basis in pending
        ],
    }


def _invoice(db: Session, order: WorkOrderDB, basis: InvoiceBasisDB, customer: CustomerDB,
             config: IntegrationConfig) -> InvoiceRecord:
    articles = config.invoices
    facts = billing.work_facts(db, order.tenant_id, order)
    return InvoiceRecord(
        order={
            "order_number": basis.order_number, "customer_number": customer.customer_number,
            "invoice_date": _local_date(order.invoiced_at), "completed_date": _local_date(order.completed_at),
            "work_from_date": facts["work_from"], "work_to_date": facts["work_to"],
            "machine_number": facts["machine_number"], "registration_number": facts["registration_number"],
            "order_text": facts["order_text"], "technicians": ", ".join(facts["technicians"]) or None,
            "customer_reference": facts["customer_reference"],
            "customer_name": basis.customer_name, "org_number": basis.customer_org_number,
            "address": basis.customer_address, "email": basis.customer_email, "terms": basis.customer_terms,
            "machine": basis.machine, "work_text": basis.work_text, "net_amount": basis.net_amount,
            "vat_percent": basis.vat_percent, "vat_amount": basis.vat_amount, "total_amount": basis.total_amount,
        },
        lines=[
            {
                "line_number": index, "line_type": billing.CATEGORY_TEXT[billing.line_category(line.kind)],
                "description": line.description, "quantity": line.quantity,
                "unit": line.unit, "unit_price": line.unit_price, "discount_percent": line.discount_percent,
                "amount": line.amount,
                "article_number": line.article_number if line.kind == "part"
                else getattr(articles, _LINE_ARTICLE[line.kind]),
            }
            for index, line in enumerate(basis.lines, start=1)
        ],
    )


def _export_invoices(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID,
                     pending: list, skipped: list[Problem], repeat_of: uuid.UUID | None) -> IntegrationRunDB:
    config = config_of(_settings_row(db, tenant_id))
    adapter = adapter_for(config)
    customers = _customers_by_id(db, tenant_id, {basis.customer_id for _, basis in pending if basis.customer_id})
    invoices, ready = [], []
    for order, basis in pending:
        problem = _problem(basis, customers)
        if problem:
            skipped.append(Problem(problem, value=order.order_number))
            continue
        invoices.append(_invoice(db, order, basis, customers[basis.customer_id], config))
        ready.append((order, basis))
    if not invoices:
        raise conflict(NOTHING_TO_EXPORT)
    output = adapter.write_invoices(invoices)
    run = _new_run(tenant_id, user_id, "export", "invoices", adapter.file_format, "", b"")
    run.repeat_of = repeat_of
    run.summary = {
        "orders": len(ready), "lines": sum(len(invoice.lines) for invoice in invoices), "skipped": len(skipped),
        "net_amount": _logged(sum((basis.net_amount for _, basis in ready), Decimal("0"))),
        "total_amount": _logged(sum((basis.total_amount for _, basis in ready), Decimal("0"))),
    }
    run.errors = [problem.as_dict() for problem in skipped[:MAX_PROBLEMS_KEPT]]
    run.changes = [
        {"action": "exported", "key": basis.order_number, "name": basis.customer_name,
         "customer_number": customers[basis.customer_id].customer_number,
         "total_amount": _logged(basis.total_amount)}
        for _, basis in ready
    ]
    _finish_export(db, run, output, "invoices")
    db.flush()
    for order, _ in ready:
        db.add(IntegrationRunOrderDB(run_id=run.id, work_order_id=order.id, tenant_id=tenant_id))
    return run


def export_invoices(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID) -> IntegrationRunDB:
    """The invoice bases of the invoiced orders not yet exported. Orders
    whose customer has no customer number are left for a later export and
    named in the run's errors."""
    try:
        _lock_exports(db, tenant_id)
        row = _settings_row(db, tenant_id)
        if row is None or row.export_invoices_from is None:
            raise conflict(NO_START_DATE)
        run = _export_invoices(db, tenant_id, user_id, _pending(db, tenant_id, row.export_invoices_from), [], None)
        db.commit()
    except Exception:
        db.rollback()
        raise
    db.refresh(run)
    return run


def repeat_export(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID, run_id: uuid.UUID) -> IntegrationRunDB:
    """A new file, with today's settings, for the orders of an earlier
    export of invoice bases: for when the ERP could not read the file."""
    try:
        _lock_exports(db, tenant_id)
        earlier = _run(db, tenant_id, run_id)
        if earlier.direction != "export" or earlier.entity != "invoices" or earlier.status != "succeeded":
            raise conflict(NOT_AN_INVOICE_EXPORT)
        pending = db.execute(
            select(WorkOrderDB, InvoiceBasisDB)
            .join(InvoiceBasisDB, (InvoiceBasisDB.work_order_id == WorkOrderDB.id)
                  & (InvoiceBasisDB.tenant_id == WorkOrderDB.tenant_id))
            .join(IntegrationRunOrderDB, (IntegrationRunOrderDB.work_order_id == WorkOrderDB.id)
                  & (IntegrationRunOrderDB.tenant_id == WorkOrderDB.tenant_id))
            .where(IntegrationRunOrderDB.run_id == earlier.id, IntegrationRunOrderDB.tenant_id == tenant_id)
            .order_by(WorkOrderDB.invoiced_at, WorkOrderDB.order_number)
        ).all()
        run = _export_invoices(db, tenant_id, user_id, pending, [], earlier.id)
        db.commit()
    except Exception:
        db.rollback()
        raise
    db.refresh(run)
    return run


# -------------------------
# Stock balances from the ERP (comparison only)
# -------------------------

_STOCK_FIELDS = by_name(STOCK_FIELDS)
NO_STOCK_ROWS = "The file holds no stock balances"


def import_stock(db: Session, tenant_id: uuid.UUID, user_id: uuid.UUID, file_name: str | None,
                 content: bytes) -> IntegrationRunDB:
    """The ERP's balances, kept as a run to compare with. Fältkoll's own
    balances are never changed by it. Rows for articles Fältkoll does not
    know are counted, not refused: the ERP often holds more articles."""
    if len(content) > MAX_FILE_BYTES:
        raise HTTPException(status_code=status.HTTP_413_CONTENT_TOO_LARGE, detail=FILE_TOO_LARGE)
    config = config_of(_settings_row(db, tenant_id))
    adapter = adapter_for(config)
    run = _new_run(tenant_id, user_id, "import", "stock", adapter.file_format, _file_name(file_name), content)
    columns = {item.field: item.column for item in config.stock.columns}
    parsed = adapter.read("stock", content)
    summary = {"rows": len(parsed.rows)}
    if parsed.problems:
        _fail(run, parsed.problems, summary)
        return _save_run(db, run)
    rows, problems = _convert(parsed.rows, _STOCK_FIELDS, config, columns)
    if not rows and not problems:
        problems.append(Problem("required", field="article_number", column=columns.get("article_number")))
    if problems:
        _fail(run, problems, summary)
        return _save_run(db, run)

    totals: dict[str, Decimal] = defaultdict(Decimal)
    for _, values in rows:
        # The same article on several rows (one per warehouse): added up.
        totals[values["article_number"].strip()] += Decimal(values["quantity"])
    known = _part_ids(db, tenant_id, list(totals))
    run.summary = {**summary, "articles": len(totals), "matched": sum(1 for key in totals if key in known),
                   "unknown": sum(1 for key in totals if key not in known), "errors": 0}
    run.changes = [{"action": "balance", "key": key, "quantity": f"{quantity:f}"}
                   for key, quantity in sorted(totals.items())]
    record(db, AuditAction.INTEGRATION_IMPORTED, tenant_id=tenant_id, actor_id=user_id,
           entity_type="integration_run", entity_id=run.id,
           details={"system": SYSTEM, "entity": "stock", "file_name": run.file_name, **run.summary})
    return _save_run(db, run)


def _part_ids(db: Session, tenant_id: uuid.UUID, numbers: list[str]) -> dict[str, uuid.UUID]:
    """Each article number (or active alias) of the file that names a part."""
    keys = _keys(db, numbers)
    if not keys:
        return {}
    active = dict(db.execute(
        select(PartNumberDB.normalized_number, PartNumberDB.part_id).where(
            PartNumberDB.tenant_id == tenant_id, PartNumberDB.retired_at.is_(None),
            PartNumberDB.normalized_number.in_(set(keys.values())),
        )
    ).all())
    return {number: active[key] for number, key in keys.items() if key in active}


def latest_stock_run(db: Session, tenant_id: uuid.UUID) -> IntegrationRunDB | None:
    return db.scalar(
        select(IntegrationRunDB)
        .where(IntegrationRunDB.tenant_id == tenant_id, IntegrationRunDB.entity == "stock",
               IntegrationRunDB.status == "succeeded")
        .order_by(IntegrationRunDB.created_at.desc()).limit(1)
    )


def stock_comparison(db: Session, tenant_id: uuid.UUID, with_value: bool) -> dict | None:
    """Fältkoll's balance (main store and vans together) against the ERP's
    latest balances, per article the ERP file names. None when no file has
    been read. Values (at purchase price, else sales price) only when
    `with_value`."""
    run = latest_stock_run(db, tenant_id)
    if run is None:
        return None
    theirs = {each["key"]: Decimal(each["quantity"]) for each in run.changes if each.get("action") == "balance"}
    ids = _part_ids(db, tenant_id, list(theirs))
    parts = {part.id: part for part in db.scalars(
        select(PartDB).where(PartDB.tenant_id == tenant_id, PartDB.id.in_(set(ids.values())))
    )} if ids else {}
    ours = dict(db.execute(
        select(StockBalanceDB.part_id, func.sum(StockBalanceDB.quantity))
        .where(StockBalanceDB.tenant_id == tenant_id, StockBalanceDB.part_id.in_(set(parts)))
        .group_by(StockBalanceDB.part_id)
    ).all()) if parts else {}
    diffs = []
    for number, quantity in theirs.items():
        part = parts.get(ids.get(number))
        if part is None:
            continue
        own = Decimal(ours.get(part.id) or 0)
        diff = own - quantity
        if diff == 0:
            continue
        price = part.purchase_price if part.purchase_price is not None else part.unit_price
        diffs.append({
            "part_id": part.id, "article_number": part.article_number, "name": part.name, "unit": part.unit,
            "ours": own, "theirs": quantity, "diff": diff,
            "value": (diff * price).quantize(Decimal("0.01")) if with_value and price is not None else None,
        })
    diffs.sort(key=lambda each: (-abs(each["value"] or 0), -abs(each["diff"]), each["article_number"]))
    return {"run_id": run.id, "file_name": run.file_name, "read_at": run.created_at,
            "articles": len(theirs), "unknown": len(theirs) - len(ids), "diffs": diffs}
