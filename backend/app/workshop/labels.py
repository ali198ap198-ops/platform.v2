"""Labels to print on A4 label sheets: parts (article number, name and a
barcode a scanner reads back) and locations (the shelf code as a
barcode, which the counting view reads as "count this shelf").

The sheet is 3 x 8 labels of 70 x 37 mm, the common office label size;
labels without a border fit sheets with a few millimetres of margin too.
"""

import io
import uuid

from reportlab.graphics.barcode import code128
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.pdfgen import canvas
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.workshop.common import not_found
from app.workshop.documents import fonts, printable
from app.workshop.models import PartBarcodeDB, PartDB, StockLocationDB


COLUMNS, ROWS = 3, 8
LABEL_WIDTH, LABEL_HEIGHT = 70 * mm, 37 * mm
PAD = 4 * mm
MAX_LABELS = 500


def _fit(text: str, font: str, size: float, width: float, c: canvas.Canvas) -> str:
    """The text, cut with "…" to `width`."""
    text = printable(text)
    if c.stringWidth(text, font, size) <= width:
        return text
    while text and c.stringWidth(text + "…", font, size) > width:
        text = text[:-1]
    return text + "…"


def _barcode(c: canvas.Canvas, value: str, x: float, y: float, width: float, height: float) -> None:
    """Code 128 of `value`, narrowed until it fits the width."""
    bar_width = 0.33 * mm
    barcode = code128.Code128(value, barHeight=height, barWidth=bar_width, quiet=False)
    while barcode.width > width and bar_width > 0.17 * mm:
        bar_width -= 0.02 * mm
        barcode = code128.Code128(value, barHeight=height, barWidth=bar_width, quiet=False)
    barcode.drawOn(c, x + max(0, (width - barcode.width) / 2), y)


def _render(labels: list[dict], copies: int) -> bytes:
    regular, bold, _ = fonts()
    buffer = io.BytesIO()
    c = canvas.Canvas(buffer, pagesize=A4)
    c.setTitle("Etiketter")
    page_width, page_height = A4
    left = (page_width - COLUMNS * LABEL_WIDTH) / 2
    top = page_height - (page_height - ROWS * LABEL_HEIGHT) / 2
    items = [label for label in labels for _ in range(copies)][:MAX_LABELS]
    for index, label in enumerate(items):
        slot = index % (COLUMNS * ROWS)
        if index and slot == 0:
            c.showPage()
        x = left + (slot % COLUMNS) * LABEL_WIDTH + PAD
        y = top - (slot // COLUMNS + 1) * LABEL_HEIGHT + PAD
        inner = LABEL_WIDTH - 2 * PAD
        c.setFont(bold, label["size"])
        c.drawString(x, y + LABEL_HEIGHT - 2 * PAD - label["size"] + 2, _fit(label["title"], bold, label["size"], inner, c))
        c.setFont(regular, 8)
        c.drawString(x, y + LABEL_HEIGHT - 2 * PAD - label["size"] - 9, _fit(label["text"], regular, 8, inner, c))
        _barcode(c, label["code"], x, y + 4 * mm, inner, 11 * mm)
        c.setFont(regular, 7)
        c.drawCentredString(x + inner / 2, y, _fit(label["code"], regular, 7, inner, c))
    if not items:
        c.setFont(regular, 10)
        c.drawString(20 * mm, page_height - 20 * mm, "Inga etiketter valda.")
    c.showPage()
    c.save()
    return buffer.getvalue()


def part_labels(db: Session, tenant_id: uuid.UUID, part_ids: list[uuid.UUID], copies: int) -> bytes:
    """One label per part, in the order asked: the article number, the
    name and the part's own barcode (its first one), else the article
    number as Code 128, which the app finds the part by too."""
    parts = {
        part.id: part
        for part in db.scalars(select(PartDB).where(PartDB.tenant_id == tenant_id, PartDB.id.in_(part_ids)))
    }
    if len(parts) != len(set(part_ids)):
        raise not_found("Part")
    first_codes: dict[uuid.UUID, str] = {}
    for barcode in db.scalars(
        select(PartBarcodeDB)
        .where(PartBarcodeDB.tenant_id == tenant_id, PartBarcodeDB.part_id.in_(part_ids), PartBarcodeDB.factor == 1)
        .order_by(PartBarcodeDB.created_at)
    ):
        first_codes.setdefault(barcode.part_id, barcode.code)
    labels = []
    for part_id in dict.fromkeys(part_ids):
        part = parts[part_id]
        labels.append({
            "title": part.article_number, "size": 16, "text": part.name,
            "code": first_codes.get(part.id, part.article_number),
        })
    return _render(labels, copies)


def location_labels(db: Session, tenant_id: uuid.UUID, location_ids: list[uuid.UUID], copies: int) -> bytes:
    """One label per location: its code large, its name, and the code as
    Code 128 (scanned while counting, it opens that location)."""
    locations = {
        location.id: location
        for location in db.scalars(
            select(StockLocationDB).where(StockLocationDB.tenant_id == tenant_id, StockLocationDB.id.in_(location_ids))
        )
    }
    if len(locations) != len(set(location_ids)):
        raise not_found("Location")
    labels = [
        {"title": locations[location_id].code, "size": 22, "text": locations[location_id].name,
         "code": locations[location_id].code}
        for location_id in dict.fromkeys(location_ids)
    ]
    return _render(labels, copies)
