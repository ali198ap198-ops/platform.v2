"""Lägg upp lagret: the company's own lists of articles, customers and
machines read in (setup_import.py). Articles need MANAGE_PARTS (stock and
administrators); customers and machines MANAGE_REGISTRY (office and
administrators)."""

import json

from typing import Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.security.permissions import Permission, has_permission
from app.workshop import setup_import
from app.workshop.dependencies import WorkshopActor, require_workshop_permission
from app.workshop.integration.files import MAX_FILE_BYTES


router = APIRouter(prefix="/setup-import")

setup_user = require_workshop_permission(Permission.MANAGE_PARTS, Permission.MANAGE_REGISTRY)

Entity = Literal["parts", "customers", "machines"]
_NEEDS = {"parts": Permission.MANAGE_PARTS, "customers": Permission.MANAGE_REGISTRY,
          "machines": Permission.MANAGE_REGISTRY}


def _allowed(actor: WorkshopActor) -> list[str]:
    return [entity for entity in setup_import.ENTITIES if has_permission(actor.role, _NEEDS[entity])]


def _check_entity(actor: WorkshopActor, entity: str) -> None:
    if entity not in _allowed(actor):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Insufficient permissions")


def _mapping(text: str) -> dict[str, str | None]:
    try:
        value = json.loads(text)
    except ValueError as error:
        raise HTTPException(status_code=422, detail="The column choice is not valid JSON") from error
    if not isinstance(value, dict) or not all(
        isinstance(key, str) and (item is None or isinstance(item, str)) for key, item in value.items()
    ):
        raise HTTPException(status_code=422, detail="The column choice must map each field to a column name")
    return value


@router.get("/fields")
def fields(actor: WorkshopActor = Depends(setup_user)):
    """The fields of each list, and which lists this user may read in."""
    return {"fields": setup_import.field_names(), "allowed": _allowed(actor)}


@router.post("/read")
def read_file(
    file: UploadFile = File(description="An Excel workbook (.xlsx) or a CSV file, at most 5 MB"),
    actor: WorkshopActor = Depends(setup_user),
):
    """The file's columns, its first rows, what list it most likely is and
    the suggested column for every field. Nothing is saved."""
    content = file.file.read(MAX_FILE_BYTES + 1)
    result = setup_import.describe(content)
    allowed = _allowed(actor)
    if result["entity"] not in allowed:
        result["entity"] = allowed[0]
    return result


def _run(file: UploadFile, entity: str, mapping: str, save: bool, db: Session, actor: WorkshopActor) -> dict:
    _check_entity(actor, entity)
    content = file.file.read(MAX_FILE_BYTES + 1)
    return setup_import.run(db, actor.tenant_id, actor.user_id, entity, content, _mapping(mapping), save,
                            file.filename)


@router.post("/check")
def check_file(
    file: UploadFile = File(),
    entity: Entity = Form(),
    mapping: str = Form(description='JSON: {"field": "column name"}'),
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(setup_user),
):
    """What saving would do: new, changed and unchanged rows and every
    error. Nothing is saved."""
    return _run(file, entity, mapping, False, db, actor)


@router.post("/save")
def save_file(
    file: UploadFile = File(),
    entity: Entity = Form(),
    mapping: str = Form(description='JSON: {"field": "column name"}'),
    db: Session = Depends(get_db),
    actor: WorkshopActor = Depends(setup_user),
):
    """The same as check, saved, when no row has an error. With any error
    nothing is saved and `saved` is false."""
    return _run(file, entity, mapping, True, db, actor)
