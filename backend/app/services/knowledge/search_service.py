
import uuid

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.services.knowledge.models import KnowledgeChunkDB
from app.services.knowledge.embedding_service import embedding_service


class KnowledgeSearchService:

    async def search(
        self,
        db: Session,
        tenant_id: uuid.UUID,
        query: str,
        limit: int = 5,
    ) -> list[dict]:

        query_embedding = await embedding_service.create_embedding(query)

        statement = select(KnowledgeChunkDB).where(
            KnowledgeChunkDB.tenant_id == tenant_id,
            KnowledgeChunkDB.embedding.is_not(None),
        )

        chunks = list(db.scalars(statement).all())

        def cosine_similarity(a: list[float], b: list[float]) -> float:
            # A chunk embedded by another model cannot be compared.
            if len(a) != len(b):
                return 0.0

            dot_product = sum(x * y for x, y in zip(a, b, strict=True))
            norm_a = sum(x * x for x in a) ** 0.5
            norm_b = sum(y * y for y in b) ** 0.5

            if not norm_a or not norm_b:
                return 0.0

            return dot_product / (norm_a * norm_b)

        results = []

        for chunk in chunks:
            score = cosine_similarity(query_embedding, chunk.embedding)

            results.append({
                "content": chunk.content,
                "document_id": str(chunk.document_id),
                "score": score,
            })

        results.sort(
            key=lambda item: item["score"],
            reverse=True,
        )

        return results[:limit]


knowledge_search_service = KnowledgeSearchService()
