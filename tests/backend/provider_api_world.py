"""A local provider API in a test: its app, a fake network and a fake key store.

`provider_api` talks to the providers with ``httpx.AsyncClient``; ``net`` hands
every client it builds a transport that answers from a table instead of the
network, and records what was asked. The validated-keys store (a SQLite file
in the working directory) and the provider config file (in the home
directory) are replaced by an in-memory record and a file under ``tmp_path``.
"""

from __future__ import annotations

import importlib
from collections.abc import Callable
from dataclasses import dataclass, field

import httpx
import pytest
from fastapi.testclient import TestClient

Answer = httpx.Response | Callable[[httpx.Request], httpx.Response] | Exception


@dataclass
class FakeNet:
    """Answers ``METHOD url`` from a table; an unknown request is a 599."""

    answers: dict[str, list[Answer]] = field(default_factory=dict)
    asked: list[httpx.Request] = field(default_factory=list)

    def on(self, method: str, url: str, *answers: Answer) -> None:
        """Queue answers for a request; the last one repeats."""
        self.answers[f"{method} {url}"] = list(answers)

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.asked.append(request)
        key = f"{request.method} {request.url.copy_with(query=None)}"
        queue = self.answers.get(key)
        if not queue:
            return httpx.Response(599, text=f"unexpected {key}")
        answer = queue.pop(0) if len(queue) > 1 else queue[0]
        if isinstance(answer, Exception):
            raise answer
        if callable(answer):
            return answer(request)
        return answer


@dataclass
class World:
    module: object
    net: FakeNet
    validated: dict[tuple[str, str], bool]

    def client(self) -> TestClient:
        return TestClient(self.module.app, base_url="http://127.0.0.1")


@pytest.fixture
def world(monkeypatch: pytest.MonkeyPatch, tmp_path) -> World:
    import provider_api

    net = FakeNet()
    real_client = httpx.AsyncClient

    def client(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(net)
        return real_client(*args, **kwargs)

    monkeypatch.setattr(provider_api.httpx, "AsyncClient", client)

    validated: dict[tuple[str, str], bool] = {}
    monkeypatch.setattr(
        provider_api,
        "set_validated",
        lambda provider, key, ok: validated.__setitem__((provider, key), ok),
    )
    monkeypatch.setattr(
        provider_api,
        "is_validated",
        lambda provider, key: validated.get((provider, key), False),
    )

    llm_config = importlib.import_module("src.connectors.llm_config")
    monkeypatch.setattr(llm_config, "CONFIG_FILE", tmp_path / "providers.json")
    monkeypatch.setattr(llm_config, "get_claude_token_from_system", lambda: None)

    from server.ratelimit import limiter

    monkeypatch.setattr(limiter, "enabled", False)
    return World(module=provider_api, net=net, validated=validated)
