"""The part register: units and decimal quantities, prices, minimum level,
barcodes and the part image."""

import importlib.util
import io
import threading
import uuid

from decimal import Decimal
from pathlib import Path
from typing import get_args

import pytest

from alembic import command
from alembic.script import ScriptDirectory
from fastapi import HTTPException
from PIL import Image
from sqlalchemy import select, text

from conftest import TestingSessionLocal, alembic_config, test_engine

from app.core.config import settings
from app.security.permissions import UserRole
from app.workshop import schemas
from app.workshop.barcodes import barcode_problem, gtin_check_digit
from app.workshop.common import claim_code
from app.workshop.models import BARCODE_SYMBOLOGIES, PartNumberDB
from app.workshop.parts_service import CODE_IS_BARCODE, CODE_IS_NUMBER, parts_service

from test_workshop import act_as, create_tenant, create_user


# The newest migration: what the test database is at.
HEAD = ScriptDirectory.from_config(alembic_config(None)).get_current_head()


EAN = "7350012405991"
OTHER_EAN = "7350012908997"


@pytest.fixture
def shop(client):
    """Two tenants, each with an administrator, a warehouse worker and a
    technician."""
    tenants = {}
    with TestingSessionLocal() as db:
        for name in ("Verkstad", "Granne"):
            tenant = create_tenant(db, name)
            tenants[name] = {
                "id": tenant.id,
                **{
                    role: create_user(db, tenant.id, role=role.value).id
                    for role in (UserRole.CUSTOMER_ADMIN, UserRole.WAREHOUSE, UserRole.TECHNICIAN)
                },
            }
    return tenants


def as_(client, shop, role=UserRole.CUSTOMER_ADMIN, tenant="Verkstad"):
    act_as(client, role, shop[tenant]["id"], shop[tenant][role])
    return client


def new_part(client, shop, tenant="Verkstad", **fields):
    body = {"article_number": uuid.uuid4().hex[:8], "name": "Filter", **fields}
    response = as_(client, shop, tenant=tenant).post("/workshop/parts", json=body)
    assert response.status_code == 201, response.text
    return response.json()


def new_order(client, shop, tenant="Verkstad"):
    response = as_(client, shop, tenant=tenant).post("/workshop/work-orders", json={})
    assert response.status_code == 201, response.text
    return response.json()


def parts_by_id(client, shop, tenant="Verkstad"):
    return {p["id"]: p for p in as_(client, shop, tenant=tenant).get("/workshop/parts").json()}


# -------------------------
# Units and decimal quantities
# -------------------------

def test_a_part_has_unit_prices_and_minimum_level(client, shop):
    part = new_part(
        client, shop, unit="l", whole_units=False, initial_stock="182.5",
        unit_price="79", purchase_price="41.10", min_level=50,
    )
    assert part["unit"] == "l"
    assert part["whole_units"] is False
    # Quantities are JSON numbers; money stays a string.
    assert part["stock_quantity"] == 182.5
    assert part["min_level"] == 50
    assert part["unit_price"] == "79.00"
    assert part["purchase_price"] == "41.10"
    assert part["below_minimum"] is False


def test_new_parts_default_to_whole_pieces_without_minimum(client, shop):
    part = new_part(client, shop)
    assert part["unit"] == "st"
    assert part["whole_units"] is True
    assert part["purchase_price"] is None
    assert part["min_level"] is None
    assert part["below_minimum"] is False
    assert part["barcodes"] == []
    assert part["has_image"] is False


def test_stock_below_the_minimum_level_is_flagged(client, shop):
    part = new_part(client, shop, initial_stock=3, min_level=4)
    assert part["below_minimum"] is True

    response = as_(client, shop).patch(f"/workshop/parts/{part['id']}", json={"min_level": 3})
    assert response.json()["below_minimum"] is False

    response = as_(client, shop).patch(f"/workshop/parts/{part['id']}", json={"min_level": None})
    assert response.json()["min_level"] is None
    assert response.json()["below_minimum"] is False


def test_decimal_quantities_for_parts_sold_by_the_litre(client, shop):
    part = new_part(client, shop, unit="l", whole_units=False, initial_stock=20, unit_price="79")
    order = new_order(client, shop)
    tech = as_(client, shop, UserRole.TECHNICIAN)

    response = tech.post("/workshop/withdrawals", json={
        "part_id": part["id"], "work_order_id": order["id"], "quantity": 4.333,
    })
    assert response.status_code == 201, response.text
    assert response.json()["quantity"] == 4.333

    response = tech.post("/workshop/returns", json={
        "part_id": part["id"], "work_order_id": order["id"], "quantity": "0.5",
    })
    assert response.status_code == 201, response.text

    assert parts_by_id(client, shop)[part["id"]]["stock_quantity"] == 16.167

    detail = tech.get(f"/workshop/work-orders/{order['id']}").json()
    [line] = detail["lines"]
    assert line["quantity"] == 3.833
    assert line["unit"] == "l"
    # 3.833 l at 79 kr is 302.807 kr: rounded to whole öre, halves up.
    assert line["amount"] == "302.81"


def test_more_than_three_decimals_are_refused(client, shop):
    part = new_part(client, shop, unit="l", whole_units=False, initial_stock=20)
    order = new_order(client, shop)
    response = as_(client, shop, UserRole.TECHNICIAN).post("/workshop/withdrawals", json={
        "part_id": part["id"], "work_order_id": order["id"], "quantity": "0.0001",
    })
    assert response.status_code == 422


@pytest.mark.parametrize("path, body", [
    ("/workshop/withdrawals", {"quantity": 1.5}),
    ("/workshop/returns", {"quantity": 0.5}),
    ("/workshop/reconciliations", {"actual_quantity": 2.5}),
])
def test_whole_unit_parts_refuse_decimals(client, shop, path, body):
    part = new_part(client, shop, initial_stock=10)
    order = new_order(client, shop)
    admin = as_(client, shop)
    # Something on the order to return.
    assert admin.post("/workshop/withdrawals", json={
        "part_id": part["id"], "work_order_id": order["id"], "quantity": 2,
    }).status_code == 201

    response = admin.post(path, json={"part_id": part["id"], "work_order_id": order["id"], **body})

    assert response.status_code == 422
    assert response.json()["detail"] == "The part is counted in whole units"
    assert parts_by_id(client, shop)[part["id"]]["stock_quantity"] == 8


def test_whole_unit_receipt_with_decimals_is_refused(client, shop):
    part = new_part(client, shop)
    response = as_(client, shop).post(
        "/workshop/receipts", json={"part_id": part["id"], "quantity": 1.5},
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert response.status_code == 422
    assert parts_by_id(client, shop)[part["id"]]["stock_quantity"] == 0


def test_whole_unit_part_cannot_start_with_decimals(client, shop):
    for fields in ({"initial_stock": 1.5}, {"min_level": 0.5}):
        response = as_(client, shop).post("/workshop/parts", json={
            "article_number": uuid.uuid4().hex[:8], "name": "Filter", **fields,
        })
        assert response.status_code == 422, fields


def test_switching_to_whole_units_needs_whole_quantities(client, shop):
    part = new_part(client, shop, unit="m", whole_units=False, initial_stock="2.5")
    path = f"/workshop/parts/{part['id']}"

    response = as_(client, shop).patch(path, json={"whole_units": True})
    assert response.status_code == 409
    assert response.json()["detail"].startswith("The part has a quantity with decimals")

    as_(client, shop, UserRole.WAREHOUSE).post(
        "/workshop/reconciliations", json={"part_id": part["id"], "actual_quantity": 3},
    )
    [count] = as_(client, shop).get("/workshop/reconciliations").json()
    assert as_(client, shop).post(
        f"/workshop/reconciliations/{count['id']}/review", json={"decision": "approved"},
    ).status_code == 200

    response = as_(client, shop).patch(path, json={"whole_units": True, "unit": "st"})
    assert response.status_code == 200, response.text
    assert response.json()["whole_units"] is True
    assert response.json()["unit"] == "st"


def test_switching_to_whole_units_refuses_a_package_with_decimals(client, shop):
    part = new_part(client, shop, unit="l", whole_units=False)
    assert as_(client, shop).post(f"/workshop/parts/{part['id']}/barcodes", json={
        "code": EAN, "symbology": "ean13", "package": "dunk", "factor": "2.5",
    }).status_code == 201

    response = as_(client, shop).patch(f"/workshop/parts/{part['id']}", json={"whole_units": True})
    assert response.status_code == 409


def test_unit_is_trimmed_and_required(client, shop):
    part = new_part(client, shop, unit="  kg ")
    assert part["unit"] == "kg"
    response = as_(client, shop).patch(f"/workshop/parts/{part['id']}", json={"unit": "  "})
    assert response.status_code == 422


# -------------------------
# Barcodes
# -------------------------

def add_barcode(client, shop, part, tenant="Verkstad", **fields):
    body = {"code": EAN, "symbology": "ean13", **fields}
    return as_(client, shop, tenant=tenant).post(f"/workshop/parts/{part['id']}/barcodes", json=body)


def test_a_part_can_have_several_barcodes_with_packages(client, shop):
    part = new_part(client, shop)
    single = add_barcode(client, shop, part)
    box = add_barcode(client, shop, part, code=OTHER_EAN, package="ask", factor=100)

    assert single.status_code == 201, single.text
    assert box.status_code == 201, box.text
    assert box.json()["package"] == "ask"
    assert box.json()["factor"] == 100
    assert single.json()["factor"] == 1
    assert box.json()["created_by"] == str(shop["Verkstad"][UserRole.CUSTOMER_ADMIN])

    listed = parts_by_id(client, shop)[part["id"]]["barcodes"]
    assert [(b["code"], b["package"], b["factor"]) for b in listed] == [
        (EAN, None, 1), (OTHER_EAN, "ask", 100),
    ]


@pytest.mark.parametrize("symbology, code, problem", [
    ("ean13", "7350012405990", "The check digit of the EAN-13 code is wrong"),
    ("ean13", "735001240599", "EAN-13 codes have exactly 13 digits"),
    ("ean8", "96385075", "The check digit of the EAN-8 code is wrong"),
    ("upca", "03600029145X", "UPC-A codes have exactly 12 digits"),
    ("code39", "abc-1", "Code 39 codes have only digits"),
])
def test_barcodes_are_checked_for_their_symbology(client, shop, symbology, code, problem):
    part = new_part(client, shop)
    response = add_barcode(client, shop, part, code=code, symbology=symbology)
    assert response.status_code == 422
    assert problem in response.text


def test_free_text_symbologies_accept_any_allowed_text(client, shop):
    part = new_part(client, shop)
    for symbology, code in (("code128", "Ab-12/x"), ("qr", "https://example.com/p/1"), ("other", "X 1")):
        assert add_barcode(client, shop, part, code=code, symbology=symbology).status_code == 201


def test_barcodes_refuse_invisible_characters(client, shop):
    part = new_part(client, shop)
    response = add_barcode(client, shop, part, code="AB​1", symbology="code128")
    assert response.status_code == 422


def test_a_barcode_belongs_to_one_part_in_the_tenant(client, shop):
    first, second = new_part(client, shop), new_part(client, shop)
    assert add_barcode(client, shop, first, code="abc-1", symbology="code128").status_code == 201

    # Compared like article numbers: trimmed and case-insensitive.
    response = add_barcode(client, shop, second, code=" ABC-1 ", symbology="code128")
    assert response.status_code == 409
    assert response.json()["detail"] == "The barcode already exists"

    other_tenant = new_part(client, shop, tenant="Granne")
    assert add_barcode(client, shop, other_tenant, tenant="Granne", code="abc-1",
                       symbology="code128").status_code == 201


def test_a_barcode_cannot_be_an_article_number_or_alias(client, shop):
    part = new_part(client, shop, article_number="FLT-1")
    other = new_part(client, shop)
    as_(client, shop).post(f"/workshop/parts/{part['id']}/aliases", json={"number": "GAMMAL-1"})

    for code in ("flt-1", "GAMMAL-1"):
        for target in (part, other):
            response = add_barcode(client, shop, target, code=code, symbology="code128")
            assert response.status_code == 409
            assert response.json()["detail"] == CODE_IS_NUMBER


def test_an_article_number_or_alias_cannot_be_a_barcode(client, shop):
    part = new_part(client, shop)
    assert add_barcode(client, shop, part).status_code == 201
    other = new_part(client, shop)
    admin = as_(client, shop)

    responses = [
        admin.post("/workshop/parts", json={"article_number": EAN, "name": "Kopia"}),
        admin.post(f"/workshop/parts/{other['id']}/aliases", json={"number": EAN}),
        admin.post(f"/workshop/parts/{other['id']}/primary-number", json={"number": EAN}),
    ]
    for response in responses:
        assert response.status_code == 409
        assert response.json()["detail"] == CODE_IS_BARCODE


def test_a_removed_barcode_can_be_used_again(client, shop):
    part = new_part(client, shop)
    barcode = add_barcode(client, shop, part).json()
    path = f"/workshop/parts/{part['id']}/barcodes/{barcode['id']}"

    assert as_(client, shop).delete(path).status_code == 204
    assert as_(client, shop).delete(path).status_code == 404
    assert parts_by_id(client, shop)[part["id"]]["barcodes"] == []

    other = new_part(client, shop)
    response = as_(client, shop).post(f"/workshop/parts/{other['id']}/aliases", json={"number": EAN})
    assert response.status_code == 201


def test_barcodes_of_another_tenant_cannot_be_touched(client, shop):
    theirs = new_part(client, shop, tenant="Granne")
    barcode = add_barcode(client, shop, theirs, tenant="Granne").json()

    admin = as_(client, shop)
    assert admin.post(f"/workshop/parts/{theirs['id']}/barcodes",
                      json={"code": OTHER_EAN, "symbology": "ean13"}).status_code == 404
    assert admin.delete(f"/workshop/parts/{theirs['id']}/barcodes/{barcode['id']}").status_code == 404

    mine = new_part(client, shop)
    assert admin.delete(f"/workshop/parts/{mine['id']}/barcodes/{barcode['id']}").status_code == 404


def test_package_factor_must_suit_the_unit(client, shop):
    pieces = new_part(client, shop)
    response = add_barcode(client, shop, pieces, package="ask", factor=2.5)
    assert response.status_code == 422

    litres = new_part(client, shop, unit="l", whole_units=False)
    assert add_barcode(client, shop, litres, package="dunk", factor=2.5).status_code == 201


@pytest.mark.parametrize("role", [UserRole.TECHNICIAN, UserRole.OFFICE])
def test_only_parts_managers_change_barcodes(client, shop, role, db_session):
    part = new_part(client, shop)
    barcode = add_barcode(client, shop, part).json()
    user = create_user(db_session, shop["Verkstad"]["id"], role=role.value)

    act_as(client, role, shop["Verkstad"]["id"], user.id)
    assert client.post(f"/workshop/parts/{part['id']}/barcodes",
                       json={"code": OTHER_EAN, "symbology": "ean13"}).status_code == 403
    assert client.delete(f"/workshop/parts/{part['id']}/barcodes/{barcode['id']}").status_code == 403


def test_a_warehouse_worker_manages_barcodes(client, shop):
    part = new_part(client, shop)
    as_(client, shop, UserRole.WAREHOUSE)
    assert client.post(f"/workshop/parts/{part['id']}/barcodes",
                       json={"code": EAN, "symbology": "ean13"}).status_code == 201


def test_a_barcode_waits_for_a_concurrent_alias_of_the_same_code(client, shop):
    """The advisory lock on the code serializes the two tables: a barcode
    started while an alias of the same code is being added sees the alias
    once it is committed, and is refused."""
    first, second = new_part(client, shop), new_part(client, shop)
    tenant_id = shop["Verkstad"]["id"]
    user_id = shop["Verkstad"][UserRole.CUSTOMER_ADMIN]

    holder = TestingSessionLocal()
    claim_code(holder, tenant_id, "CODE-1")

    outcome = {}

    def add():
        with TestingSessionLocal() as db:
            try:
                parts_service.add_barcode(db, tenant_id, uuid.UUID(second["id"]), user_id,
                                          schemas.PartBarcodeCreate(code="code-1", symbology="code128"))
                outcome["status"] = 201
            except HTTPException as error:
                outcome["status"] = error.status_code
                outcome["detail"] = error.detail

    worker = threading.Thread(target=add)
    worker.start()
    worker.join(timeout=1.0)
    assert worker.is_alive(), "The barcode should wait for the code lock"

    holder.add(PartNumberDB(tenant_id=tenant_id, part_id=uuid.UUID(first["id"]),
                            number="CODE-1", kind="alias", created_by=user_id))
    holder.commit()
    holder.close()

    worker.join(timeout=10)
    assert not worker.is_alive()
    assert outcome == {"status": 409, "detail": CODE_IS_NUMBER}


def test_symbology_names_match_the_database_check():
    assert set(get_args(schemas.BarcodeSymbology)) == set(BARCODE_SYMBOLOGIES)


@pytest.mark.parametrize("code", ["7350012405991", "4006381333931", "96385074", "036000291452"])
def test_gtin_check_digits_of_known_codes(code):
    assert gtin_check_digit(code[:-1]) == int(code[-1])


def test_free_text_symbologies_have_no_further_rule():
    assert barcode_problem("code128", "any text") is None
    assert barcode_problem("datamatrix", "]d2 0105") is None


# -------------------------
# Images
# -------------------------

@pytest.fixture
def storage(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "STORAGE_DIR", tmp_path)
    return tmp_path


def image_bytes(fmt="PNG", size=(40, 20), exif=None, color=(200, 30, 30)):
    image = Image.new("RGB", size, color)
    output = io.BytesIO()
    if exif is not None:
        image.save(output, format=fmt, exif=exif)
    else:
        image.save(output, format=fmt)
    return output.getvalue()


def upload(client, shop, part, content, name="bild.png", role=UserRole.CUSTOMER_ADMIN, tenant="Verkstad"):
    act_as(client, role, shop[tenant]["id"], shop[tenant][role])
    return client.put(f"/workshop/parts/{part['id']}/image", files={"file": (name, content, "image/png")})


def stored_files(storage):
    return sorted(p.name for p in Path(storage).rglob("*") if p.is_file())


def test_an_image_is_stored_as_webp_and_served_back(client, shop, storage):
    part = new_part(client, shop)
    response = upload(client, shop, part, image_bytes())
    assert response.status_code == 200, response.text
    assert response.json()["has_image"] is True
    file_name = response.json()["image_file"]
    assert file_name.endswith(".webp")

    served = as_(client, shop, UserRole.TECHNICIAN).get(f"/workshop/parts/{part['id']}/image")
    assert served.status_code == 200
    assert served.headers["content-type"] == "image/webp"
    assert served.headers["x-content-type-options"] == "nosniff"
    assert served.headers["cache-control"] == "private, max-age=86400"
    with Image.open(io.BytesIO(served.content)) as image:
        assert image.format == "WEBP"
        assert image.size == (40, 20)

    assert stored_files(storage) == [file_name]
    assert parts_by_id(client, shop)[part["id"]]["image_file"] == file_name


def test_images_are_turned_upright_scaled_and_stripped_of_metadata(client, shop, storage):
    exif = Image.Exif()
    exif[0x0112] = 6  # orientation: rotate 90 degrees clockwise to view
    exif[0x010F] = "Telefonen"  # camera make
    part = new_part(client, shop)

    response = upload(client, shop, part, image_bytes("JPEG", size=(4000, 2000), exif=exif), name="foto.jpg")
    assert response.status_code == 200, response.text

    served = as_(client, shop).get(f"/workshop/parts/{part['id']}/image")
    with Image.open(io.BytesIO(served.content)) as image:
        assert image.size == (800, 1600)
        assert len(image.getexif()) == 0
        assert "exif" not in image.info


def test_a_new_image_replaces_the_old_file(client, shop, storage):
    part = new_part(client, shop)
    first = upload(client, shop, part, image_bytes()).json()["image_file"]
    second = upload(client, shop, part, image_bytes(color=(0, 0, 200))).json()["image_file"]

    assert first != second
    assert stored_files(storage) == [second]


def test_removing_the_image_deletes_the_file(client, shop, storage):
    part = new_part(client, shop)
    upload(client, shop, part, image_bytes())

    response = as_(client, shop).delete(f"/workshop/parts/{part['id']}/image")
    assert response.status_code == 200
    assert response.json()["has_image"] is False
    assert stored_files(storage) == []
    assert as_(client, shop).get(f"/workshop/parts/{part['id']}/image").status_code == 404


@pytest.mark.parametrize("content", [
    b"%PDF-1.7 not an image",
    b"",
    image_bytes("GIF"),
    image_bytes("PNG")[:60],
])
def test_files_that_are_not_accepted_images_are_refused(client, shop, storage, content):
    part = new_part(client, shop)
    response = upload(client, shop, part, content)
    assert response.status_code == 422
    assert response.json()["detail"] == "The file is not a JPEG, PNG or WebP image"
    assert stored_files(storage) == []


def test_too_large_uploads_are_refused(client, shop, storage, monkeypatch):
    from app.workshop import part_images
    monkeypatch.setattr(part_images, "MAX_UPLOAD_BYTES", 100)
    part = new_part(client, shop)
    response = upload(client, shop, part, image_bytes(size=(400, 400)))
    assert response.status_code == 413
    assert stored_files(storage) == []


def test_huge_dimensions_are_refused_before_decoding(client, shop, storage, monkeypatch):
    from app.workshop import part_images
    monkeypatch.setattr(part_images, "MAX_PIXELS", 100)
    part = new_part(client, shop)
    response = upload(client, shop, part, image_bytes(size=(20, 20)))
    assert response.status_code == 422
    assert response.json()["detail"] == "The image has more than 50 megapixels"
    assert stored_files(storage) == []


def test_images_follow_tenant_and_role(client, shop, storage):
    theirs = new_part(client, shop, tenant="Granne")
    assert upload(client, shop, theirs, image_bytes(), tenant="Granne").status_code == 200

    admin = as_(client, shop)
    assert admin.get(f"/workshop/parts/{theirs['id']}/image").status_code == 404
    assert upload(client, shop, theirs, image_bytes()).status_code == 404
    assert admin.delete(f"/workshop/parts/{theirs['id']}/image").status_code == 404

    mine = new_part(client, shop)
    assert upload(client, shop, mine, image_bytes(), role=UserRole.TECHNICIAN).status_code == 403
    assert upload(client, shop, mine, image_bytes(), role=UserRole.WAREHOUSE).status_code == 200


def test_a_part_without_image_answers_404(client, shop, storage):
    part = new_part(client, shop)
    assert as_(client, shop).get(f"/workshop/parts/{part['id']}/image").status_code == 404


def test_a_failed_commit_removes_the_new_file(client, shop, storage, monkeypatch):
    from app.workshop import parts_service as module

    part = new_part(client, shop)
    old = upload(client, shop, part, image_bytes()).json()["image_file"]

    def failing_commit(db, *args, **kwargs):
        db.rollback()
        raise HTTPException(status_code=409, detail="The change conflicts with existing data")

    monkeypatch.setattr(module, "commit", failing_commit)
    assert upload(client, shop, part, image_bytes(color=(0, 200, 0))).status_code == 409
    assert stored_files(storage) == [old]
    assert parts_by_id(client, shop)[part["id"]]["image_file"] == old


# -------------------------
# Migration
# -------------------------

MIGRATION = Path(__file__).resolve().parent.parent / "migrations" / "versions" / \
    "8c1d5a7e3f20_add_part_register_fields_and_barcodes.py"


def load_migration():
    spec = importlib.util.spec_from_file_location("register_migration", MIGRATION)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_migration_uses_the_current_character_rule():
    from app.workshop.part_number_rules import FORBIDDEN_POSTGRES_CLASS
    assert load_migration().FORBIDDEN_POSTGRES_CLASS == FORBIDDEN_POSTGRES_CLASS


def test_whole_quantities_survive_a_downgrade_and_upgrade(client, shop):
    part = new_part(client, shop, initial_stock=7, purchase_price="10")
    with test_engine.begin() as connection:
        config = alembic_config(connection)
        command.downgrade(config, "6b3e0f2c9a71")
        assert connection.execute(
            text("SELECT stock_quantity FROM parts WHERE id = :id"), {"id": part["id"]}
        ).scalar() == 7
        command.upgrade(config, "head")
        stock, unit, whole = connection.execute(
            text("SELECT (SELECT sum(quantity) FROM stock_balances WHERE part_id = p.id), "
                 "unit, whole_units FROM parts p WHERE id = :id"), {"id": part["id"]}
        ).one()
    assert (stock, unit, whole) == (Decimal("7.000"), "st", True)


def test_the_downgrade_refuses_while_quantities_have_decimals(client, shop):
    part = new_part(client, shop, unit="l", whole_units=False, initial_stock="1.5")
    with test_engine.connect() as connection:
        config = alembic_config(connection)
        with pytest.raises(RuntimeError, match=r"decimals in parts\.stock_quantity"):
            # One transaction for the whole run, as `alembic downgrade` uses: the
            # step that already went down (the ledger) is rolled back with it.
            with connection.begin():
                command.downgrade(config, "6b3e0f2c9a71")
    with TestingSessionLocal() as db:
        assert db.execute(select(text("version_num")).select_from(text("alembic_version"))).scalar() \
            == HEAD
        assert db.execute(text("SELECT sum(quantity) FROM stock_balances WHERE part_id = :id"),
                          {"id": part["id"]}).scalar() == Decimal("1.500")
