"""Writing and reading the audit log.

record() adds the entry to the caller's session without committing, so the
entry is saved in the same transaction as the change it describes: both
are saved, or neither is.
"""

import uuid

from datetime import datetime
from enum import Enum

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.audit.models import AuditLogDB
from app.core.logging import request_id_var
from app.security.models import UserDB


class AuditAction(str, Enum):
    TENANT_CREATED = "tenant.created"
    USER_CREATED = "user.created"
    USER_ROLE_CHANGED = "user.role_changed"
    USER_DEACTIVATED = "user.deactivated"
    USER_ACTIVATED = "user.activated"
    USER_PASSWORD_RESET = "user.password_reset"
    USER_PASSWORD_CHANGED = "user.password_changed"
    # With a code sent by e-mail, after forgetting it.
    USER_PASSWORD_RECOVERED = "user.password_recovered"
    USER_EMAIL_CHANGED = "user.email_changed"
    SESSION_REUSE_DETECTED = "session.reuse_detected"
    PART_PRICE_CHANGED = "part.price_changed"
    PART_TRACKING_CHANGED = "part.tracking_changed"
    STOCK_LOT_CHANGED = "stock_lot.changed"
    WORK_ORDER_HOURS_ADJUSTED = "work_order.hours_adjusted"
    WORK_ORDER_SESSION_ADJUSTED = "work_order.session_adjusted"
    WORK_DAY_ADDED = "work_day.added"
    WORK_DAY_ADJUSTED = "work_day.adjusted"
    WORK_DAY_REMOVED = "work_day.removed"
    STAFF_REPORT_SWITCHED = "staff_report.switched"
    WORK_ORDER_REOPENED = "work_order.reopened"
    WORK_ORDER_RETURNED = "work_order.returned"
    WORK_ORDER_APPROVED = "work_order.approved"
    WORK_ORDER_APPROVAL_WITHDRAWN = "work_order.approval_withdrawn"
    WORK_ORDER_INVOICED = "work_order.invoiced"
    WORK_ORDER_INVOICE_CORRECTED = "work_order.invoice_corrected"
    WORK_ORDER_CLOCK_STOPPED = "work_order.clock_stopped"
    WORK_ORDER_RELEASED = "work_order.released"
    WORK_ORDER_EMAILED = "work_order.emailed"
    WORK_ORDER_CHARGE_REMOVED = "work_order.charge_removed"
    WORK_ORDER_PHOTO_REMOVED = "work_order.photo_removed"
    WORK_ORDER_CHARGE_ADJUSTED = "work_order.charge_adjusted"
    WORK_ORDER_RATE_ADJUSTED = "work_order.rate_adjusted"
    WORK_ORDER_PRICE_ADJUSTED = "work_order.price_adjusted"
    WORK_ORDER_TEXT_ADJUSTED = "work_order.text_adjusted"
    WORK_ORDER_CAMPAIGN_CHANGED = "work_order.campaign_changed"
    WORK_ORDER_HOLD_ADDED = "work_order.hold_added"
    WORK_ORDER_HOLD_CHANGED = "work_order.hold_changed"
    WORK_ORDER_HOLD_RELEASED = "work_order.hold_released"
    # After the job was done, by the office (Avvikelser).
    WORK_ORDER_MATERIAL_ADDED = "work_order.material_added"
    WORK_ORDER_NOT_CHARGED = "work_order.not_charged"
    SERVICE_TEMPLATE_CREATED = "service_template.created"
    SERVICE_TEMPLATE_CHANGED = "service_template.changed"
    SERVICE_TEMPLATE_ARCHIVED = "service_template.archived"
    CAMPAIGN_CREATED = "campaign.created"
    CAMPAIGN_ARCHIVED = "campaign.archived"
    PRICES_CHANGED = "prices.changed"
    COMPANY_DETAILS_CHANGED = "company_details.changed"
    COMPANY_LOGO_CHANGED = "company_logo.changed"
    CUSTOMER_UPDATED = "customer.updated"
    CUSTOMER_ARCHIVED = "customer.archived"
    CUSTOMER_RESTORED = "customer.restored"
    MACHINE_UPDATED = "machine.updated"
    MACHINE_ARCHIVED = "machine.archived"
    MACHINE_RESTORED = "machine.restored"
    RECONCILIATION_APPROVED = "reconciliation.approved"
    RECONCILIATION_REJECTED = "reconciliation.rejected"
    STOCK_COUNT_RECOUNT_REQUESTED = "stock_count.recount_requested"
    STOCK_COUNT_APPROVED = "stock_count.approved"
    STOCK_COUNT_CANCELLED = "stock_count.cancelled"
    INTEGRATION_SETTINGS_CHANGED = "integration.settings_changed"
    INTEGRATION_IMPORTED = "integration.imported"
    SETUP_IMPORTED = "setup_import.saved"
    SETUP_IMPORT_UNDONE = "setup_import.undone"
    CHEMICAL_ADDED = "chemical.added"
    CHEMICAL_CHANGED = "chemical.changed"
    CHEMICAL_ARCHIVED = "chemical.archived"
    CHEMICAL_SHEET_ADDED = "chemical.sheet_added"
    CHEMICAL_VERIFIED = "chemical.verified"
    INTEGRATION_EXPORTED = "integration.exported"
    ECONOMY_CONNECTED = "economy.connected"
    ECONOMY_DISCONNECTED = "economy.disconnected"
    ECONOMY_INVOICE_SENT = "economy.invoice_sent"
    PURCHASE_ORDER_ORDERED = "purchase_order.ordered"
    PURCHASE_ORDER_CANCELLED = "purchase_order.cancelled"
    # Closed with what had not arrived written off.
    PURCHASE_ORDER_CLOSED = "purchase_order.closed"
    # An assistant proposal the user approved; entity_id is the proposal.
    ASSISTANT_PROPOSAL_EXECUTED = "assistant.proposal_executed"
    # The optional add-ons (app/workshop/addons); details.event says what.
    ADDON_SWITCHED = "addon.switched"
    ADDON_RECORDED = "addon.recorded"


def record(
    db: Session,
    action: AuditAction,
    *,
    tenant_id: uuid.UUID | None,
    actor_id: uuid.UUID | None,
    entity_type: str,
    entity_id: uuid.UUID | None,
    details: dict | None = None,
) -> None:
    db.add(AuditLogDB(
        tenant_id=tenant_id,
        actor_id=actor_id,
        action=action.value,
        entity_type=entity_type,
        entity_id=entity_id,
        details=details or {},
        request_id=request_id_var.get(),
    ))


def list_entries(
    db: Session,
    *,
    tenant_id: uuid.UUID | None,
    all_tenants: bool,
    limit: int,
    before: datetime | None = None,
    actions: list[str] | None = None,
    entity_type: str | None = None,
    entity_id: uuid.UUID | None = None,
) -> list[tuple[AuditLogDB, str | None]]:
    """Newest first, with the actor's e-mail address. A tenant
    administrator sees only their own tenant (all_tenants=False)."""
    query = (
        select(AuditLogDB, UserDB.email)
        .outerjoin(UserDB, UserDB.id == AuditLogDB.actor_id)
        .order_by(AuditLogDB.created_at.desc(), AuditLogDB.id.desc())
        .limit(limit)
    )
    if not all_tenants:
        query = query.where(AuditLogDB.tenant_id == tenant_id)
    elif tenant_id is not None:
        query = query.where(AuditLogDB.tenant_id == tenant_id)
    if before is not None:
        query = query.where(AuditLogDB.created_at < before)
    if actions:
        query = query.where(AuditLogDB.action.in_(actions))
    if entity_type is not None:
        query = query.where(AuditLogDB.entity_type == entity_type)
    if entity_id is not None:
        query = query.where(AuditLogDB.entity_id == entity_id)

    return [(entry, email) for entry, email in db.execute(query).all()]
