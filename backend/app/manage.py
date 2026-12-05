"""Administration commands for a server, run inside the backend container.

    python -m app.manage create-platform-admin --email it@example.se
    python -m app.manage create-tenant --name "Verkstaden AB" --slug verkstaden \
        --admin-email chef@verkstaden.se

The password is asked for twice when the command runs in a terminal. In a
script, give it on standard input instead (one line), so it never appears
in the process list or the shell history:

    printf '%s\\n' "$PASSWORD" | docker compose exec -T backend \
        python -m app.manage create-platform-admin --email it@example.se
"""

import argparse
import getpass
import re
import sys
from collections.abc import Callable, Sequence

from email_validator import EmailNotValidError, validate_email
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.audit.service import AuditAction, record
from app.database import SessionLocal
from app.security.models import UserDB
from app.security.password import hash_password
from app.security.permissions import UserRole
from app.security.schemas import password_problem
from app.security.session_service import normalize_email
from app.tenants.db_models import TenantDB
from app.workshop.locations_service import ensure_default_location


# Recorded in the audit log as how a change was made; there is no user.
VIA = "kommandorad"

SLUG_PATTERN = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
MAX_SLUG_LENGTH = 100
MAX_NAME_LENGTH = 255


class CommandError(Exception):
    """A problem the person running the command can fix."""


def read_password(email: str, stdin=None, prompt: Callable[[str], str] = getpass.getpass) -> str:
    """The new password: typed twice in a terminal, else one line of stdin."""
    stdin = stdin if stdin is not None else sys.stdin

    if stdin.isatty():
        password = prompt("Lösenord: ")
        if prompt("Upprepa lösenordet: ") != password:
            raise CommandError("Lösenorden är inte likadana.")
    else:
        password = stdin.readline().rstrip("\r\n")

    problem = password_problem(password, email)
    if problem:
        raise CommandError(problem)
    return password


def checked_email(email: str) -> str:
    email = normalize_email(email)
    try:
        validate_email(email, check_deliverability=False)
    except EmailNotValidError as error:
        raise CommandError(f"Ogiltig e-postadress: {error}") from None
    return email


def _require_new_email(db: Session, email: str) -> None:
    if db.scalar(select(UserDB.id).where(UserDB.email == email)) is not None:
        raise CommandError(f"Det finns redan en användare med {email}.")


def create_platform_admin(db: Session, email: str, password: str) -> UserDB:
    _require_new_email(db, email)
    user = UserDB(
        email=email,
        hashed_password=hash_password(password),
        role=UserRole.PLATFORM_ADMIN.value,
        tenant_id=None,
    )
    db.add(user)
    db.flush()
    record(db, AuditAction.USER_CREATED, tenant_id=None, actor_id=None,
           entity_type="user", entity_id=user.id,
           details={"email": email, "role": user.role, "via": VIA})
    db.commit()
    return user


def create_tenant(db: Session, name: str, slug: str, admin_email: str,
                  password: str) -> tuple[TenantDB, UserDB]:
    """A tenant and its first administrator, in one transaction."""
    name = name.strip()
    if not name or len(name) > MAX_NAME_LENGTH:
        raise CommandError(f"Namnet måste vara 1–{MAX_NAME_LENGTH} tecken.")
    if len(slug) > MAX_SLUG_LENGTH or not SLUG_PATTERN.match(slug):
        raise CommandError(
            "Slug får bara innehålla små bokstäver a–z, siffror och bindestreck, "
            f"högst {MAX_SLUG_LENGTH} tecken."
        )
    if db.scalar(select(TenantDB.id).where(TenantDB.slug == slug)) is not None:
        raise CommandError(f"Det finns redan en kundmiljö med slug {slug}.")
    if db.scalar(select(TenantDB.id).where(func.lower(TenantDB.name) == name.lower())) is not None:
        raise CommandError(f"Det finns redan en kundmiljö som heter {name}.")
    _require_new_email(db, admin_email)

    tenant = TenantDB(name=name, slug=slug, is_active=True)
    db.add(tenant)
    db.flush()
    ensure_default_location(db, tenant.id)
    admin = UserDB(
        email=admin_email,
        hashed_password=hash_password(password),
        role=UserRole.CUSTOMER_ADMIN.value,
        tenant_id=tenant.id,
    )
    db.add(admin)
    db.flush()
    record(db, AuditAction.TENANT_CREATED, tenant_id=tenant.id, actor_id=None,
           entity_type="tenant", entity_id=tenant.id,
           details={"name": name, "slug": slug, "via": VIA})
    record(db, AuditAction.USER_CREATED, tenant_id=tenant.id, actor_id=None,
           entity_type="user", entity_id=admin.id,
           details={"email": admin_email, "role": admin.role, "via": VIA})
    db.commit()
    return tenant, admin


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m app.manage", description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)

    admin = commands.add_parser("create-platform-admin",
                                help="Skapa en plattformsadministratör (skapar kundmiljöer).")
    admin.add_argument("--email", required=True)

    tenant = commands.add_parser("create-tenant",
                                 help="Skapa en kundmiljö och dess första administratör.")
    tenant.add_argument("--name", required=True, help="Företagets namn")
    tenant.add_argument("--slug", required=True, help="Kort namn, till exempel verkstaden")
    tenant.add_argument("--admin-email", required=True)
    return parser


def main(argv: Sequence[str] | None = None, session_factory=SessionLocal, stdin=None,
         prompt: Callable[[str], str] = getpass.getpass) -> int:
    args = _parser().parse_args(argv)

    try:
        if args.command == "create-platform-admin":
            email = checked_email(args.email)
            password = read_password(email, stdin, prompt)
            with session_factory() as db:
                create_platform_admin(db, email, password)
            print(f"Plattformsadministratören {email} är skapad.")
        else:
            email = checked_email(args.admin_email)
            password = read_password(email, stdin, prompt)
            with session_factory() as db:
                tenant, _ = create_tenant(db, args.name, args.slug, email, password)
                created = f"{tenant.name} ({tenant.slug})"
            print(f"Kundmiljön {created} är skapad med administratören {email}.")
    except CommandError as error:
        print(f"Fel: {error}", file=sys.stderr)
        return 1
    except IntegrityError:
        print("Fel: e-postadressen eller kundmiljön skapades samtidigt av någon annan.",
              file=sys.stderr)
        return 1

    return 0


if __name__ == "__main__":
    sys.exit(main())
