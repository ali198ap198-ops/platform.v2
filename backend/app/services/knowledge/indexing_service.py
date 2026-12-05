
import uuid

from sqlalchemy import delete
from sqlalchemy.orm import Session

from app.services.knowledge.models import KnowledgeChunkDB
from app.services.knowledge.chunking_service import chunking_service
from app.services.knowledge.embedding_service import embedding_service


class IndexingService:

    async def index_document(
        self,
        db: Session,
        document_id: uuid.UUID,
        tenant_id: uuid.UUID,
        text: str,
    ) -> int:

        chunks = chunking_service.split_text(text)

        if not chunks:
            return 0

        try:
            db.execute(
                delete(KnowledgeChunkDB).where(
                    KnowledgeChunkDB.document_id == document_id,
                    KnowledgeChunkDB.tenant_id == tenant_id,
                )
            )

            for index, chunk in enumerate(chunks):
                embedding = await embedding_service.create_embedding(chunk)

                db.add(
                    KnowledgeChunkDB(
                        document_id=document_id,
                        tenant_id=tenant_id,
                        chunk_index=index,
                        content=chunk,
                        embedding=embedding,
                    )
                )

            db.commit()
            return len(chunks)

        except Exception:
            db.rollback()
            raise


indexing_service = IndexingService()
