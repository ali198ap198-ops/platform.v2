"""E-mail from the app: documents as PDF attachments to customers and
technicians, and a day's job sheets to every technician."""

from datetime import date

import pytest

from app.core.config import settings
from app.workshop import mail

from test_billing import audit, finished_job, ok
from test_jobs import make_machine
from test_locations import new_shop


@pytest.fixture
def shop(client):
    return new_shop(client)


@pytest.fixture(autouse=True)
def outbox(monkeypatch):
    """No mail server: every mail lands in mail.OUTBOX."""
    monkeypatch.setattr(settings, "SMTP_HOST", "")
    mail.OUTBOX.clear()
    yield mail.OUTBOX
    mail.OUTBOX.clear()


def attachments(message) -> list[tuple[str, bytes]]:
    return [(part.get_filename(), part.get_content()) for part in message.iter_attachments()]


def test_the_office_mails_the_invoice_basis_to_the_customer(shop, outbox):
    _, users, as_ = shop
    _, machine = make_machine(as_)
    order = finished_job(as_, users, machine_id=machine["id"])
    ok(as_("office").put("/workshop/company-details", json={
        "legal_name": "Mejlverkstan AB", "email": "faktura@mejlverkstan.example", "phone": "010-123 45 67",
    }))
    sent = ok(as_("office").post(f"/workshop/work-orders/{order['id']}/email", json={
        "document": "invoice_basis", "to": ["Ekonomi@Kund.example", "ekonomi@kund.example"],
    }))
    assert sent == {"sent_to": ["ekonomi@kund.example"], "mode": "log"}

    message = outbox[-1]
    assert message["To"] == "ekonomi@kund.example"
    assert message["Subject"] == f"Fakturaunderlag {order['order_number']} från Mejlverkstan AB"
    assert "Mejlverkstan AB" in message["From"]
    assert message["Reply-To"] == "faktura@mejlverkstan.example"
    body = message.get_body().get_content()
    assert "Fakturan skickas separat" in body and "010-123 45 67" in body
    [(name, content)] = attachments(message)
    assert name == f"fakturaunderlag-{order['order_number']}.pdf"
    assert content.startswith(b"%PDF-")

    [entry] = audit(as_, "work_order.emailed")
    assert entry["details"] == {"order_number": order["order_number"], "document": "invoice_basis",
                                "to": ["ekonomi@kund.example"]}


def test_who_may_send_what(shop, outbox):
    _, users, as_ = shop
    order = finished_job(as_, users)
    path = f"/workshop/work-orders/{order['id']}/email"
    # Prices only from those who invoice.
    assert as_("tech").post(path, json={"document": "invoice_basis", "to": ["a@b.se"]}).status_code == 403
    # The technician may send the customer the service report.
    ok(as_("tech").post(path, json={"document": "service_report", "to": ["kund@b.se"], "message": "Tack för idag!"}))
    assert "Tack för idag!" in outbox[-1].get_body().get_content()
    # Job sheets are sent by those who plan.
    assert as_("tech").post(path, json={"document": "job_sheet", "to": ["a@b.se"]}).status_code == 403
    assert as_("viewer").post(path, json={"document": "service_report", "to": ["a@b.se"]}).status_code == 403
    # Not an address, or none at all.
    assert as_("office").post(path, json={"document": "job_sheet", "to": ["inte en adress"]}).status_code == 422
    assert as_("office").post(path, json={"document": "job_sheet", "to": []}).status_code == 422
    assert len(outbox) == 1


def test_in_production_without_a_mail_server_nothing_is_sent(shop, outbox, monkeypatch):
    _, users, as_ = shop
    order = finished_job(as_, users)
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    assert ok(as_("office").get("/workshop/email-status")) == {"enabled": False, "mode": "off"}
    response = as_("office").post(f"/workshop/work-orders/{order['id']}/email",
                                  json={"document": "service_report", "to": ["kund@b.se"]})
    assert response.status_code == 503
    assert len(outbox) == 0
    assert audit(as_, "work_order.emailed") == []


def test_a_refused_mail_server_gives_a_clear_error(shop, monkeypatch):
    _, users, as_ = shop
    order = finished_job(as_, users)
    monkeypatch.setattr(settings, "SMTP_HOST", "127.0.0.1")
    monkeypatch.setattr(settings, "SMTP_PORT", 9)
    monkeypatch.setattr(settings, "SMTP_TIMEOUT_SECONDS", 2)
    response = as_("office").post(f"/workshop/work-orders/{order['id']}/email",
                                  json={"document": "service_report", "to": ["kund@b.se"]})
    assert response.status_code == 503
    assert audit(as_, "work_order.emailed") == []


def test_the_job_sheet_has_what_the_technician_needs_and_no_prices(shop):
    _, users, as_ = shop
    _, machine = make_machine(as_)
    order = ok(as_("office").post("/workshop/work-orders", json={
        "machine_id": machine["id"], "description": "Läcker hydraulolja vid skopan.",
        "assigned_to": str(users["tech"]), "planned_date": "2026-12-21", "priority": "high",
    }), 201)
    response = as_("tech").get(f"/workshop/work-orders/{order['id']}/job-sheet.pdf")
    assert response.status_code == 200
    import pymupdf
    with pymupdf.open(stream=response.content, filetype="pdf") as pdf:
        text = " ".join(" ".join(page.get_text() for page in pdf).split())
    for expected in ("Arbetsorder", "Läcker hydraulolja vid skopan.", "Industrivägen 4", "070-174 06 11",
                     "MK-1042 Volvo L60H", "2026-12-21", "Hög"):
        assert expected in text, expected
    assert " kr" not in text


def test_each_technician_gets_their_days_job_sheets_in_one_mail(shop, outbox):
    _, users, as_ = shop
    _, machine = make_machine(as_)
    day = "2026-12-22"

    def plan(who, description, planned=day):
        return ok(as_("office").post("/workshop/work-orders", json={
            "machine_id": machine["id"], "description": description, "planned_date": planned,
            "assigned_to": str(users[who]) if who else None,
        }), 201)

    first, second = plan("tech", "Service"), plan("tech", "Byt filter")
    other = plan("tech2", "Hydraulik")
    plan(None, "Ledigt jobb")
    plan("tech", "Annan dag", planned="2026-12-23")

    assert as_("tech").post("/workshop/work-orders/email-day-sheets", json={"day": day}).status_code == 403
    result = ok(as_("office").post("/workshop/work-orders/email-day-sheets", json={"day": day}))
    assert result["unassigned"] == 1
    assert sorted(len(entry["orders"]) for entry in result["sent"]) == [1, 2]
    assert len(outbox) == 2
    by_order_count = {len(attachments(message)): message for message in outbox}
    names = sorted(name for name, _ in attachments(by_order_count[2]))
    assert names == sorted([f"arbetsorder-{first['order_number']}.pdf", f"arbetsorder-{second['order_number']}.pdf"])
    assert attachments(by_order_count[1])[0][0] == f"arbetsorder-{other['order_number']}.pdf"
    assert by_order_count[2]["Subject"].startswith(f"Dina jobb {date(2026, 12, 22).isoformat()}")
    assert len(audit(as_, "work_order.emailed")) == 3
