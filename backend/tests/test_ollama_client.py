import pytest

from app.services.ollama.client import ollama_client


@pytest.mark.ollama
@pytest.mark.asyncio
async def test_ollama_can_generate_response():
    response = await ollama_client.generate(
        prompt="Svara endast: AI fungerar."
    )

    assert isinstance(response, str)
    assert len(response.strip()) > 0

    print("Ollama response:", response)