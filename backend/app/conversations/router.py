"""The AI assistant: one-off questions and saved conversations.

Before answering, the chat reads the live state (app/services/assistant_ops:
stock deviations, machines to replace, today's points) and the tenant's own
documents (knowledge base). The model only words those facts; when it does
not answer (e.g. Ollama is down), the answer is the facts themselves. Every
query is scoped to the caller's tenant and role, and conversations to the
caller.
"""

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.conversations.schemas import (
    AIChatRequest,
    AIChatResponse,
    ConversationCreate,
    ConversationResponse,
    MessageCreate,
)
from app.conversations.service import conversation_service
from app.core.config import settings
from app.database import get_db
from app.security.dependencies import CurrentUser, require_permission, tenant_id_of
from app.security.permissions import Permission, UserRole
from app.services import assistant_ops
from app.services.ai_router.router import ai_router
from app.services.assistant import tools
from app.services.assistant.facts import ToolResult
from app.workshop.dependencies import WorkshopActor


router = APIRouter(tags=["AI"])

ai_user = require_permission(Permission.USE_AI)

SYSTEM_PROMPT = (
    "Du är verksamhetsassistent i Fältkoll. Svara kort och konkret på svenska. Använd ENDAST "
    "fakta och dokumentation nedan, som systemet har hämtat och räknat fram. Räkna aldrig om, "
    "hitta aldrig på siffror, ordernummer, artiklar eller tekniska uppgifter. Citera siffror "
    "exakt. Om svaret saknas, säg det. Prioritera och föreslå nästa steg."
)


def _actor(user: CurrentUser, tenant_id: UUID) -> WorkshopActor:
    return WorkshopActor(tenant_id=tenant_id, user_id=UUID(user.user_id), role=UserRole(user.role).value)


async def _answer(
    db: Session,
    actor: WorkshopActor,
    question: str,
    history: list[dict[str, str]] | None,
) -> str:
    """Live state + knowledge base hits, worded by the model if it answers;
    otherwise a deterministic answer from the same facts."""
    results: list[ToolResult] = assistant_ops.live_results(db, actor, question)
    manuals = await tools.manuals(db, actor, question)
    if manuals.sources:
        results.append(manuals)
    facts = "\n\n".join(result.as_text() for result in results)
    answer = await ai_router.try_generate(
        prompt=f"Fråga: {question}\n\nFAKTA FRÅN SYSTEMET:\n{facts}",
        system_prompt=SYSTEM_PROMPT,
        history=history,
    )
    return answer or assistant_ops.fallback_answer(question, results)


@router.post("/ai/chat", response_model=AIChatResponse)
async def ai_chat(
    data: AIChatRequest,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(ai_user),
):
    tenant_id = tenant_id_of(user)

    if not data.prompt.strip():
        raise HTTPException(status_code=400, detail="En fråga måste anges.")

    answer = await _answer(db, _actor(user, tenant_id), data.prompt.strip(), history=None)

    return AIChatResponse(answer=answer, model=ai_router.model or settings.OLLAMA_MODEL)


@router.post("/conversations", response_model=ConversationResponse)
def create_conversation(
    data: ConversationCreate,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(ai_user),
):
    return conversation_service.create_conversation(
        db=db,
        tenant_id=tenant_id_of(user),
        user_id=UUID(user.user_id),
        title=data.title,
    )


@router.get("/conversations", response_model=list[ConversationResponse])
def list_conversations(
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(ai_user),
):
    return conversation_service.get_conversations(
        db=db,
        tenant_id=tenant_id_of(user),
        user_id=UUID(user.user_id),
    )


@router.post(
    "/conversations/{conversation_id}/messages",
    response_model=ConversationResponse,
)
async def send_conversation_message(
    conversation_id: UUID,
    data: MessageCreate,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(ai_user),
):
    tenant_id = tenant_id_of(user)
    user_id = UUID(user.user_id)

    conversation = conversation_service.get_conversation(
        db=db,
        conversation_id=conversation_id,
        tenant_id=tenant_id,
        user_id=user_id,
    )

    if conversation is None:
        raise HTTPException(status_code=404, detail="Konversationen hittades inte.")

    # Earlier messages, read before the new one is saved.
    history = [
        {"role": message.role, "content": message.content}
        for message in conversation.messages
    ]

    answer = await _answer(db, _actor(user, tenant_id), data.content, history)

    conversation_service.add_message(
        db=db, conversation_id=conversation.id, role="user", content=data.content,
    )
    conversation_service.add_message(
        db=db, conversation_id=conversation.id, role="assistant", content=answer,
    )

    return conversation_service.get_conversation(
        db=db,
        conversation_id=conversation.id,
        tenant_id=tenant_id,
        user_id=user_id,
    )
