from app.services.ollama.client import ollama_client


class AIRouter:

    async def generate(
            self,
            prompt: str,
            system_prompt: str | None = None,
            history: list[dict[str, str]] | None = None,
    ) -> str:
        return await ollama_client.generate(
            prompt=prompt,
            system_prompt=system_prompt,
            history=history,
        )


ai_router = AIRouter()