"""E-mail from the app: a document as a PDF attachment, to a customer or
a technician.

Sent over SMTP (SMTP_* in the settings) while the request waits, so the
office sees at once whether it went. Without SMTP_HOST, outside
production, a mail is written to the log and kept in OUTBOX instead (for
development and the tests); in production sending is off and the app
says so.

The sender shown is the company ("Verkstaden AB <noreply@havra.se>") and
replies go to the company's own e-mail from Företaget, so a customer who
answers reaches the workshop, not the platform.
"""

import logging
import smtplib
import ssl

from collections import deque
from email.message import EmailMessage
from email.utils import formataddr, make_msgid

from fastapi import HTTPException, status

from app.core.config import settings

logger = logging.getLogger(__name__)

# What was "sent" without an SMTP server: newest last.
OUTBOX: deque[EmailMessage] = deque(maxlen=50)

NOT_CONFIGURED = "E-mail is not set up on the server"
SEND_FAILED = "The e-mail could not be sent. Try again in a while."


def mode() -> str:
    """"smtp", "log" (development without a server) or "off"."""
    if settings.SMTP_HOST:
        return "smtp"
    return "off" if settings.ENVIRONMENT == "production" else "log"


def sender_address() -> str:
    return settings.MAIL_FROM or "noreply@localhost"


def build(*, sender_name: str, reply_to: str | None, to: list[str], subject: str, text: str,
          attachment: tuple[bytes, str] | None = None) -> EmailMessage:
    message = EmailMessage()
    message["From"] = formataddr((sender_name, sender_address()))
    message["To"] = ", ".join(to)
    if reply_to:
        message["Reply-To"] = reply_to
    message["Subject"] = subject
    message["Message-ID"] = make_msgid(domain=sender_address().rpartition("@")[2] or None)
    message.set_content(text)
    if attachment is not None:
        content, file_name = attachment
        message.add_attachment(content, maintype="application", subtype="pdf", filename=file_name)
    return message


def send(message: EmailMessage) -> None:
    """Send it, or raise 503 when e-mail is off or the server refused."""
    current = mode()
    if current == "off":
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=NOT_CONFIGURED)
    if current == "log":
        OUTBOX.append(message)
        logger.info("E-mail not sent (no SMTP_HOST): to %s, subject %r", message["To"], message["Subject"])
        return
    try:
        if settings.SMTP_SECURITY == "ssl":
            server: smtplib.SMTP = smtplib.SMTP_SSL(
                settings.SMTP_HOST, settings.SMTP_PORT, timeout=settings.SMTP_TIMEOUT_SECONDS,
                context=ssl.create_default_context(),
            )
        else:
            server = smtplib.SMTP(settings.SMTP_HOST, settings.SMTP_PORT, timeout=settings.SMTP_TIMEOUT_SECONDS)
        with server:
            if settings.SMTP_SECURITY == "starttls":
                server.starttls(context=ssl.create_default_context())
            if settings.SMTP_USERNAME:
                server.login(settings.SMTP_USERNAME, settings.SMTP_PASSWORD)
            server.send_message(message)
    except (smtplib.SMTPException, OSError) as error:
        logger.warning("E-mail to %s failed: %s", message["To"], type(error).__name__)
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=SEND_FAILED) from error
