"""Forms from the public website: anyone sends, the platform
administrator reads."""

from conftest import TestingSessionLocal

from app.public import router as public
from app.security.dependencies import get_current_user
from app.security.permissions import UserRole

from test_workshop import act_as, create_tenant, create_user


FORM = {
    "kind": "register", "name": " Anna Ek ", "email": "anna@verkstad.example", "company": "Eks Maskin AB",
    "phone": "070-000 00 00", "message": "Vi är fem tekniker.",
    "details": {"users": "2–5", "erp": "Pyramid", "uses": ["Lager", "Fältservice"]},
}


def anonymous(client):
    client.app.dependency_overrides.pop(get_current_user, None)
    return client


def platform_admin(client):
    with TestingSessionLocal() as db:
        user = create_user(db, None, role=UserRole.PLATFORM_ADMIN.value).id
    act_as(client, UserRole.PLATFORM_ADMIN, None, user)
    return client


def test_anyone_can_send_and_the_platform_admin_reads_and_handles(client):
    response = anonymous(client).post("/public/requests", json=FORM)
    assert response.status_code == 201, response.text

    rows = platform_admin(client).get("/public/requests").json()
    assert len(rows) == 1
    row = rows[0]
    assert (row["kind"], row["name"], row["company"], row["status"]) == ("register", "Anna Ek", "Eks Maskin AB", "new")
    assert row["details"] == {"users": "2–5", "erp": "Pyramid", "uses": ["Lager", "Fältservice"]}
    assert "ip_address" not in row

    done = client.patch(f"/public/requests/{row['id']}", json={"status": "done", "note": "Ringt, demo på fredag"}).json()
    assert (done["status"], done["note"]) == ("done", "Ringt, demo på fredag")
    assert done["handled_at"] is not None
    assert client.get("/public/requests", params={"status": "new"}).json() == []


def test_only_the_platform_admin_reads_requests(client):
    with TestingSessionLocal() as db:
        tenant = create_tenant(db).id
        admin = create_user(db, tenant, role=UserRole.CUSTOMER_ADMIN.value).id
    act_as(client, UserRole.CUSTOMER_ADMIN, tenant, admin)
    assert client.get("/public/requests").status_code == 403
    assert anonymous(client).get("/public/requests").status_code == 401


def test_bots_and_floods_are_kept_out(client, monkeypatch):
    anonymous(client)
    assert client.post("/public/requests", json={**FORM, "website": "http://spam"}).status_code == 201
    monkeypatch.setattr(public, "REQUESTS_PER_IP_PER_HOUR", 2)
    assert client.post("/public/requests", json=FORM).status_code == 201
    assert client.post("/public/requests", json=FORM).status_code == 201
    response = client.post("/public/requests", json=FORM)
    assert response.status_code == 429 and response.headers["retry-after"] == "3600"
    # The honeypot one was never saved.
    assert len(platform_admin(client).get("/public/requests").json()) == 2


def test_the_form_is_checked(client):
    anonymous(client)
    assert client.post("/public/requests", json={**FORM, "email": "inte-en-adress"}).status_code == 422
    assert client.post("/public/requests", json={**FORM, "kind": "other"}).status_code == 422
    too_many = {f"k{index}": "x" for index in range(20)}
    assert client.post("/public/requests", json={**FORM, "details": too_many}).status_code == 422
