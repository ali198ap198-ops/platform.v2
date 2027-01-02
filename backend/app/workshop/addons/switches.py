"""Which add-ons the company has turned on. All are off from the start."""

import uuid

from fastapi import Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.audit.service import AuditAction, record
from app.database import get_db
from app.workshop.addons.models import AddonSwitchDB
from app.workshop.common import commit, conflict, not_found, now
from app.workshop.dependencies import WorkshopActor, viewer


# Key -> name and what it gives, as the settings page shows them.
ADDONS = {
    "basis_control": ("Kontroll av underlag", "Jämför uttaget material med underlaget hos mottagaren och komplettera det som saknas."),
    "field": ("Snabbregistrering och leveranser", "Uttag med favoriter, röst och utkast, retur mot ursprungligt uttag och sändningar mellan bilar."),
    "machine": ("Maskinens tidslinje och garanti", "Allt som hänt maskinen, vem som betalar vad och garantiärenden."),
    "articles": ("Artikelsök och differenser", "Hitta artikeln på gamla nummer, leverantörsnummer och stavningsvarianter, och följ återkommande differenser."),
    "board": ("Planeringstavla", "Varför jobb står still och när de tidigast kan starta."),
    "kits": ("Servicekit", "Kit i versioner per modell, serienummer och serviceintervall."),
    "quotes": ("Offerter", "Offerter i versioner med kundens godkännande, jämförda med vad som användes."),
    "identify": ("Okända delar", "Foto av etiketter och lösa delar, med möjliga artiklar och manuell bekräftelse."),
}
ADDON_OFF = "The add-on is turned off. An administrator turns it on under Tillägg."


def enabled(db: Session, tenant_id: uuid.UUID) -> set[str]:
    return set(db.scalars(select(AddonSwitchDB.key).where(AddonSwitchDB.tenant_id == tenant_id, AddonSwitchDB.enabled)))


def listed(db: Session, tenant_id: uuid.UUID) -> list[dict]:
    on = enabled(db, tenant_id)
    return [{"key": key, "title": title, "description": text, "enabled": key in on} for key, (title, text) in ADDONS.items()]


def switch(db: Session, actor: WorkshopActor, key: str, on: bool) -> list[dict]:
    if key not in ADDONS:
        raise not_found("Add-on")
    row = db.get(AddonSwitchDB, (actor.tenant_id, key), with_for_update=True)
    if row is None:
        row = AddonSwitchDB(tenant_id=actor.tenant_id, key=key, enabled=False, changed_by=actor.user_id)
        db.add(row)
    if row.enabled != on:
        row.enabled, row.changed_by, row.changed_at = on, actor.user_id, now()
        record(db, AuditAction.ADDON_SWITCHED, tenant_id=actor.tenant_id, actor_id=actor.user_id, entity_type="addon",
               entity_id=None, details={"addon": ADDONS[key][0], "enabled": on})
    commit(db)
    return listed(db, actor.tenant_id)


def needs(key: str):
    """A router dependency: 409 while the company has the add-on off."""

    def check(db: Session = Depends(get_db), actor: WorkshopActor = Depends(viewer)) -> None:
        if db.scalar(select(AddonSwitchDB.key).where(AddonSwitchDB.tenant_id == actor.tenant_id, AddonSwitchDB.key == key,
                                                     AddonSwitchDB.enabled)) is None:
            raise conflict(ADDON_OFF)

    return Depends(check)
