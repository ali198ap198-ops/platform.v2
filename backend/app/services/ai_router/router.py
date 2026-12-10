"""The one way to ask a language model. AI_PROVIDER picks it: local Ollama,
an OpenAI-compatible API, or none (rule-based mode, no model)."""

import asyncio
import logging

from app.core.config import settings
from app.services.ai_router.openai_client import openai_client
from app.services.ollama.client import ollama_client


class AIUnavailable(Exception):
    """No model is configured (AI_PROVIDER=none)."""


class AIRouter:

    @property
    def provider(self) -> str:
        return settings.AI_PROVIDER

    @property
    def model(self) -> str | None:
        if self.provider == "ollama":
            return settings.OLLAMA_MODEL
        if self.provider == "openai":
            return settings.OPENAI_MODEL or None
        return None

    async def generate(
            self,
            prompt: str,
            system_prompt: str | None = None,
            history: list[dict[str, str]] | None = None,
    ) -> str:
        if self.provider == "openai":
            client = openai_client
        elif self.provider == "ollama":
            client = ollama_client
        else:
            raise AIUnavailable("AI_PROVIDER=none")
        return await client.generate(prompt=prompt, system_prompt=system_prompt, history=history)

    async def try_generate(
            self,
            prompt: str,
            system_prompt: str | None = None,
            history: list[dict[str, str]] | None = None,
    ) -> str | None:
        """The model's answer, or None when no model is configured or it
        does not answer (e.g. Ollama is down): the caller then answers
        without it."""
        try:
            answer = await self.generate(prompt=prompt, system_prompt=system_prompt, history=history)
        except AIUnavailable:
            return None
        except (Exception, asyncio.CancelledError) as error:  # noqa: BLE001 - any failure means "no answer"
            logging.getLogger("faltkoll.ai").warning("Language model did not answer: %s", type(error).__name__)
            return None
        return answer if answer and answer.strip() else None


ai_router = AIRouter()
