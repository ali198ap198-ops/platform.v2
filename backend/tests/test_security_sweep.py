"""Every address of the API, taken from the app itself, so that a new one is
checked without anybody adding it here:

- without a sign-in it answers 401 (except the few that are public);
- another company gets nothing of a company's own data, whatever id it
  asks for, and changes nothing of it;
- the stock history adds up to the balances.

The company that is asked about is the demo workshop, which has something
of nearly everything."""

import re
import uuid

import pytest

from fastapi.routing import APIRoute
from sqlalchemy import func, select, text

import create_demo_data

from app.all_models import metadata
from app.core.config import settings
from app.main import app
from app.security.permissions import UserRole
from app.workshop import reports
from app.workshop.addons.switches import ADDONS
from app.workshop.models import StockBalanceDB, StockLotBalanceDB, StockMovementDB
from conftest import TestingSessionLocal
from test_billing import ok
from test_chemicals import give_sheet, registered
from test_feedback import png
from test_locations import new_shop
from test_setup_runs import save, stock_list
from test_workshop import act_as


PUBLIC = {
    ("GET", "/"), ("GET", "/health"), ("GET", "/health/ready"),
    ("POST", "/auth/login"), ("POST", "/auth/refresh"), ("POST", "/auth/logout"),
    ("POST", "/auth/password-reset"), ("POST", "/auth/password-reset/confirm"), ("POST", "/public/requests"),
}
UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")

# What the ids in the addresses are the ids of. A new name has to be added.
TABLES = {
    "action": None, "addon_key": None, "entity": None, "file_format": None,
    "basis_document_id": "addon_basis_documents", "claim_id": "addon_warranty_claims", "decision_id": "addon_basis_decisions",
    "identification_id": "addon_identifications", "kit_id": "addon_kits", "question_id": "addon_questions", "quote_id": "addon_quotes",
    "shipment_id": "addon_shipments",
    "barcode_id": "part_barcodes", "campaign_id": "campaigns", "charge_id": "work_order_charges", "check_id": "work_order_checks",
    "chemical_id": "chemicals", "conversation_id": "conversations", "count_id": "stock_counts", "customer_id": "customers",
    "day_id": "work_days", "deviation_id": "deviations", "document_id": "knowledge_documents", "feedback_id": "feedback",
    "hold_id": "work_order_invoice_holds", "invoice_id": "invoice_bases", "line_id": "stock_count_lines", "location_id": "stock_locations",
    "lot_id": "stock_lots", "machine_id": "machines", "number_id": "part_numbers", "order_id": "purchase_orders",
    "part_id": "parts", "photo_id": "work_order_photos", "proposal_id": "assistant_proposals",
    "reconciliation_id": "reconciliations", "request_id": "contact_requests", "run_id": "setup_import_runs",
    "session_id": "work_sessions", "sheet_id": "chemical_sheets", "supplier_id": "suppliers", "template_id": "service_templates",
    "tenant_id": "tenants", "thread": "users", "unknown_id": "stock_count_unknowns", "user_id": "users", "work_order_id": "work_orders",
}
NOT_IN_THE_DEMO = {"check_id", "conversation_id", "document_id", "proposal_id", "reconciliation_id", "request_id"}
# The add-ons of Tillägg are off in the demo; tests/test_addons.py has one
# company ask for another's.
NOT_IN_THE_DEMO |= {name for name, table in TABLES.items() if (table or "").startswith("addon_")}
WORDS = {"file_format": "csv", "entity": "parts", "action": "approve", "addon_key": "nothing"}


def addresses(routes=None, prefix=""):
    for route in app.routes if routes is None else routes:
        if isinstance(route, APIRoute):
            for method in route.methods:
                yield method, prefix + route.path
            continue
        inner = getattr(route, "original_router", None) or getattr(route, "router", None) or route
        context = getattr(route, "include_context", None)
        if getattr(inner, "routes", None):
            yield from addresses(inner.routes, prefix + (getattr(context, "prefix", "") or ""))


ADDRESSES = sorted(set(addresses()))


def test_the_sweep_sees_the_whole_api():
    listed = {(method.upper(), path) for path, methods in app.openapi()["paths"].items() for method in methods}
    assert listed <= set(ADDRESSES) and len(listed) > 200
    names = {name for _, path in ADDRESSES for name in re.findall(r"{(\w+)}", path)}
    assert names <= set(TABLES), "Say in TABLES what the new id belongs to"


def test_every_address_needs_a_sign_in(client):
    for method, path in ADDRESSES:
        if (method, path) in PUBLIC:
            continue
        address = re.sub(r"{(\w+)}", lambda name: WORDS.get(name[1], str(uuid.uuid4())), path)
        answer = client.request(method, address)
        assert answer.status_code == 401, (method, path, answer.status_code)


def row_ids(db, table):
    return [str(each) for each in db.scalars(select(metadata.tables[table].c.id)).all()] if table else []


def everything(db):
    """What is stored, table by table, to see that nothing has changed."""
    return {
        table.name: db.execute(text(f'SELECT count(*), md5(coalesce(string_agg(t::text, \'|\' ORDER BY t::text), \'\')) FROM "{table.name}" t')).one()
        for table in metadata.sorted_tables if table.name not in ("idempotency_records", "login_attempts")
    }


@pytest.fixture
def demo(client, monkeypatch, tmp_path):
    """The demo workshop, with something more in it, and a stranger's company."""
    monkeypatch.setattr(settings, "STORAGE_DIR", tmp_path)
    monkeypatch.setattr(settings, "ENVIRONMENT", "development")
    monkeypatch.setattr(create_demo_data, "SessionLocal", TestingSessionLocal)
    create_demo_data.main()
    with TestingSessionLocal() as db:
        tenants, users = metadata.tables["tenants"], metadata.tables["users"]
        tenant_id = db.scalar(select(tenants.c.id).where(tenants.c.slug == create_demo_data.SLUG))
        admin = db.scalar(select(users.c.id).where(users.c.tenant_id == tenant_id, users.c.role == UserRole.CUSTOMER_ADMIN.value))

    def as_(who):
        act_as(client, UserRole.CUSTOMER_ADMIN, tenant_id, admin)
        return client

    part = as_("admin").get("/workshop/parts").json()[0]
    chemical = registered(as_, part)
    assert give_sheet(as_, chemical).status_code == 201
    assert as_("admin").get("/workshop/deviations").status_code == 200
    sent = as_("admin").post("/feedback", data={"kind": "problem", "message": "Hjälp", "page": "/lager"},
                             files={"file": ("bild.png", png(), "image/png")})
    assert sent.status_code == 201 and sent.json()["has_image"], sent.text
    ok(as_("admin").post("/workshop/attendance/clock", json={"action": "in"}))
    order = as_("admin").get("/workshop/work-orders").json()[0]
    ok(as_("admin").post(f"/workshop/work-orders/{order['id']}/photos", data={"kind": "other"},
                         files={"file": ("foto.png", png(), "image/png")}), 201)
    save(as_, stock_list("NY-1;Filter;120;70;9"))
    supplier = as_("admin").get("/workshop/suppliers").json()[0]
    ok(as_("admin").post("/workshop/purchase-orders", json={
        "supplier_id": supplier["id"], "lines": [{"part_id": part["id"], "quantity": 1}]}), 201)
    return client, tenant_id


def test_a_stranger_reads_and_changes_nothing(demo):
    client, _ = demo
    stranger_id, users, as_ = new_shop(client)
    as_("admin").get("/workshop/locations")
    for key in ADDONS:
        ok(as_("admin").put(f"/workshop/addons/switches/{key}", json={"enabled": True}))
    with TestingSessionLocal() as db:
        # Everything that is not the stranger's own.
        own = {str(stranger_id)} | {str(each) for each in users.values()}
        for table in metadata.sorted_tables:
            if "tenant_id" in table.c and "id" in table.c:
                own |= {str(each) for each in db.scalars(select(table.c.id).where(table.c.tenant_id == stranger_id))}
        foreign = {name: [each for each in row_ids(db, table) if each not in own] for name, table in TABLES.items()}
        all_foreign = set()
        for table in metadata.sorted_tables:
            if "id" in table.c and str(table.c.id.type) == "UUID":
                all_foreign |= set(row_ids(db, table.name))
        all_foreign -= own

    # The demo workshop lacks these; their own tests ask as a stranger.
    assert {name for name, ids in foreign.items() if TABLES[name] and not ids} <= NOT_IN_THE_DEMO

    asked = 0
    for method, path in ADDRESSES:
        if (method, path) in PUBLIC or method != "GET":
            continue
        names = re.findall(r"{(\w+)}", path)
        address = re.sub(r"{(\w+)}", lambda name: WORDS.get(name[1]) or (foreign[name[1]] or [str(uuid.uuid4())])[0], path)
        answer = client.get(address)
        ids = [name for name in names if name not in WORDS]
        if ids and answer.status_code == 200 and "{thread}" not in path:
            pytest.fail(f"{path} answers for another company's id")
        assert answer.status_code < 500, (path, answer.status_code)
        if answer.headers.get("content-type", "").startswith("application/json"):
            asked_for = set(UUID.findall(address))
            seen = set(UUID.findall(answer.text)) & all_foreign - asked_for
            assert not seen, (path, seen)
        asked += 1
    assert asked > 80

    with TestingSessionLocal() as db:
        before = everything(db)
    for method, path in ADDRESSES:
        if (method, path) in PUBLIC or method == "GET" or not re.search(r"{(?!entity)\w+}", path):
            continue
        address = re.sub(r"{(\w+)}", lambda name: WORDS.get(name[1]) or (foreign[name[1]] or [str(uuid.uuid4())])[0], path)
        answer = client.request(method, address, json={})
        assert 400 <= answer.status_code < 500, (method, path, answer.status_code)
    with TestingSessionLocal() as db:
        after = everything(db)
    assert [name for name in before if before[name] != after[name]] == []


def test_the_history_adds_up_to_the_balances(demo):
    """Every balance can be explained by its movements, per batch too."""
    with TestingSessionLocal() as db:
        moved = {
            (part, place): quantity for part, place, quantity in db.execute(
                select(StockMovementDB.part_id, StockMovementDB.location_id, func.sum(StockMovementDB.quantity))
                .group_by(StockMovementDB.part_id, StockMovementDB.location_id))
        }
        held = {(row.part_id, row.location_id): row.quantity for row in db.scalars(select(StockBalanceDB))}
        assert len(held) > 10
        for key in moved.keys() | held.keys():
            assert moved.get(key, 0) == held.get(key, 0), key
        batches = {}
        for row in db.scalars(select(StockLotBalanceDB)):
            key = (row.part_id, row.location_id)
            batches[key] = batches.get(key, 0) + row.quantity
        assert batches and all(quantity <= max(held[key], 0) for key, quantity in batches.items())


def test_the_sum_of_the_stock_is_the_reports_sum(demo):
    _, tenant_id = demo
    with TestingSessionLocal() as db:
        listed, summed = reports.stock_value(db, tenant_id), reports.stock_worth(db, tenant_id)
    assert summed["purchase_value"] == listed["purchase_value"] > 0
    assert summed["without_purchase_price"] == listed["without_purchase_price"]
