"""The add-ons' addresses, under /workshop/addons."""

import uuid

from typing import Literal

from fastapi import APIRouter, Depends, File, Form, Query, UploadFile, status
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from app.database import get_db
from app.workshop import part_images
from app.workshop.addons import articles, basis, board, field, identify, kits, machine, quotes, schemas, switches
from app.workshop.dependencies import (
    WorkshopActor,
    company_manager,
    invoicer,
    job_editor,
    job_worker,
    parts_manager,
    price_viewer,
    registry_manager,
    stock_counter,
    stock_mover,
    viewer,
)
from app.workshop.price_access import WorkshopRoute


router = APIRouter(prefix="/addons", route_class=WorkshopRoute)
CREATED = status.HTTP_201_CREATED


@router.get("/switches")
def get_switches(db: Session = Depends(get_db), actor: WorkshopActor = Depends(viewer)):
    return switches.listed(db, actor.tenant_id)


@router.put("/switches/{addon_key}")
def put_switch(addon_key: str, data: schemas.Switch, db: Session = Depends(get_db), actor: WorkshopActor = Depends(company_manager)):
    return switches.switch(db, actor, addon_key, data.enabled)


# -------------------------
# Kontroll av underlag
# -------------------------

control = APIRouter(route_class=WorkshopRoute, dependencies=[switches.needs("basis_control")])


@control.get("/basis-control")
def get_basis_controls(db: Session = Depends(get_db), actor: WorkshopActor = Depends(invoicer)):
    return basis.listed(db, actor)


@control.get("/basis-control/{work_order_id}")
def get_basis_control(work_order_id: uuid.UUID, db: Session = Depends(get_db), actor: WorkshopActor = Depends(invoicer)):
    return basis.control(db, actor, work_order_id)


@control.post("/basis-control/{work_order_id}/documents", status_code=CREATED)
def add_document(work_order_id: uuid.UUID, data: schemas.BasisDocument, db: Session = Depends(get_db),
                 actor: WorkshopActor = Depends(invoicer)):
    return basis.add_document(db, actor, work_order_id, data)


@control.post("/basis-control/{work_order_id}/documents/{basis_document_id}/withdraw")
def withdraw_document(work_order_id: uuid.UUID, basis_document_id: uuid.UUID, data: schemas.Reason, db: Session = Depends(get_db),
                      actor: WorkshopActor = Depends(invoicer)):
    return basis.withdraw_document(db, actor, work_order_id, basis_document_id, data.reason)


@control.post("/basis-control/{work_order_id}/decisions", status_code=CREATED)
def decide(work_order_id: uuid.UUID, data: schemas.BasisDecision, db: Session = Depends(get_db),
           actor: WorkshopActor = Depends(invoicer)):
    return basis.decide(db, actor, work_order_id, data)


@control.post("/basis-control/{work_order_id}/decisions/{decision_id}/reverse")
def reverse(work_order_id: uuid.UUID, decision_id: uuid.UUID, data: schemas.Reason, db: Session = Depends(get_db),
            actor: WorkshopActor = Depends(invoicer)):
    return basis.reverse(db, actor, work_order_id, decision_id, data.reason)


@control.post("/basis-control/{work_order_id}/questions", status_code=CREATED)
def ask(work_order_id: uuid.UUID, data: schemas.Question, db: Session = Depends(get_db), actor: WorkshopActor = Depends(invoicer)):
    return basis.ask(db, actor, work_order_id, data)


@control.get("/questions")
def get_questions(db: Session = Depends(get_db), actor: WorkshopActor = Depends(job_editor)):
    return basis.questions(db, actor)


@control.post("/questions/{question_id}/answer")
def answer(question_id: uuid.UUID, data: schemas.Answer, db: Session = Depends(get_db), actor: WorkshopActor = Depends(job_editor)):
    return basis.answer(db, actor, question_id, data)


@control.get("/material-check/{work_order_id}")
def get_material_check(work_order_id: uuid.UUID, db: Session = Depends(get_db), actor: WorkshopActor = Depends(job_editor)):
    return basis.material_check(db, actor, work_order_id)


# -------------------------
# The floor
# -------------------------

floor = APIRouter(route_class=WorkshopRoute, dependencies=[switches.needs("field")])


@floor.get("/favorites")
def get_favorites(db: Session = Depends(get_db), actor: WorkshopActor = Depends(job_worker)):
    return field.favorites(db, actor)


@floor.put("/favorites/{part_id}")
def add_favorite(part_id: uuid.UUID, db: Session = Depends(get_db), actor: WorkshopActor = Depends(job_worker)):
    return field.set_favorite(db, actor, part_id, True)


@floor.delete("/favorites/{part_id}")
def remove_favorite(part_id: uuid.UUID, db: Session = Depends(get_db), actor: WorkshopActor = Depends(job_worker)):
    return field.set_favorite(db, actor, part_id, False)


@floor.get("/work-orders/{work_order_id}/withdrawals")
def get_order_withdrawals(work_order_id: uuid.UUID, db: Session = Depends(get_db), actor: WorkshopActor = Depends(viewer)):
    return field.withdrawals(db, actor, work_order_id)


@floor.post("/returns", status_code=CREATED)
def give_back(data: schemas.LinkedReturn, db: Session = Depends(get_db), actor: WorkshopActor = Depends(job_worker)):
    return field.give_back(db, actor, data)


@floor.get("/shipments")
def get_shipments(db: Session = Depends(get_db), actor: WorkshopActor = Depends(viewer)):
    return field.shipments(db, actor)


@floor.post("/shipments", status_code=CREATED)
def send_shipment(data: schemas.Shipment, db: Session = Depends(get_db), actor: WorkshopActor = Depends(stock_mover)):
    return field.send(db, actor, data)


@floor.post("/shipments/{shipment_id}/receive")
def receive_shipment(shipment_id: uuid.UUID, data: schemas.ShipmentReceipt, db: Session = Depends(get_db),
                     actor: WorkshopActor = Depends(stock_mover)):
    return field.receive(db, actor, shipment_id, data)


@floor.post("/shipments/{shipment_id}/cancel")
def cancel_shipment(shipment_id: uuid.UUID, db: Session = Depends(get_db), actor: WorkshopActor = Depends(stock_mover)):
    return field.cancel(db, actor, shipment_id)


# -------------------------
# The machine
# -------------------------

machines = APIRouter(route_class=WorkshopRoute, dependencies=[switches.needs("machine")])


@machines.get("/machines/{machine_id}/timeline")
def get_timeline(machine_id: uuid.UUID, db: Session = Depends(get_db), actor: WorkshopActor = Depends(viewer)):
    return machine.timeline(db, actor, machine_id)


@machines.put("/machines/{machine_id}/facts")
def put_machine_facts(machine_id: uuid.UUID, data: schemas.MachineFacts, db: Session = Depends(get_db),
                      actor: WorkshopActor = Depends(registry_manager)):
    return machine.set_facts(db, actor, machine_id, data)


@machines.get("/work-orders/{work_order_id}/payers")
def get_payers(work_order_id: uuid.UUID, db: Session = Depends(get_db), actor: WorkshopActor = Depends(price_viewer)):
    return machine.payers(db, actor, work_order_id)


@machines.put("/work-orders/{work_order_id}/payers")
def put_payers(work_order_id: uuid.UUID, data: schemas.Payers, db: Session = Depends(get_db),
               actor: WorkshopActor = Depends(invoicer)):
    return machine.set_payers(db, actor, work_order_id, data)


@machines.get("/warranty-claims")
def get_claims(db: Session = Depends(get_db), actor: WorkshopActor = Depends(price_viewer)):
    return machine.claims(db, actor)


@machines.post("/work-orders/{work_order_id}/warranty-claims", status_code=CREATED)
def add_claim(work_order_id: uuid.UUID, data: schemas.Claim, db: Session = Depends(get_db),
              actor: WorkshopActor = Depends(invoicer)):
    return machine.add_claim(db, actor, work_order_id, data)


@machines.post("/warranty-claims/{claim_id}/events", status_code=CREATED)
def add_claim_event(claim_id: uuid.UUID, data: schemas.ClaimEvent, db: Session = Depends(get_db),
                    actor: WorkshopActor = Depends(invoicer)):
    return machine.claim_event(db, actor, claim_id, data)


# -------------------------
# Articles
# -------------------------

registry = APIRouter(route_class=WorkshopRoute, dependencies=[switches.needs("articles")])


@registry.get("/articles")
def search_articles(q: str = Query(min_length=1, max_length=100), db: Session = Depends(get_db),
                    actor: WorkshopActor = Depends(viewer)):
    return articles.search(db, actor, q)


@registry.post("/articles/match")
def match_numbers(data: schemas.NumberRows, db: Session = Depends(get_db), actor: WorkshopActor = Depends(parts_manager)):
    return articles.match(db, actor, data)


@registry.get("/differences")
def get_differences(db: Session = Depends(get_db), actor: WorkshopActor = Depends(stock_counter)):
    return articles.differences(db, actor)


@registry.get("/differences/{part_id}/movements")
def get_part_movements(part_id: uuid.UUID, db: Session = Depends(get_db), actor: WorkshopActor = Depends(stock_counter)):
    return articles.movements(db, actor, part_id)


@registry.post("/differences/{part_id}/recount")
def recount(part_id: uuid.UUID, db: Session = Depends(get_db), actor: WorkshopActor = Depends(stock_counter)):
    return articles.recount(db, actor, part_id)


# -------------------------
# Planning
# -------------------------

planning = APIRouter(route_class=WorkshopRoute, dependencies=[switches.needs("board")])


@planning.get("/board")
def get_board(db: Session = Depends(get_db), actor: WorkshopActor = Depends(viewer)):
    return board.board(db, actor)


# -------------------------
# Kits
# -------------------------

kit_routes = APIRouter(route_class=WorkshopRoute, dependencies=[switches.needs("kits")])


@kit_routes.get("/kits")
def get_kits(db: Session = Depends(get_db), actor: WorkshopActor = Depends(viewer)):
    return kits.listed(db, actor)


@kit_routes.post("/kits", status_code=CREATED)
def add_kit(data: schemas.Kit, db: Session = Depends(get_db), actor: WorkshopActor = Depends(parts_manager)):
    return kits.save(db, actor, data, None)


@kit_routes.post("/kits/{kit_id}/versions", status_code=CREATED)
def add_kit_version(kit_id: uuid.UUID, data: schemas.Kit, db: Session = Depends(get_db),
                    actor: WorkshopActor = Depends(parts_manager)):
    return kits.save(db, actor, data, kit_id)


@kit_routes.post("/kits/{kit_id}/status/{action}")
def set_kit_status(kit_id: uuid.UUID, action: Literal["approve", "retire"], db: Session = Depends(get_db),
                   actor: WorkshopActor = Depends(parts_manager)):
    return kits.set_status(db, actor, kit_id, "active" if action == "approve" else "retired")


@kit_routes.post("/kits/{kit_id}/plan", status_code=CREATED)
def plan_kit(kit_id: uuid.UUID, data: schemas.KitUse, db: Session = Depends(get_db), actor: WorkshopActor = Depends(job_editor)):
    return kits.plan(db, actor, kit_id, data)


@kit_routes.get("/machines/{machine_id}/kits")
def get_machine_kits(machine_id: uuid.UUID, db: Session = Depends(get_db), actor: WorkshopActor = Depends(viewer)):
    return kits.for_machine(db, actor, machine_id)


@kit_routes.get("/work-orders/{work_order_id}/kits")
def get_order_kits(work_order_id: uuid.UUID, db: Session = Depends(get_db), actor: WorkshopActor = Depends(viewer)):
    return kits.of_order(db, actor, work_order_id)


# -------------------------
# Quotes
# -------------------------

quoting = APIRouter(route_class=WorkshopRoute, dependencies=[switches.needs("quotes")])


@quoting.get("/work-orders/{work_order_id}/quotes")
def get_quotes(work_order_id: uuid.UUID, db: Session = Depends(get_db), actor: WorkshopActor = Depends(price_viewer)):
    return quotes.shown(db, actor, work_order_id)


@quoting.put("/work-orders/{work_order_id}/quotes")
def save_quote(work_order_id: uuid.UUID, data: schemas.Quote, db: Session = Depends(get_db),
               actor: WorkshopActor = Depends(invoicer)):
    return quotes.save(db, actor, work_order_id, data)


@quoting.post("/quotes/{quote_id}/send")
def send_quote(quote_id: uuid.UUID, db: Session = Depends(get_db), actor: WorkshopActor = Depends(invoicer)):
    return quotes.send(db, actor, quote_id)


@quoting.post("/quotes/{quote_id}/decision")
def decide_quote(quote_id: uuid.UUID, data: schemas.QuoteDecision, db: Session = Depends(get_db),
                 actor: WorkshopActor = Depends(invoicer)):
    return quotes.decide(db, actor, quote_id, data)


# -------------------------
# Unknown parts
# -------------------------

unknown = APIRouter(route_class=WorkshopRoute, dependencies=[switches.needs("identify")])


@unknown.get("/identifications")
def get_identifications(db: Session = Depends(get_db), actor: WorkshopActor = Depends(viewer)):
    return identify.listed(db, actor)


@unknown.post("/identifications", status_code=CREATED)
def add_identification(file: UploadFile = File(...), label_text: str | None = Form(default=None), measures: str | None = Form(default=None),
                       location_id: uuid.UUID | None = Form(default=None), db: Session = Depends(get_db),
                       actor: WorkshopActor = Depends(job_editor)):
    return identify.add(db, actor, file.file.read(part_images.MAX_UPLOAD_BYTES + 1), label_text, measures, location_id)


@unknown.get("/identifications/{identification_id}/image", response_class=FileResponse)
def get_identification_image(identification_id: uuid.UUID, db: Session = Depends(get_db), actor: WorkshopActor = Depends(viewer)):
    return FileResponse(identify.image(db, actor, identification_id), media_type=part_images.CONTENT_TYPE,
                        headers={"Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff"})


@unknown.get("/identifications/{identification_id}/matches")
def get_identification_matches(identification_id: uuid.UUID, db: Session = Depends(get_db),
                               actor: WorkshopActor = Depends(viewer)):
    return identify.matches(db, actor, identification_id)


@unknown.post("/identifications/{identification_id}/decision")
def decide_identification(identification_id: uuid.UUID, data: schemas.Identified, db: Session = Depends(get_db),
                          actor: WorkshopActor = Depends(parts_manager)):
    return identify.decide(db, actor, identification_id, data)


for each in (control, floor, machines, registry, planning, kit_routes, quoting, unknown):
    router.include_router(each)
