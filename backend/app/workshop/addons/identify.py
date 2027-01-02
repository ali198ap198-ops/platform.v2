"""A label or a loose part that nobody knows: the photo, what can be read or
measured, the articles it may be, and a person's decision. It may stay
unidentified. No text is read from the image: this installation has no
reader for it, so the text is typed by hand."""

import re
import uuid

from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.workshop import part_images
from app.workshop.addons import schemas
from app.workshop.addons.articles import Index
from app.workshop.addons.models import AddonIdentificationDB
from app.workshop.addons.shared import exact, guarded, log, named, people
from app.workshop.common import commit, not_found, now
from app.workshop.dependencies import WorkshopActor
from app.workshop.models import PartDB, StockLocationDB


def _directory(tenant_id: uuid.UUID) -> Path:
    return Path(settings.STORAGE_DIR) / "addon-identifications" / str(tenant_id)


def listed(db: Session, actor: WorkshopActor) -> list[dict]:
    rows = list(db.scalars(select(AddonIdentificationDB).where(AddonIdentificationDB.tenant_id == actor.tenant_id)
                           .order_by(AddonIdentificationDB.created_at.desc()).limit(100)))
    parts = named(db, PartDB, actor.tenant_id, (row.part_id for row in rows))
    places = named(db, StockLocationDB, actor.tenant_id, (row.location_id for row in rows))
    names = people(db, (user for row in rows for user in (row.created_by, row.decided_by)))
    return exact([{
        "id": row.id, "status": row.status, "label_text": row.label_text, "measures": row.measures, "comment": row.comment,
        "location_id": row.location_id, "location_name": places[row.location_id].name if row.location_id else None, "part_id": row.part_id,
        "part_name": parts[row.part_id].name if row.part_id else None, "article_number": parts[row.part_id].article_number if row.part_id else None,
        "created_by": names.get(row.created_by), "created_at": row.created_at, "decided_by": names.get(row.decided_by), "decided_at": row.decided_at,
    } for row in rows])


@guarded
def add(db: Session, actor: WorkshopActor, image: bytes, label_text: str | None, measures: str | None, location_id: uuid.UUID | None) -> list[dict]:
    if location_id and not named(db, StockLocationDB, actor.tenant_id, [location_id]):
        raise not_found("Location")
    content, _ = part_images.encode_webp(image, 1600)
    row = AddonIdentificationDB(id=uuid.uuid4(), tenant_id=actor.tenant_id, file_name=part_images.write_webp(_directory(actor.tenant_id), content),
                                label_text=(label_text or "").strip()[:2000] or None, measures=(measures or "").strip()[:200] or None,
                                location_id=location_id, status="open", created_by=actor.user_id)
    db.add(row)
    log(db, actor, "identification_added", "identification", row.id)
    try:
        commit(db)
    except Exception:
        (_directory(actor.tenant_id) / row.file_name).unlink(missing_ok=True)
        raise
    return listed(db, actor)


def _row(db: Session, actor: WorkshopActor, row_id: uuid.UUID, lock: bool = False) -> AddonIdentificationDB:
    query = select(AddonIdentificationDB).where(AddonIdentificationDB.id == row_id, AddonIdentificationDB.tenant_id == actor.tenant_id)
    row = db.scalar(query.with_for_update() if lock else query)
    if row is None:
        raise not_found("Identification")
    return row


def image(db: Session, actor: WorkshopActor, row_id: uuid.UUID) -> Path:
    path = _directory(actor.tenant_id) / _row(db, actor, row_id).file_name
    if not path.is_file():
        raise not_found("Image")
    return path


def matches(db: Session, actor: WorkshopActor, row_id: uuid.UUID) -> list[dict]:
    """What it may be, from the typed text. Suggestions only."""
    row = _row(db, actor, row_id)
    index, found = Index(db, actor.tenant_id), {}
    text = row.label_text or ""
    for word in [text, *re.findall(r"[\w/.\-]{3,}", text)]:
        if word.strip():
            # A word alone says too little about a name.
            for part_id, how in index.find(word, names=word is text).items():
                found.setdefault(part_id, how)
    return exact(index.shown(found))


@guarded
def decide(db: Session, actor: WorkshopActor, row_id: uuid.UUID, data: schemas.Identified) -> list[dict]:
    row = _row(db, actor, row_id, lock=True)
    if data.part_id and not named(db, PartDB, actor.tenant_id, [data.part_id]):
        raise not_found("Part")
    row.part_id, row.status = data.part_id, "linked" if data.part_id else "unidentified"
    row.comment, row.decided_by, row.decided_at = data.comment, actor.user_id, now()
    log(db, actor, "identification_decided", "identification", row.id, status=row.status, comment=data.comment)
    commit(db)
    return listed(db, actor)
