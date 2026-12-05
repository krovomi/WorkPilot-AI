"""The key check of the Bearer providers and of the gateways' account endpoints."""

from __future__ import annotations

import httpx
import pytest

from apps.backend import provider_api

check_key = provider_api.test_provider_api_key.__wrapped__  # past the rate limiter


@pytest.fixture
def sent(monkeypatch: pytest.MonkeyPatch) -> list[httpx.Request]:
    requests: list[httpx.Request] = []
    real_client = httpx.AsyncClient

    def answer(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, json={"data": []})

    def client(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(answer)
        return real_client(*args, **kwargs)

    monkeypatch.setattr(provider_api.httpx, "AsyncClient", client)
    monkeypatch.setattr(provider_api, "set_validated", lambda *a, **k: None)
    return requests


@pytest.mark.parametrize(
    ("provider", "url"),
    [
        ("mistral", "https://api.mistral.ai/v1/models"),
        ("openrouter", "https://openrouter.ai/api/v1/key"),
        ("huggingface", "https://huggingface.co/api/whoami-v2"),
    ],
)
async def test_the_key_is_asked_where_the_provider_answers_for_it(
    sent: list[httpx.Request], provider: str, url: str
) -> None:
    result = await check_key(None, provider, {"api_key": "sk-test-0000"})

    assert result == {"success": True}
    [request] = sent
    assert str(request.url) == url
    assert request.headers["authorization"] == "Bearer sk-test-0000"


async def test_a_base_url_off_the_providers_host_is_refused(
    sent: list[httpx.Request],
) -> None:
    result = await check_key(
        None, "deepseek", {"api_key": "sk-test-0000", "base_url": "https://evil.test"}
    )

    assert result["success"] is False
    assert sent == []
