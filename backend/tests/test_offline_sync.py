"""Offline sync: Idempotency-Key on every write, presses of the clock sent
later with the time they were made, and concurrent work texts."""

import uuid

from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import func, select, update

from conftest import TestingSessionLocal

from app.core.idempotency import ALREADY_SAVED, KEY_REUSED, IdempotencyRecordDB
from app.core.config import settings
from app.security.auth import create_access_token
from app.security.dependencies import get_current_user
from app.workshop.models import PartWithdrawalDB, WorkOrderChargeDB, WorkOrderPhotoDB, WorkSessionDB
from app.workshop.work_order_service import ACTION_TOO_OLD

from test_jobs import make_order, make_part, shop  # noqa: F401
from test_part_register import image_bytes


@pytest.fixture
def signed_in(client, shop):  # noqa: F811
    """Requests with a real access token, as the sync queue sends them; the
    idempotency guard reads the user from the token."""
    tenant_id, users, as_ = shop

    def with_token(who):
        client.app.dependency_overrides.pop(get_current_user, None)
        client.headers["Authorization"] = f"Bearer {create_access_token(str(users[who]))}"
        return client

    yield tenant_id, users, as_, with_token
    client.headers.pop("Authorization", None)


@pytest.fixture
def storage(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "STORAGE_DIR", tmp_path)
    return tmp_path


def key_header(key=None):
    return {"Idempotency-Key": str(key or uuid.uuid4())}


def count(model, **where):
    with TestingSessionLocal() as db:
        query = select(func.count()).select_from(model)
        for column, value in where.items():
            query = query.where(getattr(model, column) == value)
        return db.scalar(query)


def own_order(as_, users):
    return make_order(as_, assigned_to=users["tech"])


# -------------------------
# Idempotency-Key
# -------------------------

def test_a_repeated_change_is_made_once_and_answered_the_same(signed_in):
    _, users, as_, with_token = signed_in
    order = own_order(as_, users)
    api = with_token("tech")
    path = f"/workshop/work-orders/{order['id']}/charges"
    headers = key_header()

    first = api.post(path, json={"kind": "mileage", "quantity": "12.5"}, headers=headers)
    again = api.post(path, json={"kind": "mileage", "quantity": "12.5"}, headers=headers)

    assert first.status_code == 201, first.text
    assert "Idempotent-Replayed" not in first.headers
    assert again.status_code == 201
    assert again.headers["Idempotent-Replayed"] == "true"
    assert again.json() == first.json()
    assert count(WorkOrderChargeDB, work_order_id=uuid.UUID(order["id"])) == 1


def test_without_a_key_every_request_is_a_new_change(signed_in):
    _, users, as_, with_token = signed_in
    order = own_order(as_, users)
    api = with_token("tech")
    path = f"/workshop/work-orders/{order['id']}/charges"

    for _ in range(2):
        assert api.post(path, json={"kind": "callout", "quantity": "1"}).status_code == 201

    assert count(WorkOrderChargeDB, work_order_id=uuid.UUID(order["id"])) == 2


def test_the_same_key_for_another_request_is_refused(signed_in):
    _, users, as_, with_token = signed_in
    order = own_order(as_, users)
    api = with_token("tech")
    path = f"/workshop/work-orders/{order['id']}/charges"
    headers = key_header()

    assert api.post(path, json={"kind": "callout", "quantity": "1"}, headers=headers).status_code == 201
    other = api.post(path, json={"kind": "callout", "quantity": "2"}, headers=headers)

    assert other.status_code == 409
    assert other.json()["detail"] == KEY_REUSED
    assert count(WorkOrderChargeDB, work_order_id=uuid.UUID(order["id"])) == 1


def test_a_key_that_is_not_a_uuid_is_refused(signed_in):
    _, users, as_, with_token = signed_in
    order = own_order(as_, users)
    response = with_token("tech").post(
        f"/workshop/work-orders/{order['id']}/charges",
        json={"kind": "callout", "quantity": "1"}, headers={"Idempotency-Key": "abc"},
    )

    assert response.status_code == 422
    assert count(WorkOrderChargeDB, work_order_id=uuid.UUID(order["id"])) == 0


def test_a_failed_request_leaves_no_record_and_runs_again(signed_in):
    _, users, as_, with_token = signed_in
    api = with_token("tech")
    headers = key_header()
    path = f"/workshop/work-orders/{uuid.uuid4()}/charges"

    for _ in range(2):
        response = api.post(path, json={"kind": "callout", "quantity": "1"}, headers=headers)
        assert response.status_code == 404
        assert "Idempotent-Replayed" not in response.headers

    assert count(IdempotencyRecordDB, user_id=users["tech"]) == 0


def test_keys_belong_to_one_user(signed_in):
    _, users, as_, with_token = signed_in
    order = make_order(as_)
    path = f"/workshop/work-orders/{order['id']}/charges"
    headers = key_header()

    assert with_token("tech").post(path, json={"kind": "callout", "quantity": "1"}, headers=headers).status_code == 201
    second = with_token("admin").post(path, json={"kind": "callout", "quantity": "1"}, headers=headers)

    assert second.status_code == 201
    assert "Idempotent-Replayed" not in second.headers
    assert count(WorkOrderChargeDB, work_order_id=uuid.UUID(order["id"])) == 2


def test_a_withdrawal_sent_twice_takes_the_material_once(signed_in):
    _, users, as_, with_token = signed_in
    order = own_order(as_, users)
    part = make_part(as_, stock=5)
    api = with_token("tech")
    headers = key_header()
    body = {"part_id": part["id"], "work_order_id": order["id"], "quantity": 2}

    first = api.post("/workshop/withdrawals", json=body, headers=headers)
    again = api.post("/workshop/withdrawals", json=body, headers=headers)

    assert first.status_code == 201, first.text
    assert again.headers["Idempotent-Replayed"] == "true"
    assert again.json()["id"] == first.json()["id"]
    assert count(PartWithdrawalDB, work_order_id=uuid.UUID(order["id"])) == 1
    parts = {p["id"]: p for p in api.get("/workshop/parts").json()}
    assert float(parts[part["id"]]["stock_quantity"]) == 3


def test_a_photo_sent_again_with_a_new_form_boundary_is_saved_once(signed_in, storage):
    _, users, as_, with_token = signed_in
    order = own_order(as_, users)
    api = with_token("tech")
    headers = key_header()
    path = f"/workshop/work-orders/{order['id']}/photos"
    content = image_bytes("JPEG")

    first = api.post(path, data={"kind": "damage"}, files={"file": ("a.jpg", content, "image/jpeg")}, headers=headers)
    again = api.post(path, data={"kind": "damage"}, files={"file": ("a.jpg", content, "image/jpeg")}, headers=headers)

    assert first.status_code == 201, first.text
    assert again.headers["Idempotent-Replayed"] == "true"
    assert count(WorkOrderPhotoDB, work_order_id=uuid.UUID(order["id"])) == 1


def test_a_change_saved_without_its_answer_says_it_was_saved(signed_in):
    _, users, as_, with_token = signed_in
    order = own_order(as_, users)
    api = with_token("tech")
    headers = key_header()
    path = f"/workshop/work-orders/{order['id']}/charges"
    assert api.post(path, json={"kind": "callout", "quantity": "1"}, headers=headers).status_code == 201
    with TestingSessionLocal() as db:
        db.execute(update(IdempotencyRecordDB).values(status_code=None, response_body=None, completed_at=None))
        db.commit()

    again = api.post(path, json={"kind": "callout", "quantity": "1"}, headers=headers)

    assert again.status_code == 409
    assert again.json()["detail"] == ALREADY_SAVED
    assert again.headers["Idempotent-Replayed"] == "true"
    assert count(WorkOrderChargeDB, work_order_id=uuid.UUID(order["id"])) == 1


def test_old_records_are_deleted_when_the_user_writes_again(signed_in):
    _, users, as_, with_token = signed_in
    order = own_order(as_, users)
    api = with_token("tech")
    path = f"/workshop/work-orders/{order['id']}/charges"
    old_key = uuid.uuid4()
    assert api.post(path, json={"kind": "callout", "quantity": "1"}, headers=key_header(old_key)).status_code == 201
    with TestingSessionLocal() as db:
        db.execute(update(IdempotencyRecordDB).values(created_at=datetime.now(timezone.utc) - timedelta(days=31)))
        db.commit()

    assert api.post(path, json={"kind": "callout", "quantity": "1"}, headers=key_header()).status_code == 201

    assert count(IdempotencyRecordDB, key=old_key) == 0
    assert count(IdempotencyRecordDB, user_id=users["tech"]) == 1


def test_goods_receipts_keep_their_own_key(signed_in):
    _, users, as_, with_token = signed_in
    part = make_part(as_, stock=0)
    api = with_token("admin")
    headers = key_header()
    body = {"part_id": part["id"], "quantity": 3}

    first = api.post("/workshop/receipts", json=body, headers=headers)
    again = api.post("/workshop/receipts", json=body, headers=headers)

    assert first.status_code == 201, first.text
    assert again.status_code == 200
    assert again.headers["Idempotent-Replayed"] == "true"
    # Recorded by the receipt itself, not twice.
    assert count(IdempotencyRecordDB, user_id=users["admin"]) == 0


# -------------------------
# The clock, pressed offline
# -------------------------

def iso(moment: datetime) -> str:
    return moment.isoformat()


def sessions_of(order_id):
    with TestingSessionLocal() as db:
        return list(db.scalars(
            select(WorkSessionDB).where(WorkSessionDB.work_order_id == uuid.UUID(order_id))
            .order_by(WorkSessionDB.started_at)
        ))


def test_presses_sent_later_count_from_when_they_were_made(signed_in):
    _, users, as_, with_token = signed_in
    order = own_order(as_, users)
    api = with_token("tech")
    started = datetime.now(timezone.utc) - timedelta(hours=3)
    paused = started + timedelta(hours=1)
    path = f"/workshop/work-orders/{order['id']}"

    assert api.post(f"{path}/start", json={"at": iso(started)}).status_code == 200
    response = api.post(f"{path}/pause", json={"at": iso(paused)})

    assert response.status_code == 200, response.text
    assert response.json()["worked_seconds"] == 3600
    [session] = sessions_of(order["id"])
    assert session.started_at == started
    assert session.ended_at == paused


def test_a_press_without_a_body_is_now(signed_in):
    _, users, as_, with_token = signed_in
    order = own_order(as_, users)
    before = datetime.now(timezone.utc)

    assert with_token("tech").post(f"/workshop/work-orders/{order['id']}/start").status_code == 200

    [session] = sessions_of(order["id"])
    assert session.started_at >= before


def test_a_phone_clock_ahead_counts_as_now(signed_in):
    _, users, as_, with_token = signed_in
    order = own_order(as_, users)
    ahead = datetime.now(timezone.utc) + timedelta(hours=2)

    assert with_token("tech").post(f"/workshop/work-orders/{order['id']}/start", json={"at": iso(ahead)}).status_code == 200

    [session] = sessions_of(order["id"])
    assert session.started_at < ahead - timedelta(hours=1)


def test_a_press_more_than_30_days_old_is_refused(signed_in):
    _, users, as_, with_token = signed_in
    order = own_order(as_, users)
    old = datetime.now(timezone.utc) - timedelta(days=31)

    response = with_token("tech").post(f"/workshop/work-orders/{order['id']}/start", json={"at": iso(old)})

    assert response.status_code == 422
    assert response.json()["detail"] == ACTION_TOO_OLD
    assert sessions_of(order["id"]) == []


def test_a_time_without_a_time_zone_is_refused(signed_in):
    _, users, as_, with_token = signed_in
    order = own_order(as_, users)

    response = with_token("tech").post(
        f"/workshop/work-orders/{order['id']}/start", json={"at": "2026-12-06T10:00:00"},
    )

    assert response.status_code == 422


def test_sessions_of_one_person_never_overlap(signed_in):
    """Påbörja sent later with a time before the person's last session
    ended starts when that session ended."""
    _, users, as_, with_token = signed_in
    first, second = own_order(as_, users), own_order(as_, users)
    api = with_token("tech")
    t0 = datetime.now(timezone.utc) - timedelta(hours=4)
    assert api.post(f"/workshop/work-orders/{first['id']}/start", json={"at": iso(t0)}).status_code == 200
    assert api.post(f"/workshop/work-orders/{first['id']}/pause", json={"at": iso(t0 + timedelta(hours=2))}).status_code == 200

    response = api.post(f"/workshop/work-orders/{second['id']}/start", json={"at": iso(t0 + timedelta(hours=1))})

    assert response.status_code == 200
    [session] = sessions_of(second["id"])
    assert session.started_at == t0 + timedelta(hours=2)


def test_starting_another_job_pauses_the_first_at_the_press(signed_in):
    _, users, as_, with_token = signed_in
    first, second = own_order(as_, users), own_order(as_, users)
    api = with_token("tech")
    t0 = datetime.now(timezone.utc) - timedelta(hours=2)
    assert api.post(f"/workshop/work-orders/{first['id']}/start", json={"at": iso(t0)}).status_code == 200

    assert api.post(f"/workshop/work-orders/{second['id']}/start", json={"at": iso(t0 + timedelta(minutes=30))}).status_code == 200

    [earlier] = sessions_of(first["id"])
    [later] = sessions_of(second["id"])
    assert earlier.ended_at == t0 + timedelta(minutes=30)
    assert later.started_at == t0 + timedelta(minutes=30)


def test_a_pause_sent_with_a_time_before_the_start_gives_no_time(signed_in):
    _, users, as_, with_token = signed_in
    order = own_order(as_, users)
    api = with_token("tech")
    t0 = datetime.now(timezone.utc) - timedelta(hours=1)
    assert api.post(f"/workshop/work-orders/{order['id']}/start", json={"at": iso(t0)}).status_code == 200

    response = api.post(f"/workshop/work-orders/{order['id']}/pause", json={"at": iso(t0 - timedelta(minutes=5))})

    assert response.status_code == 200
    assert response.json()["worked_seconds"] == 0


def test_klar_sent_later_ends_the_job_when_it_was_pressed(signed_in):
    _, users, as_, with_token = signed_in
    order = own_order(as_, users)
    api = with_token("tech")
    t0 = datetime.now(timezone.utc) - timedelta(hours=3)
    assert api.post(f"/workshop/work-orders/{order['id']}/start", json={"at": iso(t0)}).status_code == 200

    response = api.post(
        f"/workshop/work-orders/{order['id']}/complete", json={"at": iso(t0 + timedelta(minutes=50))},
    )

    assert response.status_code == 200, response.text
    job = response.json()
    assert job["status"] == "completed"
    assert job["billed_hours"] == "1.00"
    assert datetime.fromisoformat(job["completed_at"]) == t0 + timedelta(minutes=50)


# -------------------------
# Work texts written at the same time
# -------------------------

def write(api, order, text, based_on=None, at=None):
    body = {"work_text": text}
    if based_on is not None:
        body["work_text_based_on"] = based_on
    if at is not None:
        body["work_text_edited_at"] = iso(at)
    response = api.patch(f"/workshop/work-orders/{order['id']}", json=body)
    assert response.status_code == 200, response.text
    return response.json()


def versions(api, order):
    return api.get(f"/workshop/work-orders/{order['id']}").json()["text_versions"]


def test_writing_on_from_the_current_text_keeps_no_versions(signed_in):
    _, users, as_, with_token = signed_in
    order = own_order(as_, users)
    api = with_token("tech")

    write(api, order, "Bytt", based_on="")
    job = write(api, order, "Bytt skivor", based_on="Bytt")

    assert job["work_text"] == "Bytt skivor"
    assert job["work_text_edited_by"] == str(users["tech"])
    assert versions(api, order) == []


def test_an_older_offline_text_loses_to_a_later_one_and_is_kept(signed_in):
    _, users, as_, with_token = signed_in
    order = own_order(as_, users)
    now = datetime.now(timezone.utc)
    write(with_token("admin"), order, "Kontorets text", based_on="", at=now - timedelta(minutes=5))

    # The technician wrote while offline, before the office did.
    job = write(with_token("tech"), order, "Teknikerns text", based_on="", at=now - timedelta(minutes=30))

    assert job["work_text"] == "Kontorets text"
    [kept] = versions(with_token("tech"), order)
    assert kept["text"] == "Teknikerns text"
    assert kept["reason"] == "older_edit"
    assert kept["written_by"] == str(users["tech"])


def test_a_later_text_replaces_a_concurrent_one_and_keeps_it(signed_in):
    _, users, as_, with_token = signed_in
    order = own_order(as_, users)
    now = datetime.now(timezone.utc)
    write(with_token("admin"), order, "Kontorets text", based_on="", at=now - timedelta(minutes=30))

    job = write(with_token("tech"), order, "Teknikerns text", based_on="", at=now - timedelta(minutes=5))

    assert job["work_text"] == "Teknikerns text"
    [kept] = versions(with_token("tech"), order)
    assert kept["text"] == "Kontorets text"
    assert kept["reason"] == "replaced"
    assert kept["written_by"] == str(users["admin"])


def test_a_text_without_based_on_simply_replaces(signed_in):
    """Clients that do not send work_text_based_on keep the old behaviour."""
    _, users, as_, with_token = signed_in
    order = own_order(as_, users)
    write(with_token("admin"), order, "Första")

    job = write(with_token("tech"), order, "Andra")

    assert job["work_text"] == "Andra"
    assert versions(with_token("tech"), order) == []
