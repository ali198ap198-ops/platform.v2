"""The server administration commands in app/manage.py."""

import io

import pytest
from sqlalchemy import select

from conftest import TestingSessionLocal

from app import manage
from app.security.models import UserDB
from app.security.password import verify_password
from app.tenants.db_models import TenantDB


PASSWORD = "Rätt-långt-lösen-2026"


class Piped(io.StringIO):
    def isatty(self):
        return False


class Terminal(io.StringIO):
    def isatty(self):
        return True


def run(args, stdin_text=f"{PASSWORD}\n", prompt=None):
    stdin = Terminal() if prompt else Piped(stdin_text)
    return manage.main(args, session_factory=TestingSessionLocal, stdin=stdin,
                       prompt=prompt or (lambda _: ""))


def users(db):
    return db.scalars(select(UserDB).order_by(UserDB.email)).all()


def test_create_platform_admin_from_stdin(db_session, capsys):
    assert run(["create-platform-admin", "--email", " IT@Example.se "]) == 0

    [admin] = users(db_session)
    assert admin.email == "it@example.se"
    assert admin.role == "platform_admin"
    assert admin.tenant_id is None
    assert verify_password(PASSWORD, admin.hashed_password)
    assert PASSWORD not in capsys.readouterr().out


def test_create_tenant_with_its_first_admin(client, db_session):
    assert run(["create-tenant", "--name", "Verkstaden AB", "--slug", "verkstaden",
                "--admin-email", "chef@verkstaden.se"]) == 0

    tenant = db_session.scalar(select(TenantDB))
    assert (tenant.name, tenant.slug, tenant.is_active) == ("Verkstaden AB", "verkstaden", True)
    admin = db_session.scalar(select(UserDB).where(UserDB.email == "chef@verkstaden.se"))
    assert admin.role == "customer_admin"
    assert admin.tenant_id == tenant.id

    login = client.post("/auth/login", json={"email": "chef@verkstaden.se", "password": PASSWORD})
    assert login.status_code == 200


def test_password_typed_twice_in_a_terminal(db_session):
    answers = iter([PASSWORD, PASSWORD])
    assert run(["create-platform-admin", "--email", "it@example.se"],
               prompt=lambda _: next(answers)) == 0
    assert len(users(db_session)) == 1


def test_different_passwords_in_a_terminal_create_nothing(db_session, capsys):
    answers = iter([PASSWORD, PASSWORD + "x"])
    assert run(["create-platform-admin", "--email", "it@example.se"],
               prompt=lambda _: next(answers)) == 1
    assert "inte likadana" in capsys.readouterr().err
    assert users(db_session) == []


@pytest.mark.parametrize("password", ["", "kort", "aaaaaaaaaaaaaaaa", "it-it-it-it-it-it"])
def test_weak_password_is_refused(db_session, capsys, password):
    assert run(["create-platform-admin", "--email", "it@example.se"],
               stdin_text=password + "\n") == 1
    assert capsys.readouterr().err.startswith("Fel: ")
    assert users(db_session) == []


def test_invalid_email_is_refused(db_session, capsys):
    assert run(["create-platform-admin", "--email", "inte-en-adress"]) == 1
    assert "Ogiltig e-postadress" in capsys.readouterr().err
    assert users(db_session) == []


def test_existing_email_is_refused(db_session, capsys):
    assert run(["create-platform-admin", "--email", "it@example.se"]) == 0
    assert run(["create-tenant", "--name", "Verkstaden AB", "--slug", "verkstaden",
                "--admin-email", "IT@example.se"]) == 1

    assert "finns redan en användare" in capsys.readouterr().err
    assert db_session.scalars(select(TenantDB)).all() == []


@pytest.mark.parametrize("slug", ["Verkstaden", "verk staden", "-verkstaden", "verk--staden",
                                  "verkstäden", "a" * 101])
def test_invalid_slug_is_refused(db_session, capsys, slug):
    assert run(["create-tenant", "--name", "Verkstaden AB", f"--slug={slug}",
                "--admin-email", "chef@verkstaden.se"]) == 1
    assert "Slug" in capsys.readouterr().err
    assert db_session.scalars(select(TenantDB)).all() == []


def test_existing_slug_or_name_is_refused(db_session, capsys):
    assert run(["create-tenant", "--name", "Verkstaden AB", "--slug", "verkstaden",
                "--admin-email", "chef@verkstaden.se"]) == 0
    assert run(["create-tenant", "--name", "Annan AB", "--slug", "verkstaden",
                "--admin-email", "a@annan.se"]) == 1
    assert run(["create-tenant", "--name", "verkstaden ab", "--slug", "annan",
                "--admin-email", "a@annan.se"]) == 1

    errors = capsys.readouterr().err
    assert "slug verkstaden" in errors
    assert "som heter verkstaden ab" in errors
    assert len(db_session.scalars(select(TenantDB)).all()) == 1
    assert len(users(db_session)) == 1


def test_commands_are_recorded_in_the_audit_log(db_session):
    from app.audit.models import AuditLogDB

    assert run(["create-platform-admin", "--email", "it@example.se"]) == 0
    assert run(["create-tenant", "--name", "Verkstaden AB", "--slug", "verkstaden",
                "--admin-email", "chef@verkstaden.se"]) == 0

    log = db_session.scalars(select(AuditLogDB).order_by(AuditLogDB.created_at)).all()
    assert [(e.action, e.actor_id, e.details.get("via")) for e in log] == [
        ("user.created", None, "kommandorad"),
        ("tenant.created", None, "kommandorad"),
        ("user.created", None, "kommandorad"),
    ]
    tenant = db_session.scalar(select(TenantDB))
    assert log[1].tenant_id == log[2].tenant_id == tenant.id
    assert log[2].details["email"] == "chef@verkstaden.se"
