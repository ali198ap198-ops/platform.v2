from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.conversations.models import ConversationDB, MessageDB


class ConversationService:

    def create_conversation(
        self,
        db: Session,
        tenant_id: UUID,
        user_id: UUID,
        title: str,
    ) -> ConversationDB:

        conversation = ConversationDB(
            tenant_id=tenant_id,
            user_id=user_id,
            title=title,
        )

        db.add(conversation)
        db.commit()
        db.refresh(conversation)

        return conversation

    def get_conversations(
        self,
        db: Session,
        tenant_id: UUID,
        user_id: UUID,
    ) -> list[ConversationDB]:

        query = (
            select(ConversationDB)
            .where(
                ConversationDB.tenant_id == tenant_id,
                ConversationDB.user_id == user_id,
            )
            .options(selectinload(ConversationDB.messages))
            .order_by(ConversationDB.created_at.desc())
        )

        return list(db.scalars(query).all())

    def get_conversation(
        self,
        db: Session,
        conversation_id: UUID,
        tenant_id: UUID,
        user_id: UUID,
    ) -> ConversationDB | None:

        query = (
            select(ConversationDB)
            .where(
                ConversationDB.id == conversation_id,
                ConversationDB.tenant_id == tenant_id,
                ConversationDB.user_id == user_id,
            )
            .options(selectinload(ConversationDB.messages))
        )

        return db.scalar(query)

    def add_message(
        self,
        db: Session,
        conversation_id: UUID,
        role: str,
        content: str,
    ) -> MessageDB:

        message = MessageDB(
            conversation_id=conversation_id,
            role=role,
            content=content,
        )

        db.add(message)
        db.commit()
        db.refresh(message)

        return message


conversation_service = ConversationService()