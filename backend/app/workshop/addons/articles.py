"""Finding the right article when the number is old, a supplier's, spelled
another way or has lost its zeros, and following stock that keeps differing.

Nothing is merged here: when more than one article fits, a person chooses."""

import uuid

from collections import defaultdict
from datetime import timedelta
from decimal import Decimal

from sqlalchemy import select, update
from sqlalchemy.orm import Session, selectinload

from app.workshop.addons import schemas
from app.workshop.addons.shared import ZERO, exact, guarded, log, named, people, quantity
from app.workshop.common import commit, conflict, not_found, now
from app.workshop.count_risk import COUNTED, REASON_TEXT
from app.workshop.dependencies import WorkshopActor
from app.workshop.models import (
    PartBarcodeDB,
    PartDB,
    PartNumberDB,
    ReconciliationDB,
    StockBalanceDB,
    StockCountLineDB,
    StockLocationDB,
    StockMovementDB,
    SupplierDB,
)


NOTHING_TO_COUNT = "There is no stock of the part to count"

# How a number fits, the surest first. Only the first group is a sure match.
SURE = ("number", "alias", "supplier", "barcode")
MATCH_TEXT = {
    "number": "Artikelnumret", "alias": "Annat nummer på artikeln", "supplier": "Leverantörens nummer", "barcode": "Streckkoden",
    "retired": "Tidigare nummer", "replacement": "Ersätter ett äldre nummer", "spelling": "Annan skrivning av numret",
    "zeros": "Samma nummer utan inledande nollor", "name": "Namnet", "shelf": "Hyllan",
}


def _squash(text: str) -> str:
    return "".join(each for each in text.upper() if each.isalnum())


class Index:
    """Every number the company's articles are known by."""

    def __init__(self, db: Session, tenant_id: uuid.UUID):
        self.parts = {part.id: part for part in db.scalars(select(PartDB).where(PartDB.tenant_id == tenant_id)
                                                           .options(selectinload(PartDB.balances)))}
        self.suppliers = {row.id: row.name for row in db.scalars(select(SupplierDB).where(SupplierDB.tenant_id == tenant_id))}
        self.places = {row.id: row for row in db.scalars(select(StockLocationDB).where(StockLocationDB.tenant_id == tenant_id))}
        self.known: list[tuple[str, str, uuid.UUID]] = []
        self.history = defaultdict(list)
        for part in self.parts.values():
            self.known.append(("number", part.article_number, part.id))
            if part.supplier_article_number:
                self.known.append(("supplier", part.supplier_article_number, part.id))
        for row in db.scalars(select(PartNumberDB).where(PartNumberDB.tenant_id == tenant_id).order_by(PartNumberDB.sequence)):
            self.history[row.part_id].append(row)
            if row.retired_at is not None:
                self.known.append(("retired", row.number, row.part_id))
            elif row.number != self.parts[row.part_id].article_number:
                self.known.append(("alias", row.number, row.part_id))
        for row in db.scalars(select(PartBarcodeDB).where(PartBarcodeDB.tenant_id == tenant_id)):
            self.known.append(("barcode", row.code, row.part_id))

    def find(self, text: str, supplier: str | None = None, names: bool = True) -> dict:
        """What the text can be: {part id: (how, number)}, the surest kind
        of match for each part."""
        wanted, loose = text.strip().upper(), _squash(text)
        found: dict[uuid.UUID, tuple[str, str]] = {}
        order = list(MATCH_TEXT)

        def add(part_id, how, number):
            if part_id not in found or order.index(how) < order.index(found[part_id][0]):
                found[part_id] = (how, number)

        for how, number, part_id in self.known:
            if number.strip().upper() == wanted:
                add(part_id, how, number)
            elif loose and _squash(number) == loose:
                add(part_id, "spelling", number)
            elif loose.lstrip("0") and _squash(number).lstrip("0") == loose.lstrip("0"):
                add(part_id, "zeros", number)
        # The article that replaces one that was found, by its number.
        by_number = {part.article_number.strip().upper(): part.id for part in self.parts.values()}
        for part_id in list(found):
            replaced = self.parts[part_id].replacement_number
            if replaced and replaced.strip().upper() in by_number:
                add(by_number[replaced.strip().upper()], "replacement", self.parts[part_id].article_number)
        if names and not found and len(loose) >= 2:
            words = text.casefold().split()
            for part in self.parts.values():
                place = self.places.get(part.default_location_id)
                if place and place.code.upper() == wanted:
                    add(part.id, "shelf", place.code)
                elif all(word in part.name.casefold() for word in words):
                    add(part.id, "name", part.name)
        if supplier:
            same = {part_id for part_id in found
                    if self.suppliers.get(self.parts[part_id].supplier_id, "").casefold() == supplier.strip().casefold()}
            if same:
                found = {part_id: each for part_id, each in found.items() if part_id in same}
        return found

    def shown(self, found: dict) -> list[dict]:
        order, rows = list(MATCH_TEXT), []
        for part_id, (how, number) in sorted(found.items(), key=lambda each: (order.index(each[1][0]), self.parts[each[0]].article_number))[:50]:
            part = self.parts[part_id]
            home = self.places.get(part.default_location_id)
            rows.append({
                "part_id": part.id, "article_number": part.article_number, "part_name": part.name, "unit": part.unit, "how": how,
                "how_text": MATCH_TEXT[how], "matched": number, "sure": how in SURE, "supplier_name": self.suppliers.get(part.supplier_id),
                "supplier_article_number": part.supplier_article_number, "stock": quantity(part.stock_quantity),
                "home_code": home.code if home else None, "discontinued": part.discontinued, "replacement_number": part.replacement_number,
                "numbers": [{"number": row.number, "kind": row.kind, "note": row.note, "created_at": row.created_at, "retired_at": row.retired_at}
                            for row in self.history[part.id]],
            })
        return rows


def _verdict(found: dict) -> str:
    """one: sure. choose: more than one article, or only a likely one: a
    person says which. none: nothing."""
    sure = [each for each in found.values() if each[0] in SURE]
    if len(found) == 1 and sure:
        return "one"
    return "choose" if found else "none"


def search(db: Session, actor: WorkshopActor, text: str) -> dict:
    index = Index(db, actor.tenant_id)
    found = index.find(text)
    return exact({"query": text, "verdict": _verdict(found), "matches": index.shown(found)})


def match(db: Session, actor: WorkshopActor, data: schemas.NumberRows) -> list[dict]:
    """The numbers of a supplier's list against the register. Changes
    nothing: a row is ready only when exactly one article is sure."""
    index = Index(db, actor.tenant_id)
    rows = []
    for row in data.rows:
        found = index.find(row.number, row.supplier, names=False)
        rows.append({"number": row.number, "supplier": row.supplier, "verdict": _verdict(found), "matches": index.shown(found)})
    return exact(rows)


# -------------------------
# Stock that keeps differing
# -------------------------

def differences(db: Session, actor: WorkshopActor) -> list[dict]:
    """Articles whose stock has been corrected at least twice in a year, or
    once so far and counted wrong again, with the reasons given."""
    since = now() - timedelta(days=365)
    moves = list(db.scalars(select(StockMovementDB).where(
        StockMovementDB.tenant_id == actor.tenant_id, StockMovementDB.kind.in_(COUNTED), StockMovementDB.created_at >= since,
        StockMovementDB.quantity != 0).order_by(StockMovementDB.created_at.desc())))
    per_part = defaultdict(list)
    for move in moves:
        per_part[move.part_id].append(move)
    per_part = {part_id: each for part_id, each in per_part.items() if len(each) > 1}
    parts = named(db, PartDB, actor.tenant_id, per_part)
    places = named(db, StockLocationDB, actor.tenant_id, (move.location_id for each in per_part.values() for move in each))
    names = people(db, (move.user_id for each in per_part.values() for move in each))
    reasons = {(line.count_id, line.part_id, line.location_id): line for line in db.scalars(select(StockCountLineDB).where(
        StockCountLineDB.tenant_id == actor.tenant_id, StockCountLineDB.part_id.in_(per_part)))}
    notes = named(db, ReconciliationDB, actor.tenant_id, (move.reconciliation_id for each in per_part.values() for move in each))
    flagged = set(db.scalars(select(StockBalanceDB.part_id).where(
        StockBalanceDB.tenant_id == actor.tenant_id, StockBalanceDB.part_id.in_(per_part), StockBalanceDB.needs_count)))
    found = []
    for part_id, each in per_part.items():
        events = []
        for move in each:
            line = reasons.get((move.stock_count_id, part_id, move.location_id))
            note = line.note if line else notes[move.reconciliation_id].notes if move.reconciliation_id in notes else None
            events.append({"id": move.id, "quantity": quantity(move.quantity), "location_name": places[move.location_id].name,
                           "reason": REASON_TEXT.get(line.reason if line else None, "övrigt"), "note": note,
                           "user_name": names.get(move.user_id), "created_at": move.created_at})
        part = parts[part_id]
        found.append({"part_id": part.id, "article_number": part.article_number, "part_name": part.name, "unit": part.unit,
                      "times": len(each), "net": quantity(sum((move.quantity for move in each), ZERO)),
                      "absolute": quantity(sum((abs(move.quantity) for move in each), Decimal(0))), "to_count": part_id in flagged,
                      "events": events})
    return exact(sorted(found, key=lambda each: (-each["times"], each["article_number"])))


def movements(db: Session, actor: WorkshopActor, part_id: uuid.UUID) -> list[dict]:
    """The last things that happened to the article's stock."""
    if not named(db, PartDB, actor.tenant_id, [part_id]):
        raise not_found("Part")
    rows = list(db.scalars(select(StockMovementDB).where(
        StockMovementDB.tenant_id == actor.tenant_id, StockMovementDB.part_id == part_id)
        .order_by(StockMovementDB.sequence.desc()).limit(40)))
    places = named(db, StockLocationDB, actor.tenant_id, (row.location_id for row in rows))
    names = people(db, (row.user_id for row in rows))
    return exact([{"id": row.id, "kind": row.kind, "quantity": quantity(row.quantity), "balance_after": quantity(row.balance_after),
                   "location_name": places[row.location_id].name, "user_name": names.get(row.user_id), "created_at": row.created_at}
                  for row in rows])


@guarded
def recount(db: Session, actor: WorkshopActor, part_id: uuid.UUID) -> list[dict]:
    """Flag the article for the next count of flagged articles. The stock
    changes only when that count is approved."""
    part = named(db, PartDB, actor.tenant_id, [part_id]).get(part_id)
    if part is None:
        raise not_found("Part")
    if not db.execute(update(StockBalanceDB).where(
            StockBalanceDB.tenant_id == actor.tenant_id, StockBalanceDB.part_id == part_id).values(needs_count=True)).rowcount:
        raise conflict(NOTHING_TO_COUNT)
    log(db, actor, "recount", "part", part.id, part=part.name)
    commit(db)
    return differences(db, actor)
