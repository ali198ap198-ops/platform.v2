"""The business assistant: Dagens läge, questions on live data, and
action proposals the user approves.

Every endpoint takes the tenant and role from the signed-in user
(require_workshop_permission), so a tool can never read another tenant's
data, and each tool checks the role before it reads.
"""

import uuid

from typing import Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.database import get_db
from app.security.permissions import Permission
from app.services.ai_router.router import ai_router
from app.services.assistant import answer as answer_service
from app.services.assistant import briefing as briefing_service
from app.services.assistant import proposals
from app.services import assistant_ops
from app.workshop.dependencies import WorkshopActor, require_workshop_permission


router = APIRouter(prefix="/assistant", tags=["Assistant"])

assistant_user = require_workshop_permission(Permission.USE_AI)


class HistoryMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(max_length=10_000)


class Question(BaseModel):
    question: str = Field(min_length=1, max_length=2_000)
    # The conversation so far, kept by the app; only the model reads it.
    history: list[HistoryMessage] = Field(default_factory=list, max_length=20)


@router.get("/status")
def status(actor: WorkshopActor = Depends(assistant_user)):
    """Which model answers, or "none" in rule-based mode."""
    return {"provider": ai_router.provider, "model": ai_router.model}


@router.get("/briefing")
def get_briefing(db: Session = Depends(get_db), actor: WorkshopActor = Depends(assistant_user)):
    """Dagens läge: deterministic, no model needed. "live" is the real-time
    state from assistant_ops: today's points, stock deviations and the
    machines that should be replaced."""
    result = briefing_service.briefing(db, actor)
    result["live"] = assistant_ops.snapshot(db, actor)
    return result


@router.get("/briefing/summary")
async def get_briefing_summary(db: Session = Depends(get_db), actor: WorkshopActor = Depends(assistant_user)):
    """An optional recommendation for the day by the model; summary is
    null when no model answers."""
    return await answer_service.briefing_summary(db, actor)


@router.post("/ask")
async def ask(data: Question, db: Session = Depends(get_db), actor: WorkshopActor = Depends(assistant_user)):
    """An answer from live data, its sources, and proposals (saved as
    pending). Workshop data is only read."""
    history = [message.model_dump() for message in data.history]
    return await answer_service.answer(db, actor, data.question.strip(), history=history)


@router.post("/proposals/{proposal_id}/execute")
def execute_proposal(proposal_id: uuid.UUID, db: Session = Depends(get_db),
                     actor: WorkshopActor = Depends(assistant_user)):
    """"Godkänn och utför": runs the proposal once, for the user it was made
    for, if their role still allows it; audited."""
    return proposals.execute(db, actor, proposal_id)


@router.post("/proposals/{proposal_id}/cancel")
def cancel_proposal(proposal_id: uuid.UUID, db: Session = Depends(get_db),
                    actor: WorkshopActor = Depends(assistant_user)):
    """"Avbryt": the proposal can no longer be executed."""
    return proposals.cancel(db, actor, proposal_id)
