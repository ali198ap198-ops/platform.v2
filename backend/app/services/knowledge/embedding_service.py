import httpx

from app.core.config import settings


class EmbeddingService:

    def __init__(self):
        self.base_url = settings.OLLAMA_BASE_URL.rstrip("/")
        self.model = "nomic-embed-text"

    async def create_embedding(self, text: str) -> list[float]:
        async with httpx.AsyncClient(timeout=120.0) as client:
            response = await client.post(
                f"{self.base_url}/api/embed",
                json={
                    "model": self.model,
                    "input": text,
                },
            )

        response.raise_for_status()

        data = response.json()

        return data["embeddings"][0]


embedding_service = EmbeddingService()