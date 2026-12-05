
import uuid

from sqlalchemy.orm import Session

from app.services.knowledge.search_service import knowledge_search_service
from app.services.ai_router.router import ai_router


class RAGService:

    async def generate_answer(
        self,
        db: Session,
        tenant_id: uuid.UUID,
        question: str,
        history: list[dict[str, str]] | None = None,
    ) -> dict:

        results = await knowledge_search_service.search(
            db=db,
            tenant_id=tenant_id,
            query=question,
            limit=5,
        )

        context = "\n\n".join(
            result["content"]
            for result in results
        )

        if context:
            system_prompt = (
                "Du är en teknisk AI-assistent. "
                "Besvara frågor med hjälp av dokumentationen nedan. "
                "Hitta inte på tekniska fakta. "
                "Om dokumentationen inte innehåller svaret, "
                "säg tydligt att informationen saknas.\n\n"
                "DOKUMENTATION:\n"
                f"{context}"
            )
        else:
            system_prompt = (
                "Du är en teknisk AI-assistent. "
                "Ingen relevant kunddokumentation hittades. "
                "Var tydlig med detta och hitta inte på fakta."
            )

        answer = await ai_router.generate(
            prompt=question,
            system_prompt=system_prompt,
            history=history,
        )

        return {
            "answer": answer,
            "sources": [
                {
                    "document_id": result["document_id"],
                    "score": round(result["score"], 4),
                }
                for result in results
            ],
        }


rag_service = RAGService()
