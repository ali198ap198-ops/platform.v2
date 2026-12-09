"""Any chat API that speaks OpenAI's /chat/completions (for example an
EU-hosted model). Chosen with AI_PROVIDER=openai."""

import httpx

from app.core.config import settings


class OpenAICompatibleClient:

    async def generate(
        self,
        prompt: str | None = None,
        system_prompt: str | None = None,
        history: list[dict[str, str]] | None = None,
    ) -> str:
        messages = []
        if system_prompt:
            messages.append({"role": "system", "content": system_prompt})
        if history:
            messages.extend(history)
        if prompt:
            messages.append({"role": "user", "content": prompt})

        headers = {}
        if settings.OPENAI_API_KEY:
            headers["Authorization"] = f"Bearer {settings.OPENAI_API_KEY}"

        async with httpx.AsyncClient(timeout=settings.AI_TIMEOUT_SECONDS) as client:
            response = await client.post(
                f"{settings.OPENAI_BASE_URL.rstrip('/')}/chat/completions",
                json={"model": settings.OPENAI_MODEL, "messages": messages, "stream": False},
                headers=headers,
            )
        response.raise_for_status()
        return response.json()["choices"][0]["message"]["content"]


openai_client = OpenAICompatibleClient()
