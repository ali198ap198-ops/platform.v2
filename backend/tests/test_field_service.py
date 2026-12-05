"""Field service: work sessions, travel and call-outs, priority and planned
date, photos and the machine's history."""

import io
import uuid

from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path

import pytest
from alembic import command
from PIL import Image
from pydantic import ValidationError
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError

from conftest import TestingSessionLocal, alembic_config, test_engine

from app.core.config import Settings, settings
from app.security.permissions import UserRole
from app.workshop.models import WorkSessionDB

from test_jobs import make_machine, make_order, make_part, shift_clock, shop  # noqa: F401
from test_part_register import image_bytes
from test_workshop import act_as, create_tenant, create_user


@pytest.fixture
def storage(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "STORAGE_DIR", tmp_path)
    return tmp_path


def detail(as_, order, who="tech"):
    response = as_(who).get(f"/workshop/work-orders/{order['id']}")
    assert response.status_code == 200, response.text
    return response.json()


def post(as_, order, action, who="tech", **kwargs):
    return as_(who).post(f"/workshop/work-orders/{order['id']}/{action}", **kwargs)


def done(as_, order, action, who="tech", **kwargs):
    response = post(as_, order, action, who, **kwargs)
    assert response.status_code in (200, 201), response.text
    return response.json()


def shift_session_end(work_order_id, started_ago, ended_ago):
    """Pretend the last finished session ran from `started_ago` to
    `ended_ago` seconds ago."""
    with TestingSessionLocal() as db:
        session = db.scalars(
            select(WorkSessionDB)
            .where(WorkSessionDB.work_order_id == uuid.UUID(work_order_id), WorkSessionDB.ended_at.is_not(None))
            .order_by(WorkSessionDB.ended_at.desc())
        ).first()
        at = datetime.now(timezone.utc)
        session.started_at = at - timedelta(seconds=started_ago)
        session.ended_at = at - timedelta(seconds=ended_ago)
        session.seconds = started_ago - ended_ago
        db.commit()


# -------------------------
# Work sessions
# -------------------------

def test_opening_a_job_does_not_start_the_clock(shop):
    _, users, as_ = shop
    order = make_order(as_, assigned_to=users["tech"])

    seen = detail(as_, order)
    assert (seen["work_order"]["status"], seen["work_order"]["timer_started_at"], seen["sessions"]) == (
        "open", None, [],
    )


def test_every_start_is_a_session_of_its_own(shop):
    _, users, as_ = shop
    order = make_order(as_, assigned_to=users["tech"])

    started = done(as_, order, "start")
    assert started["status"] == "in_progress" and started["timer_started_at"] is not None
    shift_clock(order["id"], 1200)
    paused = done(as_, order, "pause")
    assert (paused["timer_started_at"], 1200 <= paused["worked_seconds"] < 1210) == (None, True)

    done(as_, order, "start")
    shift_clock(order["id"], 600)
    sessions = detail(as_, order)["sessions"]
    assert [s["user_id"] for s in sessions] == [str(users["tech"])] * 2
    assert sessions[0]["ended_at"] is not None and sessions[1]["ended_at"] is None
    assert 600 <= sessions[1]["seconds"] < 610

    completed = done(as_, order, "complete", json={})
    # 20 + 10 minutes: two started quarters.
    assert (completed["worked_seconds"] // 60, completed["billed_hours"]) == (30, "0.50")


def test_a_job_paused_over_several_days_adds_up_exactly(shop):
    _, users, as_ = shop
    order = make_order(as_, assigned_to=users["tech"])

    done(as_, order, "start")
    done(as_, order, "pause")
    # Monday 07:00-09:30, two days ago.
    shift_session_end(order["id"], 2 * 86400 + 9000, 2 * 86400)
    done(as_, order, "start")
    shift_clock(order["id"], 2700)
    completed = done(as_, order, "complete", json={})

    sessions = detail(as_, order)["sessions"]
    assert [s["seconds"] // 60 for s in sessions] == [150, 45]
    assert completed["billed_hours"] == "3.25"


def test_starting_another_job_pauses_the_one_running(shop):
    _, users, as_ = shop
    first = make_order(as_, assigned_to=users["tech"])
    second = make_order(as_, assigned_to=users["tech"])

    done(as_, first, "start")
    done(as_, second, "start")

    orders = {o["id"]: o for o in as_("tech").get("/workshop/work-orders").json()}
    assert (orders[first["id"]]["status"], orders[first["id"]]["timer_started_at"]) == ("paused", None)
    assert orders[second["id"]]["timer_started_at"] is not None
    assert detail(as_, first)["sessions"][0]["ended_at"] is not None


def test_a_clock_running_for_someone_else_is_not_taken_over(shop):
    _, users, as_ = shop
    order = make_order(as_, assigned_to=users["tech"])
    done(as_, order, "start", who="admin")

    refused = post(as_, order, "start")
    assert refused.status_code == 409
    assert refused.json()["detail"].startswith("The clock on this work order runs for someone else")
    # Pausing stops it, whoever runs it; then the technician starts.
    done(as_, order, "pause")
    done(as_, order, "start")
    assert [s["user_id"] for s in detail(as_, order)["sessions"]] == [str(users["admin"]), str(users["tech"])]


def test_the_database_keeps_one_running_clock_per_person_and_job(shop):
    tenant_id, users, as_ = shop
    first = make_order(as_, assigned_to=users["tech"])
    second = make_order(as_, assigned_to=users["tech"])
    done(as_, first, "start")

    with TestingSessionLocal() as db:
        db.add(WorkSessionDB(
            tenant_id=tenant_id, work_order_id=uuid.UUID(second["id"]), user_id=users["tech"],
            started_at=datetime.now(timezone.utc),
        ))
        with pytest.raises(IntegrityError):
            db.commit()
        db.rollback()
        db.add(WorkSessionDB(
            tenant_id=tenant_id, work_order_id=uuid.UUID(first["id"]), user_id=users["tech2"],
            started_at=datetime.now(timezone.utc),
        ))
        with pytest.raises(IntegrityError):
            db.commit()


# -------------------------
# Priority and planned date
# -------------------------

def test_the_office_plans_jobs_with_priority_and_date(shop):
    _, users, as_ = shop
    order = make_order(as_, assigned_to=users["tech"], priority="urgent", planned_date="2026-12-07")
    assert (order["priority"], order["planned_date"]) == ("urgent", "2026-12-07")
    assert make_order(as_)["priority"] == "normal"

    changed = as_("admin").patch(f"/workshop/work-orders/{order['id']}", json={
        "priority": "low", "planned_date": None,
    })
    assert changed.status_code == 200, changed.text
    assert (changed.json()["priority"], changed.json()["planned_date"]) == ("low", None)

    for body in ({"priority": "high"}, {"planned_date": "2026-12-08"}):
        refused = as_("tech").patch(f"/workshop/work-orders/{order['id']}", json=body)
        assert refused.status_code == 403
    for body in ({"priority": "asap"}, {"priority": None}):
        assert as_("admin").patch(f"/workshop/work-orders/{order['id']}", json=body).status_code == 422


# -------------------------
# Travel, call-outs and mileage
# -------------------------

def charge(as_, order, kind, quantity, who="tech", note=None):
    return post(as_, order, "charges", who, json={"kind": kind, "quantity": quantity, "note": note})


def test_travel_is_registered_as_rows_and_priced(shop, monkeypatch):
    _, users, as_ = shop
    order = make_order(as_, assigned_to=users["tech"])
    travel = charge(as_, order, "travel_time", "1.5", note="  Enköping tur och retur ")
    assert travel.status_code == 201, travel.text
    assert (travel.json()["note"], travel.json()["amount"]) == ("Enköping tur och retur", "1342.50")
    assert charge(as_, order, "callout", 1).status_code == 201
    assert charge(as_, order, "mileage", "84.5").status_code == 201

    # No call-out fee or mileage rate configured: those rows wait for a price.
    seen = detail(as_, order)
    assert [(c["kind"], c["quantity"], c["amount"]) for c in seen["charges"]] == [
        ("travel_time", "1.50", "1342.50"), ("callout", "1.00", None), ("mileage", "84.50", None),
    ]
    assert (seen["charges_amount"], seen["unpriced_charges"]) == ("1342.50", 2)

    monkeypatch.setattr(settings, "WORKSHOP_CALLOUT_FEE", 450.0)
    monkeypatch.setattr(settings, "WORKSHOP_MILEAGE_RATE", 3.5)
    monkeypatch.setattr(settings, "WORKSHOP_TRAVEL_RATE", 600.0)
    seen = detail(as_, order)
    assert [c["amount"] for c in seen["charges"]] == ["900.00", "450.00", "295.75"]
    assert (seen["charges_amount"], seen["unpriced_charges"]) == ("1645.75", 0)
    assert Decimal(seen["total_amount"]) == Decimal(seen["labor_amount"]) + Decimal("1645.75")


def test_travel_prices_left_empty_in_the_environment_are_unset(monkeypatch):
    # Docker Compose passes a price missing from .env as an empty string.
    for name in ("WORKSHOP_TRAVEL_RATE", "WORKSHOP_CALLOUT_FEE", "WORKSHOP_MILEAGE_RATE"):
        monkeypatch.setenv(name, "")
    monkeypatch.setenv("WORKSHOP_MILEAGE_RATE", "3.5")
    configured = Settings(_env_file=None)
    assert (configured.WORKSHOP_TRAVEL_RATE, configured.WORKSHOP_CALLOUT_FEE) == (None, None)
    assert configured.WORKSHOP_MILEAGE_RATE == 3.5
    monkeypatch.setenv("WORKSHOP_CALLOUT_FEE", "-1")
    with pytest.raises(ValidationError):
        Settings(_env_file=None)


@pytest.mark.parametrize("kind, quantity", [
    ("travel_time", "0.3"), ("travel_time", "24.25"), ("callout", "1.5"), ("callout", 11),
    ("mileage", "12.25"), ("mileage", 5001), ("mileage", 0), ("travel_time", "-1"), ("parking", 1),
])
def test_impossible_travel_rows_are_refused(shop, kind, quantity):
    _, users, as_ = shop
    order = make_order(as_, assigned_to=users["tech"])
    assert charge(as_, order, kind, quantity).status_code == 422


def test_travel_follows_the_job_rules(shop):
    _, users, as_ = shop
    order = make_order(as_, assigned_to=users["tech"])
    mine = charge(as_, order, "mileage", 20).json()

    assert charge(as_, order, "mileage", 20, who="tech2").status_code == 403
    assert charge(as_, order, "mileage", 20, who="viewer").status_code == 403
    assert as_("tech2").delete(f"/workshop/work-orders/{order['id']}/charges/{mine['id']}").status_code == 403

    other = charge(as_, order, "callout", 1).json()
    assert as_("admin").delete(f"/workshop/work-orders/{order['id']}/charges/{other['id']}").status_code == 204
    log = as_("admin").get("/audit-log").json()
    assert log[0]["action"] == "work_order.charge_removed"
    assert log[0]["details"]["kind"] == "callout"

    done(as_, order, "complete", json={})
    assert charge(as_, order, "callout", 1).status_code == 409
    assert as_("tech").delete(f"/workshop/work-orders/{order['id']}/charges/{mine['id']}").status_code == 409
    assert [c["id"] for c in detail(as_, order)["charges"]] == [mine["id"]]


def test_the_office_corrects_travel_and_photos_on_any_job(shop, storage, client):
    tenant_id, users, as_ = shop
    with TestingSessionLocal() as db:
        office_id = create_user(db, tenant_id, role=UserRole.OFFICE.value).id
    order = make_order(as_, assigned_to=users["tech"])
    wrong = charge(as_, order, "mileage", 840).json()
    path = f"/workshop/work-orders/{order['id']}"

    act_as(client, UserRole.OFFICE, tenant_id, office_id)
    assert client.delete(f"{path}/charges/{wrong['id']}").status_code == 204
    added = client.post(f"{path}/charges", json={"kind": "mileage", "quantity": 84})
    assert added.status_code == 201, added.text
    assert added.json()["user_id"] == str(office_id)
    photo = client.post(f"{path}/photos", data={"kind": "other"},
                        files={"file": ("kvitto.jpg", image_bytes("JPEG"), "image/jpeg")})
    assert photo.status_code == 201, photo.text

    removed = as_("admin").get("/audit-log", params={"action": "work_order.charge_removed"}).json()
    assert (removed[0]["actor_id"], removed[0]["details"]["added_by"]) == (str(office_id), str(users["tech"]))
    assert [c["quantity"] for c in detail(as_, order)["charges"]] == ["84.00"]


# -------------------------
# Photos
# -------------------------

def upload_photo(as_, order, content, who="tech", kind="damage", caption=None):
    data = {"kind": kind}
    if caption is not None:
        data["caption"] = caption
    return post(as_, order, "photos", who, files={"file": ("foto.jpg", content, "image/jpeg")}, data=data)


def phone_photo():
    exif = Image.Exif()
    exif[0x0112] = 6  # turned on its side
    exif[0x010F] = "Telefonen"
    exif[0x8825] = {1: "N", 2: (59.0, 37.0, 12.0)}  # GPS position
    return image_bytes("JPEG", size=(4000, 3000), exif=exif)


def test_a_photo_is_stored_upright_without_metadata(shop, storage):
    _, users, as_ = shop
    _, machine = make_machine(as_)
    order = make_order(as_, machine_id=machine["id"], assigned_to=users["tech"])

    response = upload_photo(as_, order, phone_photo(), kind="nameplate", caption=" Typskylt ")
    assert response.status_code == 201, response.text
    photo = response.json()
    assert (photo["kind"], photo["caption"], photo["machine_id"]) == ("nameplate", "Typskylt", machine["id"])
    # Turned upright (portrait) and scaled to 2048 on the longest side.
    assert (photo["width"], photo["height"]) == (1536, 2048)

    served = as_("viewer").get(f"/workshop/work-orders/{order['id']}/photos/{photo['id']}")
    assert served.status_code == 200
    assert served.headers["content-type"] == "image/webp"
    with Image.open(io.BytesIO(served.content)) as image:
        assert (image.format, image.size) == ("WEBP", (1536, 2048))
        assert len(image.getexif()) == 0
    assert [p["id"] for p in detail(as_, order)["photos"]] == [photo["id"]]
    assert len(list(Path(storage).rglob("*.webp"))) == 1


def test_only_images_are_accepted(shop, storage):
    _, users, as_ = shop
    order = make_order(as_, assigned_to=users["tech"])
    assert upload_photo(as_, order, b"%PDF-1.7 not an image").status_code == 422
    assert upload_photo(as_, order, image_bytes(), kind="selfie").status_code == 422
    assert list(Path(storage).rglob("*")) == []


def test_photos_follow_the_job_rules(shop, storage):
    _, users, as_ = shop
    order = make_order(as_, assigned_to=users["tech"])
    photo = upload_photo(as_, order, image_bytes("JPEG")).json()

    assert upload_photo(as_, order, image_bytes("JPEG"), who="tech2").status_code == 403
    url = f"/workshop/work-orders/{order['id']}/photos/{photo['id']}"
    assert as_("tech2").delete(url).status_code == 403

    # A photo of the finished work may still be added after completion,
    # but nothing once the job is invoiced.
    done(as_, order, "complete", json={})
    finished = upload_photo(as_, order, image_bytes("JPEG"), kind="finished")
    assert finished.status_code == 201
    done(as_, order, "invoiced", who="admin")
    assert upload_photo(as_, order, image_bytes("JPEG")).status_code == 409
    assert as_("tech").delete(url).status_code == 409
    assert len(detail(as_, order)["photos"]) == 2


def test_a_removed_photo_is_gone_with_its_file(shop, storage):
    _, users, as_ = shop
    order = make_order(as_, assigned_to=users["tech"])
    photo = upload_photo(as_, order, image_bytes("JPEG")).json()
    url = f"/workshop/work-orders/{order['id']}/photos/{photo['id']}"

    assert as_("tech").delete(url).status_code == 204
    assert as_("tech").get(url).status_code == 404
    assert list(Path(storage).rglob("*.webp")) == []
    assert as_("admin").get("/audit-log").json()[0]["action"] == "work_order.photo_removed"


def test_other_companies_never_see_a_photo(shop, storage, client):
    _, users, as_ = shop
    order = make_order(as_, assigned_to=users["tech"])
    photo = upload_photo(as_, order, image_bytes("JPEG")).json()

    with TestingSessionLocal() as db:
        other_id = create_tenant(db).id
        stranger_id = create_user(db, other_id, role="customer_admin").id
    act_as(client, "customer_admin", other_id, stranger_id)
    assert client.get(f"/workshop/work-orders/{order['id']}/photos/{photo['id']}").status_code == 404
    assert client.delete(f"/workshop/work-orders/{order['id']}/photos/{photo['id']}").status_code == 404


# -------------------------
# Machine history
# -------------------------

def test_the_machine_card_shows_earlier_jobs_with_parts_and_photos(shop, storage):
    _, users, as_ = shop
    _, machine = make_machine(as_)
    disc = make_part(as_, stock=5, number="10-4410")
    earlier = make_order(as_, machine_id=machine["id"], assigned_to=users["tech"])
    taken = as_("tech").post("/workshop/withdrawals", json={
        "part_id": disc["id"], "work_order_id": earlier["id"], "quantity": 2,
    })
    assert taken.status_code == 201, taken.text
    returned = as_("tech").post("/workshop/returns", json={
        "part_id": disc["id"], "work_order_id": earlier["id"], "quantity": 1,
    })
    assert returned.status_code == 201, returned.text
    photo = upload_photo(as_, earlier, image_bytes("JPEG"), kind="finished").json()
    done(as_, earlier, "complete", json={"work_text": "Bytt bromsskiva fram."})
    # A later job on the same machine with another part: each job lists
    # only its own parts.
    pads = make_part(as_, stock=5, number="10-4415")
    later = make_order(as_, machine_id=machine["id"], assigned_to=users["tech"])
    assert as_("tech").post("/workshop/withdrawals", json={
        "part_id": pads["id"], "work_order_id": later["id"], "quantity": 3,
    }).status_code == 201
    done(as_, later, "complete", json={"work_text": "Bytt belägg."})

    now_job = make_order(as_, machine_id=machine["id"], assigned_to=users["tech"])
    history = detail(as_, now_job)["machine_history"]
    assert [e["work_order_id"] for e in history] == [later["id"], earlier["id"]]
    assert [(p["article_number"], p["quantity"]) for p in history[0]["parts"]] == [("10-4415", 3)]
    assert history[0]["photos"] == []
    entry = history[1]
    assert (entry["text"], entry["completed_by"], entry["status"]) == (
        "Bytt bromsskiva fram.", str(users["tech"]), "completed",
    )
    assert [(p["article_number"], p["quantity"]) for p in entry["parts"]] == [("10-4410", 1)]
    assert [p["id"] for p in entry["photos"]] == [photo["id"]]

    card = as_("viewer").get(f"/workshop/machines/{machine['id']}/history")
    assert card.status_code == 200
    assert [e["work_order_id"] for e in card.json()] == [later["id"], earlier["id"]]
    assert as_("viewer").get(f"/workshop/machines/{uuid.uuid4()}/history").status_code == 404


def test_everyone_on_a_job_is_named_in_the_user_directory(shop, storage):
    _, users, as_ = shop
    order = make_order(as_)
    done(as_, order, "start", who="tech2")
    done(as_, order, "pause", who="tech2")
    charge(as_, order, "mileage", 10, who="tech2")

    named = {row["id"] for row in as_("viewer").get("/workshop/users").json()}
    assert str(users["tech2"]) in named


# -------------------------
# Migration
# -------------------------

def test_the_migration_moves_the_clock_into_sessions_and_back(shop):
    _, users, as_ = shop
    worked = make_order(as_, assigned_to=users["tech"])
    done(as_, worked, "start")
    shift_clock(worked["id"], 3000)
    done(as_, worked, "pause")
    running = make_order(as_, assigned_to=users["tech2"])
    done(as_, running, "start", who="tech2")
    shift_clock(running["id"], 120)

    with test_engine.connect() as connection:
        outer = connection.begin()
        try:
            command.downgrade(alembic_config(connection), "d4e8a2c6f1b3")
            clocks = {
                row[0]: tuple(row[1:])
                for row in connection.execute(text(
                    "SELECT id::text, worked_seconds, timer_started_at IS NOT NULL FROM work_orders"
                    " WHERE id IN (:a, :b)"
                ), {"a": worked["id"], "b": running["id"]})
            }
            command.upgrade(alembic_config(connection), "head")
            sessions = connection.execute(text(
                "SELECT work_order_id::text, user_id, started_at IS NOT NULL, ended_at IS NOT NULL, seconds"
                " FROM work_sessions WHERE work_order_id IN (:a, :b) ORDER BY seconds DESC"
            ), {"a": worked["id"], "b": running["id"]}).all()
        finally:
            outer.rollback()

    assert 3000 <= clocks[worked["id"]][0] < 3010 and clocks[worked["id"]][1] is False
    assert clocks[running["id"]] == (0, True)
    # Who worked when is gone after a downgrade: the time comes back as
    # worked before sessions were recorded.
    assert [s[0] for s in sessions] == [worked["id"], running["id"]]
    assert sessions[0][1:4] == (None, False, False) and 3000 <= sessions[0][4] < 3010
    assert sessions[1][1:] == (users["tech2"], True, False, 0)


def test_the_migration_refuses_a_running_clock_without_assignee(shop):
    _, users, as_ = shop
    order = make_order(as_, assigned_to=users["tech"])
    done(as_, order, "start")

    with test_engine.connect() as connection:
        outer = connection.begin()
        try:
            command.downgrade(alembic_config(connection), "d4e8a2c6f1b3")
            connection.execute(text("UPDATE work_orders SET assigned_to = NULL WHERE id = :id"), {"id": order["id"]})
            with pytest.raises(RuntimeError, match="running clock and no assignee"):
                command.upgrade(alembic_config(connection), "head")
        finally:
            outer.rollback()

