import pytest

from app.services.ai_router.router import ai_router


@pytest.mark.ollama
@pytest.mark.asyncio
async def test_ai_router_can_generate_response():
    response = await ai_router.generate(
        prompt="Svara endast: AI Router fungerar."
    )

    assert isinstance(response, str)
    assert len(response.strip()) > 0

    print("AI Router response:", response)