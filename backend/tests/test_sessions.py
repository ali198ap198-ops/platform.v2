"""Signing in and out: tokens, refresh rotation, throttling, passwords."""

import uuid

from datetime import datetime, timedelta, timezone

import jwt
import pytest

from sqlalchemy import select

from conftest import TestingSessionLocal

from app.core.config import settings
from app.security import session_service as session_module
from app.security.auth import ALGORITHM, create_access_token
from app.security.auth_router import REFRESH_COOKIE
from app.security.models import LoginAttemptDB, RefreshTokenDB, UserDB
from app.security.permissions import UserRole
from app.security.user_service import user_service
from app.tenants.db_models import TenantDB


PASSWORD = "TestPassword123!"


def login(client, email="technician@example.com", password=PASSWORD):
    return client.post("/auth/login", json={"email": email, "password": password})


def use_refresh_token(client, token):
    """Replace the client's refresh cookie with `token`."""
    client.cookies.clear()
    client.cookies.set(REFRESH_COOKIE, token, path="/auth")


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


def make_tenant_user(role=UserRole.TECHNICIAN, email=None, active_tenant=True):
    with TestingSessionLocal() as db:
        tenant = TenantDB(
            id=uuid.uuid4(),
            name=f"Firma {uuid.uuid4().hex[:6]}",
            slug=f"firma-{uuid.uuid4().hex[:8]}",
            is_active=active_tenant,
        )
        db.add(tenant)
        db.commit()
        user = user_service.create_user(
            db=db,
            email=email or f"{uuid.uuid4().hex[:8]}@firma.se",
            password=PASSWORD,
            role=role,
            tenant_id=tenant.id,
        )
        return user.email, user.id, tenant.id


# -------------------------
# Login
# -------------------------

def test_login_returns_access_token_and_sets_refresh_cookie(client):
    response = login(client)

    assert response.status_code == 200
    body = response.json()
    assert body["token_type"] == "bearer"
    assert body["expires_in"] == settings.ACCESS_TOKEN_MINUTES * 60
    assert response.headers["cache-control"] == "no-store"

    cookie = response.headers["set-cookie"]
    assert cookie.startswith(f"{REFRESH_COOKIE}=")
    assert "HttpOnly" in cookie
    assert "SameSite=strict" in cookie
    assert "Path=/auth" in cookie

    assert client.get("/auth/me", headers=bearer(body["access_token"])).status_code == 200


def test_login_email_is_case_insensitive(client):
    assert login(client, email="  Technician@Example.COM ").status_code == 200


def test_wrong_password_and_unknown_user_give_the_same_answer(client):
    wrong = login(client, password="WrongPassword123!")
    unknown = login(client, email="nobody@example.com")

    assert wrong.status_code == unknown.status_code == 401
    assert wrong.json() == unknown.json()
    assert "set-cookie" not in wrong.headers


def test_unknown_user_still_spends_hashing_time(client, monkeypatch):
    calls = []
    monkeypatch.setattr(session_module, "spend_verification_time", calls.append)

    login(client, email="nobody@example.com", password="Whatever123456")

    assert calls == ["Whatever123456"]


def test_inactive_user_cannot_log_in(client):
    with TestingSessionLocal() as db:
        user = db.scalar(select(UserDB).where(UserDB.email == "technician@example.com"))
        user.is_active = False
        db.commit()

    assert login(client).status_code == 401


def test_user_of_inactive_tenant_cannot_log_in_or_use_a_token(client):
    email, _, tenant_id = make_tenant_user()
    token = login(client, email=email).json()["access_token"]

    with TestingSessionLocal() as db:
        db.get(TenantDB, tenant_id).is_active = False
        db.commit()

    assert login(client, email=email).status_code == 401
    assert client.get("/auth/me", headers=bearer(token)).status_code == 401


def test_overlong_password_is_refused_before_hashing(client):
    assert login(client, password="x" * 129).status_code == 422


# -------------------------
# Throttling
# -------------------------

def test_repeated_failures_pause_logins_for_that_address(client):
    for _ in range(settings.LOGIN_MAX_FAILURES_PER_EMAIL):
        assert login(client, password="WrongPassword123!").status_code == 401

    paused = login(client)
    assert paused.status_code == 429
    assert 1 <= int(paused.headers["retry-after"]) <= settings.LOGIN_WINDOW_MINUTES * 60

    # Another account from the same address is not affected yet.
    email, _, _ = make_tenant_user()
    assert login(client, email=email).status_code == 200


def test_successful_login_clears_the_failure_count(client):
    for _ in range(settings.LOGIN_MAX_FAILURES_PER_EMAIL - 1):
        login(client, password="WrongPassword123!")
    assert login(client).status_code == 200

    for _ in range(settings.LOGIN_MAX_FAILURES_PER_EMAIL - 1):
        assert login(client, password="WrongPassword123!").status_code == 401
    assert login(client).status_code == 200


def test_failures_outside_the_window_do_not_count(client):
    old = datetime.now(timezone.utc) - timedelta(minutes=settings.LOGIN_WINDOW_MINUTES + 1)
    with TestingSessionLocal() as db:
        for _ in range(settings.LOGIN_MAX_FAILURES_PER_EMAIL):
            db.add(LoginAttemptDB(
                email="technician@example.com", ip_address="testclient",
                succeeded=False, created_at=old,
            ))
        db.commit()

    assert login(client).status_code == 200


def test_many_failures_from_one_ip_pause_every_address(client, monkeypatch):
    monkeypatch.setattr(settings, "LOGIN_MAX_FAILURES_PER_IP", 3)

    for index in range(3):
        login(client, email=f"guess{index}@example.com")

    assert login(client).status_code == 429


def test_attempts_older_than_a_day_are_deleted(client):
    with TestingSessionLocal() as db:
        db.add(LoginAttemptDB(
            email="old@example.com", ip_address="1.2.3.4", succeeded=False,
            created_at=datetime.now(timezone.utc) - timedelta(days=2),
        ))
        db.commit()

    login(client)

    with TestingSessionLocal() as db:
        emails = db.scalars(select(LoginAttemptDB.email)).all()
    assert emails == ["technician@example.com"]


def test_forwarded_for_is_only_trusted_behind_a_configured_proxy(client, monkeypatch):
    spoofed = {"X-Forwarded-For": "203.0.113.9"}
    client.post("/auth/login", json={"email": "a@example.com", "password": "x"}, headers=spoofed)

    monkeypatch.setattr(settings, "TRUSTED_PROXY_HOPS", 1)
    client.post("/auth/login", json={"email": "b@example.com", "password": "x"},
                headers={"X-Forwarded-For": "198.51.100.1, 203.0.113.7"})

    with TestingSessionLocal() as db:
        seen = dict(db.execute(select(LoginAttemptDB.email, LoginAttemptDB.ip_address)).all())
    assert seen == {"a@example.com": "testclient", "b@example.com": "203.0.113.7"}


# -------------------------
# Refresh and logout
# -------------------------

def test_refresh_rotates_the_cookie_and_issues_a_new_access_token(client):
    first = login(client)
    old_cookie = client.cookies.get(REFRESH_COOKIE)

    refreshed = client.post("/auth/refresh")

    assert refreshed.status_code == 200
    assert refreshed.json()["access_token"] != first.json()["access_token"]
    assert client.cookies.get(REFRESH_COOKIE) not in (None, old_cookie)


def test_refresh_without_cookie_is_refused(client):
    assert client.post("/auth/refresh").status_code == 401


def replaced_long_ago():
    """Move every replacement back to before the reuse grace period."""
    with TestingSessionLocal() as db:
        earlier = datetime.now(timezone.utc) - session_module.REFRESH_REUSE_GRACE - timedelta(seconds=1)
        for row in db.scalars(select(RefreshTokenDB).where(RefreshTokenDB.revoked_at.is_not(None))):
            row.revoked_at = earlier
        db.commit()


def test_a_reused_refresh_token_ends_every_session_of_the_user(client):
    login(client)
    stolen = client.cookies.get(REFRESH_COOKIE)
    assert client.post("/auth/refresh").status_code == 200
    current = client.cookies.get(REFRESH_COOKIE)
    replaced_long_ago()

    use_refresh_token(client, stolen)
    reused = client.post("/auth/refresh")
    assert reused.status_code == 401
    assert f"{REFRESH_COOKIE}=" in reused.headers["set-cookie"]  # cookie cleared

    use_refresh_token(client, current)
    assert client.post("/auth/refresh").status_code == 401


def test_two_tabs_refreshing_at_once_both_stay_signed_in(client):
    login(client)
    shared = client.cookies.get(REFRESH_COOKIE)
    first = client.post("/auth/refresh")
    assert first.status_code == 200
    first_tab = first.cookies.get(REFRESH_COOKIE)

    # The second tab sent the same cookie a moment later.
    use_refresh_token(client, shared)
    second = client.post("/auth/refresh")
    assert second.status_code == 200
    second_tab = second.cookies.get(REFRESH_COOKIE)
    assert second_tab not in (None, shared, first_tab)

    with TestingSessionLocal() as db:
        original = db.scalar(select(RefreshTokenDB).where(
            RefreshTokenDB.token_hash == session_module._hash_token(shared)))
        replacement = db.scalar(select(RefreshTokenDB).where(
            RefreshTokenDB.token_hash == session_module._hash_token(first_tab)))
        assert original.replaced_by_id == replacement.id

    for token in (first_tab, second_tab):
        use_refresh_token(client, token)
        assert client.post("/auth/refresh").status_code == 200


def test_a_reused_token_whose_replacement_was_signed_out_ends_every_session(client):
    login(client)
    old = client.cookies.get(REFRESH_COOKIE)
    assert client.post("/auth/refresh").status_code == 200
    assert client.post("/auth/logout").status_code == 204
    login(client)
    other_session = client.cookies.get(REFRESH_COOKIE)

    use_refresh_token(client, old)
    assert client.post("/auth/refresh").status_code == 401

    use_refresh_token(client, other_session)
    assert client.post("/auth/refresh").status_code == 401


def test_a_reused_token_whose_replacement_was_used_ends_every_session(client):
    login(client)
    old = client.cookies.get(REFRESH_COOKIE)
    assert client.post("/auth/refresh").status_code == 200
    assert client.post("/auth/refresh").status_code == 200
    latest = client.cookies.get(REFRESH_COOKIE)

    use_refresh_token(client, old)
    assert client.post("/auth/refresh").status_code == 401

    use_refresh_token(client, latest)
    assert client.post("/auth/refresh").status_code == 401


def test_expired_refresh_tokens_are_deleted_at_the_next_login(client):
    login(client)
    with TestingSessionLocal() as db:
        for row in db.scalars(select(RefreshTokenDB)):
            row.expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
        db.commit()

    login(client)

    with TestingSessionLocal() as db:
        remaining = db.scalars(select(RefreshTokenDB)).all()
        assert len(remaining) == 1
        assert remaining[0].expires_at > datetime.now(timezone.utc)


def test_expired_refresh_token_is_refused(client):
    login(client)
    with TestingSessionLocal() as db:
        for row in db.scalars(select(RefreshTokenDB)):
            row.expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
        db.commit()

    assert client.post("/auth/refresh").status_code == 401


def test_logout_revokes_the_refresh_token(client):
    login(client)
    token = client.cookies.get(REFRESH_COOKIE)

    response = client.post("/auth/logout")
    assert response.status_code == 204

    use_refresh_token(client, token)
    assert client.post("/auth/refresh").status_code == 401


def test_logout_without_a_session_is_harmless(client):
    assert client.post("/auth/logout").status_code == 204


def test_refresh_stops_working_for_a_deactivated_user(client):
    login(client)
    with TestingSessionLocal() as db:
        user = db.scalar(select(UserDB).where(UserDB.email == "technician@example.com"))
        user.is_active = False
        db.commit()

    assert client.post("/auth/refresh").status_code == 401


def test_refresh_tokens_are_stored_only_as_hashes(client):
    login(client)
    token = client.cookies.get(REFRESH_COOKIE)

    with TestingSessionLocal() as db:
        stored = db.scalars(select(RefreshTokenDB.token_hash)).all()

    assert len(stored) == 1 and token not in stored and len(stored[0]) == 64


# -------------------------
# Access tokens
# -------------------------

def test_token_without_type_claim_is_refused(client):
    with TestingSessionLocal() as db:
        user_id = db.scalar(select(UserDB.id).where(UserDB.email == "technician@example.com"))
    now = datetime.now(timezone.utc)
    legacy = jwt.encode(
        {"sub": str(user_id), "exp": now + timedelta(minutes=5)},
        settings.JWT_SECRET_KEY, algorithm=ALGORITHM,
    )

    assert client.get("/auth/me", headers=bearer(legacy)).status_code == 401


def test_expired_access_token_is_refused(client, monkeypatch):
    with TestingSessionLocal() as db:
        user_id = db.scalar(select(UserDB.id).where(UserDB.email == "technician@example.com"))
    now = datetime.now(timezone.utc)
    expired = jwt.encode(
        {"sub": str(user_id), "typ": "access", "iat": now - timedelta(hours=1),
         "exp": now - timedelta(minutes=1)},
        settings.JWT_SECRET_KEY, algorithm=ALGORITHM,
    )

    assert client.get("/auth/me", headers=bearer(expired)).status_code == 401


def test_token_signed_with_another_key_is_refused(client):
    with TestingSessionLocal() as db:
        user_id = db.scalar(select(UserDB.id).where(UserDB.email == "technician@example.com"))
    forged = jwt.encode(
        {"sub": str(user_id), "typ": "access", "iat": datetime.now(timezone.utc),
         "exp": datetime.now(timezone.utc) + timedelta(minutes=5)},
        "another-key-that-is-long-enough-0123456789", algorithm=ALGORITHM,
    )

    assert client.get("/auth/me", headers=bearer(forged)).status_code == 401


def test_access_token_lifetime_follows_settings(monkeypatch):
    monkeypatch.setattr(settings, "ACCESS_TOKEN_MINUTES", 7)
    claims = jwt.decode(create_access_token("abc"), settings.JWT_SECRET_KEY, algorithms=[ALGORITHM])

    assert claims["exp"] - claims["iat"] == 7 * 60
    assert claims["typ"] == "access"


# -------------------------
# Passwords
# -------------------------

def test_change_password_signs_out_other_sessions(client):
    access = login(client).json()["access_token"]
    other_session = client.cookies.get(REFRESH_COOKIE)
    login(client)

    changed = client.post(
        "/auth/password",
        json={"current_password": PASSWORD, "new_password": "Nytt-Lösenord-2026"},
        headers=bearer(access),
    )

    assert changed.status_code == 200
    assert login(client, password=PASSWORD).status_code == 401
    assert login(client, password="Nytt-Lösenord-2026").status_code == 200

    use_refresh_token(client, other_session)
    assert client.post("/auth/refresh").status_code == 401


def test_change_password_needs_the_current_password(client):
    access = login(client).json()["access_token"]

    response = client.post(
        "/auth/password",
        json={"current_password": "WrongPassword123!", "new_password": "Nytt-Lösenord-2026"},
        headers=bearer(access),
    )

    assert response.status_code == 403


@pytest.mark.parametrize("new_password", ["kort", "aaaaaaaaaaaaaaaa", "technician-2026-x"])
def test_weak_new_passwords_are_refused(client, new_password):
    access = login(client).json()["access_token"]

    response = client.post(
        "/auth/password",
        json={"current_password": PASSWORD, "new_password": new_password},
        headers=bearer(access),
    )

    assert response.status_code == 422


def test_admin_can_reset_a_users_password_and_sign_them_out(client):
    admin_email, _, tenant_id = make_tenant_user(role=UserRole.CUSTOMER_ADMIN)
    with TestingSessionLocal() as db:
        tech = user_service.create_user(
            db=db, email="tekniker@firma.se", password=PASSWORD,
            role=UserRole.TECHNICIAN, tenant_id=tenant_id,
        )
        tech_id = tech.id

    login(client, email="tekniker@firma.se")
    tech_session = client.cookies.get(REFRESH_COOKIE)
    admin_token = login(client, email=admin_email).json()["access_token"]

    response = client.post(
        f"/users/{tech_id}/password",
        json={"new_password": "Återställt-2026!"},
        headers=bearer(admin_token),
    )

    assert response.status_code == 204
    assert login(client, email="tekniker@firma.se", password="Återställt-2026!").status_code == 200
    use_refresh_token(client, tech_session)
    assert client.post("/auth/refresh").status_code == 401


def test_admin_cannot_reset_password_in_another_company(client):
    admin_email, _, _ = make_tenant_user(role=UserRole.CUSTOMER_ADMIN)
    _, other_id, _ = make_tenant_user()
    admin_token = login(client, email=admin_email).json()["access_token"]

    response = client.post(
        f"/users/{other_id}/password",
        json={"new_password": "Återställt-2026!"},
        headers=bearer(admin_token),
    )

    assert response.status_code == 403


def test_technician_cannot_reset_passwords(client):
    email, _, tenant_id = make_tenant_user()
    with TestingSessionLocal() as db:
        other = user_service.create_user(
            db=db, email="kollega@firma.se", password=PASSWORD,
            role=UserRole.TECHNICIAN, tenant_id=tenant_id,
        )
        other_id = other.id
    token = login(client, email=email).json()["access_token"]

    response = client.post(
        f"/users/{other_id}/password",
        json={"new_password": "Återställt-2026!"},
        headers=bearer(token),
    )

    assert response.status_code == 403
