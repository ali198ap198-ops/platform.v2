"""Feedback for the developer: everyone sends, administrators read their
own company's, the platform administrator reads everything."""

import io
import uuid

import pytest

from PIL import Image

from conftest import TestingSessionLocal

from app.core.config import settings
from app.feedback import service
from app.feedback.models import FeedbackDB
from app.security.permissions import UserRole
from app.security.user_service import user_service
from app.tenants.db_models import TenantDB

from test_workshop import act_as


PASSWORD = "Feedback-Lösen-2026"


@pytest.fixture(autouse=True)
def storage(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "STORAGE_DIR", tmp_path)
    return tmp_path


def _user(db, email, role, tenant_id):
    return user_service.create_user(db=db, email=email, password=PASSWORD, role=role, tenant_id=tenant_id).id


@pytest.fixture
def people():
    with TestingSessionLocal() as db:
        ids = {}
        for name in ("a", "b"):
            tenant = TenantDB(name=f"Verkstad {name.upper()}", slug=f"v{name}-{uuid.uuid4().hex[:6]}")
            db.add(tenant)
            db.commit()
            ids[f"tenant_{name}"] = tenant.id
            ids[f"admin_{name}"] = (_user(db, f"chef@{name}.se", UserRole.CUSTOMER_ADMIN, tenant.id),
                                    UserRole.CUSTOMER_ADMIN, tenant.id)
            ids[f"tech_{name}"] = (_user(db, f"tekniker@{name}.se", UserRole.TECHNICIAN, tenant.id),
                                   UserRole.TECHNICIAN, tenant.id)
        ids["viewer_a"] = (_user(db, "lasare@a.se", UserRole.VIEWER, ids["tenant_a"]), UserRole.VIEWER, ids["tenant_a"])
        ids["office_a"] = (_user(db, "kontor@a.se", UserRole.OFFICE, ids["tenant_a"]), UserRole.OFFICE, ids["tenant_a"])
        ids["platform"] = (_user(db, "dev@plattform.se", UserRole.PLATFORM_ADMIN, None), UserRole.PLATFORM_ADMIN, None)
    return ids


def as_(client, people, who):
    user_id, role, tenant_id = people[who]
    act_as(client, role, tenant_id, user_id)
    return client


def png(size=(40, 30)) -> bytes:
    output = io.BytesIO()
    Image.new("RGB", size, (200, 30, 30)).save(output, format="PNG")
    return output.getvalue()


def send(client, message="Knappen Spara gör inget", files=None, **fields):
    data = {"kind": "problem", "message": message, "page": "/jobb/123", "app_version": "1.0 (2026-12-07)",
            "screen": "390x844", **fields}
    return client.post("/feedback", data=data, files=files, headers={"User-Agent": "TestPhone/1.0"})


def test_every_role_may_send_and_the_context_is_kept(client, people):
    for who in ("tech_a", "viewer_a", "office_a", "admin_a", "platform"):
        response = send(as_(client, people, who), message=f"Från {who}")
        assert response.status_code == 201, response.text
        assert response.json()["status"] == "new"

    with TestingSessionLocal() as db:
        rows = {row.message: row for row in db.query(FeedbackDB)}
    tech = rows["Från tech_a"]
    assert tech.tenant_id == people["tenant_a"]
    assert tech.role == "technician"
    assert tech.page == "/jobb/123"
    assert tech.app_version == "1.0 (2026-12-07)"
    assert tech.user_agent == "TestPhone/1.0"
    assert tech.screen == "390x844"
    assert rows["Från platform"].tenant_id is None


def test_empty_message_and_unknown_kind_are_refused(client, people):
    as_(client, people, "tech_a")
    assert send(client, message="   ").status_code == 422
    assert send(client, kind="rant").status_code == 422
    assert send(client, message="x" * 4001).status_code == 422


def test_a_picture_is_stored_as_webp_and_only_shown_to_those_who_may(client, people, storage):
    as_(client, people, "tech_a")
    sent = send(client, files={"file": ("skarm.png", png(), "image/png")}).json()
    assert sent["has_image"] is True

    with TestingSessionLocal() as db:
        row = db.get(FeedbackDB, uuid.UUID(sent["id"]))
    assert row.image_file.endswith(".webp")
    assert (row.image_width, row.image_height) == (40, 30)
    assert (storage / "feedback" / str(people["tenant_a"]) / row.image_file).is_file()

    path = f"/feedback/{sent['id']}/image"
    assert client.get(path).headers["content-type"] == "image/webp"  # the sender
    assert as_(client, people, "admin_a").get(path).status_code == 200
    assert as_(client, people, "platform").get(path).status_code == 200
    assert as_(client, people, "admin_b").get(path).status_code == 404
    assert as_(client, people, "office_a").get(path).status_code == 404


def test_a_file_that_is_no_picture_is_refused_and_nothing_is_saved(client, people):
    as_(client, people, "tech_a")
    response = send(client, files={"file": ("x.png", b"not an image", "image/png")})
    assert response.status_code == 422
    with TestingSessionLocal() as db:
        assert db.query(FeedbackDB).count() == 0


def test_administrators_read_their_own_company_and_the_platform_everything(client, people):
    send(as_(client, people, "tech_a"), message="A1")
    send(as_(client, people, "tech_b"), message="B1")

    own = as_(client, people, "admin_a").get("/feedback").json()
    assert [item["message"] for item in own] == ["A1"]
    assert own[0]["user_email"] == "tekniker@a.se"
    assert own[0]["tenant_name"] == "Verkstad A"
    assert client.get("/feedback/count").json() == {"new": 1}

    everything = as_(client, people, "platform").get("/feedback").json()
    assert {item["message"] for item in everything} == {"A1", "B1"}
    only_b = client.get("/feedback", params={"tenant_id": str(people["tenant_b"])}).json()
    assert [item["message"] for item in only_b] == ["B1"]
    assert client.get("/feedback/count").json() == {"new": 2}

    for who in ("tech_a", "office_a", "viewer_a"):
        assert as_(client, people, who).get("/feedback").status_code == 403
        assert client.get("/feedback/count").status_code == 403


def test_marking_as_done_with_a_note_the_sender_sees(client, people):
    sent = send(as_(client, people, "tech_a")).json()

    # Another company's administrator cannot touch it.
    assert as_(client, people, "admin_b").patch(f"/feedback/{sent['id']}", json={"status": "done"}).status_code == 404
    assert as_(client, people, "tech_a").patch(f"/feedback/{sent['id']}", json={"status": "done"}).status_code == 403

    done = as_(client, people, "platform").patch(
        f"/feedback/{sent['id']}", json={"status": "done", "note": "Rättat i nästa version"},
    ).json()
    assert done["status"] == "done"
    assert done["handled_at"] is not None
    assert done["handled_by"] == str(people["platform"][0])
    assert as_(client, people, "admin_a").get("/feedback", params={"status": "new"}).json() == []
    assert len(client.get("/feedback", params={"status": "done"}).json()) == 1

    mine = as_(client, people, "tech_a").get("/feedback/mine").json()
    assert mine[0]["status"] == "done"
    assert mine[0]["note"] == "Rättat i nästa version"
    assert "user_agent" not in mine[0]

    again = as_(client, people, "admin_a").patch(f"/feedback/{sent['id']}", json={"status": "new"}).json()
    assert again["status"] == "new"
    assert again["handled_at"] is None
    assert again["note"] == "Rättat i nästa version"


def test_own_list_shows_only_ones_own(client, people):
    send(as_(client, people, "tech_a"), message="Min")
    send(as_(client, people, "office_a"), message="Kontorets")
    assert [item["message"] for item in as_(client, people, "tech_a").get("/feedback/mine").json()] == ["Min"]


def test_too_much_feedback_in_an_hour_is_refused(client, people, monkeypatch):
    monkeypatch.setattr(service, "MAX_PER_HOUR", 2)
    as_(client, people, "tech_a")
    assert send(client).status_code == 201
    assert send(client).status_code == 201
    assert send(client).status_code == 429
