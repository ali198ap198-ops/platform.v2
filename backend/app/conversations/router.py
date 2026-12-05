"""The AI assistant: one-off questions and saved conversations.

Answers come from the tenant's own documents (RAG). Every query is scoped
to the caller's tenant, and conversations to the caller.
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
from app.security.permissions import Permission
from app.services.knowledge.rag_service import rag_service


router = APIRouter(tags=["AI"])

ai_user = require_permission(Permission.USE_AI)

AI_UNAVAILABLE = "AI-tjänsten är för tillfället inte tillgänglig."


async def _answer(
    db: Session,
    tenant_id: UUID,
    question: str,
    history: list[dict[str, str]] | None,
) -> str:
    try:
        result = await rag_service.generate_answer(
            db=db,
            tenant_id=tenant_id,
            question=question,
            history=history,
        )
    except Exception as error:
        raise HTTPException(status_code=503, detail=AI_UNAVAILABLE) from error

    return result["answer"]


@router.post("/ai/chat", response_model=AIChatResponse)
async def ai_chat(
    data: AIChatRequest,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(ai_user),
):
    tenant_id = tenant_id_of(user)

    if not data.prompt.strip():
        raise HTTPException(status_code=400, detail="En fråga måste anges.")

    answer = await _answer(db, tenant_id, data.prompt, history=None)

    return AIChatResponse(answer=answer, model=settings.OLLAMA_MODEL)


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

    answer = await _answer(db, tenant_id, data.content, history)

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
