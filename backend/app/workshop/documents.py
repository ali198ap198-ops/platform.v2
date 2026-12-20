"""PDFs of a work order: the service report for the customer (what was
done, with which parts, by whom; no prices) and the invoice basis with
its VAT specification.

Both are made from the same data as the work order in the app
(work_order_service.detail), so they never differ from it. An invoiced
order's basis is the frozen one, with the customer as invoiced.
"""

import io
import logging
import uuid

from datetime import datetime
from decimal import Decimal
from functools import lru_cache, partial
from xml.sax.saxutils import escape

from PIL import Image as PILImage
from reportlab.lib import colors
from reportlab.lib.enums import TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas
from reportlab.platypus import (
    Image,
    KeepTogether,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import PDF_FONTS, settings
from app.security.models import UserDB
from app.workshop import billing, refill_service
from app.workshop.billing import grouped_lines, work_days_text
from app.workshop.common import now
from app.workshop.field_service import photo_dir
from app.workshop.reports import tenant_name
from app.workshop.tables import local
from app.workshop.work_order_service import work_order_service


logger = logging.getLogger(__name__)

PDF_MEDIA_TYPE = "application/pdf"

PAGE_WIDTH, PAGE_HEIGHT = A4
MARGIN = 18 * mm
# reportlab's frame keeps 6 pt inside the margins; the header and footer
# line up with the text.
INSET = MARGIN + 6
CONTENT_WIDTH = PAGE_WIDTH - 2 * INSET
GREY = colors.HexColor("#64748b")
LINE = colors.HexColor("#cbd5e1")
# The header's line from the top of the page, without and with a logo.
HEADER_PLAIN = 14 * mm
HEADER_WITH_LOGO = 22 * mm
LOGO_HEIGHT = 15 * mm
LOGO_MAX_WIDTH = 55 * mm
WARN = colors.HexColor("#b45309")

CHARGE_TEXT = {"travel_time": "Restid", "callout": "Framkörning", "mileage": "Milersättning"}
PHOTO_TEXT = {"damage": "Skada", "nameplate": "Typskylt", "finished": "Färdigt arbete", "other": "Övrigt"}
STATUS_TEXT = {
    "open": "Ny", "in_progress": "Pågår", "paused": "Pausad", "completed": "Klar", "invoiced": "Fakturerad",
}
# Photos are scaled down to this many pixels on the long side before they
# are put in the PDF, which keeps a report with many photos small.
PHOTO_PIXELS = 1000


# -------------------------
# Fonts and text
# -------------------------

@lru_cache(maxsize=1)
def fonts() -> tuple[str, str, bool]:
    """The regular and bold font, and whether they are the TrueType fonts
    (else the built-in Helvetica, which knows only Windows-1252)."""
    paths = [settings.PDF_FONT_DIR / name for name in PDF_FONTS]
    if all(path.is_file() for path in paths):
        pdfmetrics.registerFont(TTFont("Doc", str(paths[0])))
        pdfmetrics.registerFont(TTFont("Doc-Bold", str(paths[1])))
        return "Doc", "Doc-Bold", True
    logger.warning("PDF fonts not found in %s; using Helvetica", settings.PDF_FONT_DIR)
    return "Helvetica", "Helvetica-Bold", False


def printable(text: str) -> str:
    """Text the font can show: with the built-in font, characters outside
    Windows-1252 become "?"."""
    if fonts()[2]:
        return text
    return text.encode("cp1252", errors="replace").decode("cp1252")


def _styles() -> dict[str, ParagraphStyle]:
    regular, bold, _ = fonts()
    body = ParagraphStyle("body", fontName=regular, fontSize=9.5, leading=13)
    return {
        "body": body,
        "small": ParagraphStyle("small", parent=body, fontSize=8, leading=10.5, textColor=GREY),
        "label": ParagraphStyle("label", parent=body, fontName=bold, fontSize=8, leading=10.5, textColor=GREY),
        "heading": ParagraphStyle("heading", parent=body, fontName=bold, fontSize=11, leading=14,
                                  spaceBefore=10, spaceAfter=4),
        "title": ParagraphStyle("title", parent=body, fontName=bold, fontSize=18, leading=22),
        "warn": ParagraphStyle("warn", parent=body, fontName=bold, textColor=WARN),
        "cell": ParagraphStyle("cell", parent=body, fontSize=9, leading=11.5),
        "cell_right": ParagraphStyle("cell_right", parent=body, fontSize=9, leading=11.5, alignment=TA_RIGHT),
        "head": ParagraphStyle("head", parent=body, fontName=bold, fontSize=8, leading=10.5, textColor=GREY),
        "head_right": ParagraphStyle("head_right", parent=body, fontName=bold, fontSize=8, leading=10.5,
                                     textColor=GREY, alignment=TA_RIGHT),
        "category": ParagraphStyle("category", parent=body, fontName=bold, fontSize=9, leading=11.5),
        "category_right": ParagraphStyle("category_right", parent=body, fontName=bold, fontSize=9, leading=11.5,
                                         alignment=TA_RIGHT),
        "total": ParagraphStyle("total", parent=body, fontName=bold, fontSize=11, leading=14, alignment=TA_RIGHT),
    }


def _p(text: str | None, style: ParagraphStyle) -> Paragraph:
    """A paragraph of plain text: markup is escaped, line breaks kept."""
    return Paragraph(escape(printable(text or "")).replace("\n", "<br/>"), style)


# -------------------------
# Numbers
# -------------------------

def _grouped(text: str) -> str:
    whole, _, decimals = text.partition(".")
    sign = "-" if whole.startswith("-") else ""
    whole = whole.lstrip("-")
    groups = []
    while len(whole) > 3:
        groups.insert(0, whole[-3:])
        whole = whole[:-3]
    groups.insert(0, whole)
    joined = sign + " ".join(groups)
    return f"{joined},{decimals}" if decimals else joined


def money(amount: Decimal | None) -> str:
    """1234.5 -> "1 234,50 kr"."""
    if amount is None:
        return "–"
    return f"{_grouped(f'{Decimal(amount):.2f}')} kr"


def quantity(value: Decimal | float | int, unit: str = "") -> str:
    """2.500 -> "2,5"; with the unit "2,5 l"."""
    number = Decimal(str(value)).normalize()
    text = _grouped(format(number, "f")) if number != 0 else "0"
    return f"{text} {unit}" if unit else text


def percent(value: Decimal) -> str:
    return f"{quantity(value)} %"


def hours_text(seconds: int) -> str:
    """3000 -> "0 h 50 min"."""
    minutes = seconds // 60
    return f"{minutes // 60} h {minutes % 60} min"


def day(value: datetime | None) -> str:
    return local(value).strftime("%Y-%m-%d") if value else "–"


def moment(value: datetime | None) -> str:
    return local(value).strftime("%Y-%m-%d %H:%M") if value else "–"


# -------------------------
# Pages
# -------------------------

class _NumberedCanvas(canvas.Canvas):
    """Draws the header and "Sida x av y" on every page once the number
    of pages is known."""

    def __init__(self, *args, header: tuple[str, str, str], footer: tuple[str, ...] = (),
                 logo: ImageReader | None = None, **kwargs):
        super().__init__(*args, **kwargs)
        self._header = header
        self._footer = footer
        self._logo = logo
        self._pages: list[dict] = []

    def showPage(self):  # noqa: N802 (reportlab's name)
        self._pages.append(dict(self.__dict__))
        self._startPage()

    def save(self):
        total = len(self._pages)
        for page in self._pages:
            self.__dict__.update(page)
            self._draw_frame(total)
            super().showPage()
        super().save()

    def _draw_frame(self, total: int) -> None:
        regular, bold, _ = fonts()
        company, title, reference = self._header
        line_y = PAGE_HEIGHT - (HEADER_WITH_LOGO if self._logo is not None else HEADER_PLAIN)
        text_y = line_y + 2 * mm
        name_x = INSET
        if self._logo is not None:
            # The logo stands on the line, at most LOGO_HEIGHT high and
            # LOGO_MAX_WIDTH wide, its proportions kept; the name follows it.
            width, height = self._logo.getSize()
            scale = min(LOGO_HEIGHT / height, LOGO_MAX_WIDTH / width)
            self.drawImage(self._logo, INSET, line_y + 1.5 * mm, width * scale, height * scale, mask="auto")
        self.setStrokeColor(LINE)
        self.setLineWidth(0.5)
        self.line(INSET, line_y, PAGE_WIDTH - INSET, line_y)
        self.setFont(bold, 9)
        self.setFillColor(colors.black)
        if self._logo is not None:
            # Next to a logo the name and the document stand on two lines
            # at the right.
            self.drawRightString(PAGE_WIDTH - INSET, text_y + 4.5 * mm, printable(company))
        else:
            self.drawString(name_x, text_y, printable(company))
        self.setFont(regular, 9)
        self.drawRightString(PAGE_WIDTH - INSET, text_y, printable(f"{title} · {reference}"))
        self.setFillColor(GREY)
        self.setFont(regular, 8)
        self.drawRightString(PAGE_WIDTH - INSET, 10 * mm, f"Sida {self._pageNumber} av {total}")
        self.setFont(regular, 7)
        for index, line in enumerate(self._footer):
            self.drawString(INSET, (10 + 3.2 * (len(self._footer) - 1 - index)) * mm, printable(line))


def _logo_reader(png: bytes | None) -> ImageReader | None:
    """The company's logo for the header; None without one, or if the
    stored image cannot be read (the document is still made)."""
    if not png:
        return None
    try:
        reader = ImageReader(io.BytesIO(png))
        reader.getSize()
        return reader
    except Exception:  # noqa: BLE001 (a broken logo must not stop the PDF)
        logger.warning("The company logo could not be read; the PDF is made without it")
        return None


def _render(story: list, header: tuple[str, str, str], title: str, footer: tuple[str, ...] = (),
            logo: bytes | None = None) -> bytes:
    buffer = io.BytesIO()
    reader = _logo_reader(logo)
    top = (HEADER_WITH_LOGO if reader is not None else HEADER_PLAIN) + 6 * mm
    document = SimpleDocTemplate(
        buffer, pagesize=A4, leftMargin=MARGIN, rightMargin=MARGIN,
        topMargin=top, bottomMargin=(16 + 3.2 * len(footer)) * mm, title=printable(title),
        author=printable(header[0]), creator="Fältkoll",
    )
    document.build(story, canvasmaker=partial(_NumberedCanvas, header=header, footer=footer, logo=reader))
    return buffer.getvalue()


def _grid(rows: list[list], widths: list[float], header: bool = True) -> Table:
    table = Table(rows, colWidths=widths, repeatRows=1 if header else 0)
    style = [
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 3),
        ("RIGHTPADDING", (0, 0), (-1, -1), 3),
        ("TOPPADDING", (0, 0), (-1, -1), 3),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
        ("LINEBELOW", (0, 0), (-1, -1), 0.4, LINE),
    ]
    if header:
        style.append(("LINEBELOW", (0, 0), (-1, 0), 0.8, colors.black))
    table.setStyle(TableStyle(style))
    return table


def _two_columns(left: list, right: list) -> Table:
    table = Table([[left, right]], colWidths=[CONTENT_WIDTH / 2, CONTENT_WIDTH / 2])
    table.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
        ("RIGHTPADDING", (0, 0), (-1, -1), 6),
    ]))
    return table


def _machine_lines(machine, style) -> list:
    if machine is None:
        return [_p("Ingen maskin angiven", style)]
    details = []
    if machine.registration_number:
        details.append(f"Reg.nr {machine.registration_number}")
    if machine.year:
        details.append(f"Årsmodell {machine.year}")
    return [_p(f"{machine.machine_number} {machine.model}", style)] + (
        [_p(" · ".join(details), style)] if details else []
    )


def _customer_lines(name, org_number, address, phone, email, style) -> list:
    if not name:
        return [_p("Ingen kund angiven", style)]
    lines = [_p(name, style)]
    for value in (org_number and f"Org.nr {org_number}", address, phone, email):
        if value:
            lines.append(_p(value, style))
    return lines


def _emails(db: Session, user_ids: set) -> dict[uuid.UUID, str]:
    ids = {user_id for user_id in user_ids if user_id is not None}
    if not ids:
        return {}
    return dict(db.execute(select(UserDB.id, UserDB.email).where(UserDB.id.in_(ids))).all())


def _photo(tenant_id: uuid.UUID, photo, width: float, styles) -> list:
    """The photo scaled to the column, with its kind and caption; a line
    saying so if the file is gone from the server."""
    caption = PHOTO_TEXT.get(photo.kind, photo.kind) + (f": {photo.caption}" if photo.caption else "")
    path = photo_dir(tenant_id) / photo.file_name
    if not path.is_file():
        return [_p(f"{caption} (bilden saknas på servern)", styles["small"])]
    with PILImage.open(path) as source:
        picture = source.convert("RGB")
    picture.thumbnail((PHOTO_PIXELS, PHOTO_PIXELS))
    data = io.BytesIO()
    picture.save(data, format="JPEG", quality=82)
    data.seek(0)
    height = width * picture.height / picture.width
    max_height = 95 * mm
    if height > max_height:
        width, height = width * max_height / height, max_height
    return [Image(data, width=width, height=height), _p(caption, styles["small"])]


# -------------------------
# Service report
# -------------------------

def _seller(db: Session, tenant_id: uuid.UUID) -> tuple[str, dict, tuple[str, ...]]:
    """The company's name for the header, its details, and the footer lines
    with "[FYLL I: ...]" for whatever is not given."""
    details = billing.company_details(db, tenant_id)
    name = details["legal_name"] or tenant_name(db, tenant_id)
    return name, details, tuple(billing.seller_lines(details, name))


def service_report(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID) -> tuple[bytes, str]:
    """The service report and its file name. For the customer: no prices,
    no purchase prices, no internal text versions."""
    detail = work_order_service.detail(db, tenant_id, work_order_id)
    order = detail["work_order"]
    customer, machine = detail["customer"], detail["machine"]
    styles = _styles()
    company, _, footer = _seller(db, tenant_id)
    people = _emails(db, {session["user_id"] for session in detail["sessions"]} | {order.completed_by})

    story: list = [_p("Servicerapport", styles["title"]), Spacer(0, 2 * mm)]
    done = order.status in ("completed", "invoiced")
    state = f"klar {day(order.completed_at)}" if done and order.completed_at else STATUS_TEXT.get(
        order.status, order.status,
    ).lower()
    story.append(_p(f"Arbetsorder {order.order_number} · {state}", styles["body"]))
    if not done:
        story.append(_p("Arbetet är inte klart. Rapporten visar läget just nu.", styles["warn"]))
    story.append(Spacer(0, 5 * mm))
    story.append(_two_columns(
        [_p("KUND", styles["label"])] + _customer_lines(
            customer.name if customer else None, customer.org_number if customer else None,
            customer.address if customer else None, customer.phone if customer else None, None, styles["body"],
        ),
        [_p("MASKIN", styles["label"])] + _machine_lines(machine, styles["body"]),
    ))

    if order.description:
        story += [_p("Uppdrag", styles["heading"]), _p(order.description, styles["body"])]
    story += [
        _p("Utfört arbete", styles["heading"]),
        _p(order.work_text or "Ingen text om arbetet ännu.", styles["body"]),
    ]

    # Time: when, how long, by whom.
    sessions = [session for session in detail["sessions"] if session["started_at"] is not None]
    worked = sum(session["seconds"] for session in detail["sessions"])
    technicians = sorted({people[s["user_id"]] for s in detail["sessions"] if s["user_id"] in people})
    time_lines = []
    if sessions:
        time_lines.append(f"Påbörjat {moment(min(s['started_at'] for s in sessions))}")
    if order.completed_at:
        time_lines.append(f"klart {moment(order.completed_at)}")
    summary = ", ".join(time_lines)
    worked_text = f"Arbetad tid {hours_text(worked)}"
    if done and order.billed_hours is not None:
        worked_text += f", debiterad tid {quantity(order.billed_hours, 'h')}"
    story += [
        _p("Arbetstid", styles["heading"]),
        _p(f"{summary}. {worked_text}." if summary else f"{worked_text}.", styles["body"]),
    ]
    if technicians:
        story.append(_p("Tekniker: " + ", ".join(technicians), styles["body"]))

    # Parts fitted, with their batches and serial numbers.
    story.append(_p("Material", styles["heading"]))
    if detail["lines"]:
        rows = [[_p("Artikelnr", styles["head"]), _p("Benämning", styles["head"]),
                 _p("Batch / serienummer", styles["head"]), _p("Antal", styles["head_right"])]]
        for line in detail["lines"]:
            lots = ", ".join(
                lot["number"] + (f" (bäst före {lot['best_before'].isoformat()})" if lot["best_before"] else "")
                for lot in line["lots"]
            )
            rows.append([
                _p(line["article_number"], styles["cell"]), _p(line["name"], styles["cell"]),
                _p(lots or "–", styles["cell"]), _p(quantity(line["quantity"], line["unit"]), styles["cell_right"]),
            ])
        story.append(_grid(rows, [30 * mm, 70 * mm, CONTENT_WIDTH - 125 * mm, 25 * mm]))
    else:
        story.append(_p("Inget material.", styles["body"]))

    if detail["charges"]:
        story.append(_p("Resor", styles["heading"]))
        units = {"travel_time": "h", "callout": "st", "mileage": "km"}
        rows = [[_p("Typ", styles["head"]), _p("Notering", styles["head"]), _p("Antal", styles["head_right"])]]
        for charge in detail["charges"]:
            rows.append([
                _p(CHARGE_TEXT.get(charge["kind"], charge["kind"]), styles["cell"]),
                _p(charge["note"] or "–", styles["cell"]),
                _p(quantity(charge["quantity"], units.get(charge["kind"], "")), styles["cell_right"]),
            ])
        story.append(_grid(rows, [35 * mm, CONTENT_WIDTH - 60 * mm, 25 * mm]))

    if detail["photos"]:
        story.append(_p("Foton", styles["heading"]))
        column = (CONTENT_WIDTH - 6 * mm) / 2
        cells = [_photo(tenant_id, photo, column, styles) for photo in detail["photos"]]
        rows = [cells[index:index + 2] for index in range(0, len(cells), 2)]
        if len(rows[-1]) == 1:
            rows[-1].append("")
        grid = Table(rows, colWidths=[column + 3 * mm, column + 3 * mm])
        grid.setStyle(TableStyle([
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("LEFTPADDING", (0, 0), (-1, -1), 0),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
        ]))
        story.append(grid)

    signature = Table(
        [["", ""], [_p("Kundens underskrift", styles["small"]), _p("Namnförtydligande", styles["small"])]],
        colWidths=[CONTENT_WIDTH / 2 - 5 * mm, CONTENT_WIDTH / 2 - 5 * mm],
        rowHeights=[14 * mm, None], hAlign="LEFT",
    )
    signature.setStyle(TableStyle([
        ("LINEBELOW", (0, 0), (0, 0), 0.6, colors.black),
        ("LINEBELOW", (1, 0), (1, 0), 0.6, colors.black),
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
        ("RIGHTPADDING", (0, 0), (-1, -1), 10 * mm),
    ]))
    story += [Spacer(0, 8 * mm), KeepTogether([signature])]

    reference = f"Arbetsorder {order.order_number}"
    pdf = _render(story, (company, "Servicerapport", reference), f"Servicerapport {order.order_number}", footer,
                  billing.company_logo(db, tenant_id))
    return pdf, f"servicerapport-{order.order_number}.pdf"


# -------------------------
# Invoice basis
# -------------------------

def _facts_table(facts: list[tuple[str, str]], styles) -> Table:
    """Labelled values side by side, one column each."""
    width = CONTENT_WIDTH / len(facts)
    table = Table([[[_p(label, styles["label"]), _p(value, styles["body"])] for label, value in facts]],
                  colWidths=[width] * len(facts))
    table.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
        ("RIGHTPADDING", (0, 0), (-1, -1), 6),
    ]))
    return table


def _basis_row(line: dict, styles) -> list:
    name = line["description"] + (f" ({line['article_number']})" if line["article_number"] else "")
    discount = Decimal(line["discount_percent"])
    return [
        _p(name, styles["cell"]),
        _p(quantity(line["quantity"], line["unit"]), styles["cell_right"]),
        _p(money(line["unit_price"]) if line["unit_price"] is not None else "pris saknas", styles["cell_right"]),
        _p(percent(discount) if discount > 0 else "", styles["cell_right"]),
        _p(money(line["amount"]) if line["amount"] is not None else "pris saknas", styles["cell_right"]),
    ]


def invoice_basis(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID) -> tuple[bytes, str]:
    """The invoice basis with the VAT specification, and its file name.
    Frozen once invoiced; before that marked as preliminary."""
    detail = work_order_service.detail(db, tenant_id, work_order_id)
    order, basis = detail["work_order"], detail["basis"]
    styles = _styles()
    company, seller, footer = _seller(db, tenant_id)
    billed = basis.get("billed_to")
    customer, machine = detail["customer"], detail["machine"]

    story: list = [_p("Fakturaunderlag", styles["title"]), Spacer(0, 2 * mm)]
    if basis["frozen"]:
        story.append(_p(f"Arbetsorder {order.order_number} · fakturerad {day(basis['created_at'])}", styles["body"]))
    else:
        story.append(_p(f"Arbetsorder {order.order_number} · {day(now())}", styles["body"]))
        story.append(_p("Preliminärt: ordern är inte fakturerad, och priserna kan ändras.", styles["warn"]))
    story.append(Spacer(0, 5 * mm))

    if billed is not None:
        party = _customer_lines(billed["customer_name"], billed["customer_org_number"],
                                billed["customer_address"], None, billed["customer_email"], styles["body"])
        terms = billed["customer_terms"]
        machine_lines = [_p(billed["machine"] or "Ingen maskin angiven", styles["body"])]
        work_text = billed["work_text"]
    else:
        party = _customer_lines(
            customer.name if customer else None, customer.org_number if customer else None,
            customer.address if customer else None, None, customer.email if customer else None, styles["body"],
        )
        terms = customer.terms if customer else None
        machine_lines = _machine_lines(machine, styles["body"])
        work_text = order.work_text
    facts = detail["invoice_facts"]
    if facts["customer_number"]:
        party.insert(1, _p(f"Kundnr {facts['customer_number']}", styles["body"]))
    if facts["customer_reference"]:
        party.append(_p(f"Er referens: {facts['customer_reference']}", styles["body"]))
    story.append(_two_columns(
        [_p("FAKTURERAS TILL", styles["label"])] + party,
        [_p("MASKIN", styles["label"])] + machine_lines,
    ))
    # When, by whom and on what terms: what the person who invoices asks
    # about when it is missing.
    story += [Spacer(0, 4 * mm), _facts_table([
        ("UTFÖRT", work_days_text(facts) or "–"),
        ("TEKNIKER", ", ".join(facts["technicians"]) or "–"),
        ("BETALNINGSVILLKOR", terms or seller["payment_terms"] or billing.COMPANY_FIELDS["payment_terms"]),
    ], styles)]
    if facts["order_text"]:
        story += [_p("Beställning", styles["heading"]), _p(facts["order_text"], styles["body"])]
    story += [_p("Utfört arbete", styles["heading"]), _p(work_text or "–", styles["body"])]

    story.append(_p("Rader", styles["heading"]))
    rows = [[
        _p("Benämning", styles["head"]), _p("Antal", styles["head_right"]),
        _p("À-pris", styles["head_right"]), _p("Rabatt", styles["head_right"]),
        _p("Belopp", styles["head_right"]),
    ]]
    category_rows = []
    for group in grouped_lines(basis["lines"]):
        # The work is one row and needs no heading; travel and material get
        # theirs with the subtotal.
        if group["category"] != "labor":
            category_rows.append(len(rows))
            rows.append([
                _p(group["title"], styles["category"]), "", "", "",
                _p(money(group["subtotal"]), styles["category_right"]),
            ])
        for line in group["lines"]:
            rows.append(_basis_row(line, styles))
    table = _grid(rows, [CONTENT_WIDTH - 110 * mm, 25 * mm, 30 * mm, 20 * mm, 35 * mm])
    for index in category_rows:
        table.setStyle(TableStyle([
            ("SPAN", (0, index), (3, index)),
            ("TOPPADDING", (0, index), (-1, index), 7),
            ("BACKGROUND", (0, index), (-1, index), colors.HexColor("#f2f4f7")),
        ]))
    story.append(table)
    if basis["unpriced"]:
        story += [Spacer(0, 2 * mm), _p(
            f"{basis['unpriced']} rad(er) saknar pris och ingår inte i summan.", styles["warn"],
        )]

    vat = Decimal(basis["vat_percent"])
    story += [_p("Momsspecifikation", styles["heading"]), _grid([
        [_p("Momssats", styles["head"]), _p("Underlag", styles["head_right"]), _p("Moms", styles["head_right"])],
        [_p(percent(vat), styles["cell"]), _p(money(basis["net_amount"]), styles["cell_right"]),
         _p(money(basis["vat_amount"]), styles["cell_right"])],
    ], [CONTENT_WIDTH - 70 * mm, 35 * mm, 35 * mm])]

    totals = Table([
        [_p("Summa exklusive moms", styles["body"]), _p(money(basis["net_amount"]), styles["cell_right"])],
        [_p(f"Moms {percent(vat)}", styles["body"]), _p(money(basis["vat_amount"]), styles["cell_right"])],
        [_p("Att betala", styles["total"]), _p(money(basis["total_amount"]), styles["total"])],
    ], colWidths=[CONTENT_WIDTH - 40 * mm, 40 * mm])
    totals.setStyle(TableStyle([
        ("LINEABOVE", (0, 2), (-1, 2), 0.8, colors.black),
        ("LEFTPADDING", (0, 0), (-1, -1), 3),
        ("RIGHTPADDING", (0, 0), (-1, -1), 3),
    ]))
    story += [Spacer(0, 4 * mm), KeepTogether([totals]), Spacer(0, 6 * mm), _p(
        "Underlag för fakturering. Fakturan skickas separat.", styles["small"],
    )]

    reference = f"Arbetsorder {order.order_number}"
    pdf = _render(story, (company, "Fakturaunderlag", reference), f"Fakturaunderlag {order.order_number}", footer,
                  billing.company_logo(db, tenant_id))
    return pdf, f"fakturaunderlag-{order.order_number}.pdf"


# -------------------------
# Job sheet (arbetsorder) for the technician
# -------------------------

PRIORITY_TEXT = {"low": "Låg", "normal": "Normal", "high": "Hög", "urgent": "Akut"}


def job_sheet(db: Session, tenant_id: uuid.UUID, work_order_id: uuid.UUID) -> tuple[bytes, str]:
    """What the technician needs before going out: where, who to call, the
    machine, the task, the material planned and what was done on the
    machine before. No prices."""
    detail = work_order_service.detail(db, tenant_id, work_order_id)
    order = detail["work_order"]
    customer, machine = detail["customer"], detail["machine"]
    styles = _styles()
    company, _, footer = _seller(db, tenant_id)
    people = _emails(db, {order.assigned_to})

    story: list = [_p("Arbetsorder", styles["title"]), Spacer(0, 2 * mm)]
    facts = [
        ("ORDER", order.order_number),
        ("PLANERAD", order.planned_date.isoformat() if order.planned_date else "Ingen dag satt"),
        ("PRIORITET", PRIORITY_TEXT.get(order.priority, order.priority)),
        ("TEKNIKER", people.get(order.assigned_to, "Ej tilldelad")),
    ]
    story += [_facts_table(facts, styles), Spacer(0, 5 * mm)]
    story.append(_two_columns(
        [_p("KUND OCH PLATS", styles["label"])] + _customer_lines(
            customer.name if customer else None, None,
            customer.address if customer else None, customer.phone if customer else None,
            customer.email if customer else None, styles["body"],
        ),
        [_p("MASKIN", styles["label"])] + _machine_lines(machine, styles["body"])
        + ([_p(machine.notes, styles["small"])] if machine is not None and machine.notes else []),
    ))
    if order.customer_reference:
        story += [Spacer(0, 2 * mm), _p(f"Er referens: {order.customer_reference}", styles["body"])]

    story += [_p("Uppdrag", styles["heading"]), _p(order.description or "Ingen beskrivning.", styles["body"])]

    planned = refill_service.planned_parts(db, tenant_id, order.id)
    story.append(_p("Planerat material", styles["heading"]))
    if planned:
        rows = [[_p("Artikelnr", styles["head"]), _p("Benämning", styles["head"]), _p("Antal", styles["head_right"])]]
        for line in planned:
            rows.append([
                _p(line["article_number"], styles["cell"]), _p(line["name"], styles["cell"]),
                _p(quantity(line["quantity"], line["unit"]), styles["cell_right"]),
            ])
        story.append(_grid(rows, [35 * mm, CONTENT_WIDTH - 60 * mm, 25 * mm]))
    else:
        story.append(_p("Inget planerat material.", styles["body"]))

    history = detail["machine_history"][:3]
    if history:
        story.append(_p("Senast på maskinen", styles["heading"]))
        rows = [[_p("Klart", styles["head"]), _p("Order", styles["head"]), _p("Utfört", styles["head"])]]
        for entry in history:
            rows.append([
                _p(day(entry["completed_at"]) if entry.get("completed_at") else "–", styles["cell"]),
                _p(entry["order_number"], styles["cell"]),
                _p(entry.get("text") or "–", styles["cell"]),
            ])
        story.append(_grid(rows, [25 * mm, 20 * mm, CONTENT_WIDTH - 45 * mm]))

    story += [
        Spacer(0, 6 * mm),
        _p("Öppna jobbet i appen för att starta klockan, ta ut material och skriva vad som gjordes.", styles["small"]),
    ]
    reference = f"Arbetsorder {order.order_number}"
    pdf = _render(story, (company, "Arbetsorder", reference), f"Arbetsorder {order.order_number}", footer,
                  billing.company_logo(db, tenant_id))
    return pdf, f"arbetsorder-{order.order_number}.pdf"
