"""One-shot completions: the model a task already uses, the client per provider,
and callers whose callbacks fail."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pytest
from core import oneshot
from core.agent_clients.base import (
    AgentMessage,
    ContentBlock,
    ContentBlockType,
    MessageRole,
)


def _spec(tmp_path: Path, metadata: object) -> Path:
    spec = tmp_path / "spec"
    spec.mkdir()
    (spec / "task_metadata.json").write_text(json.dumps(metadata), encoding="utf-8")
    return spec


@pytest.mark.parametrize(
    ("metadata", "model"),
    [
        ({"phaseModels": {"coding": "m-code", "qa_review": " m-qa "}}, "m-qa"),
        ({"phaseModels": {"custom": "m-other"}}, "m-other"),
        ({"phaseModels": {"coding": "  "}}, None),
        ({"phaseModels": ["not", "a", "dict"]}, None),
        ([1, 2], None),
    ],
)
def test_the_model_a_task_already_uses(tmp_path, metadata, model):
    assert oneshot._model_from_task(_spec(tmp_path, metadata)) == model


def test_an_exotic_provider_borrows_the_task_model(tmp_path):
    spec = _spec(tmp_path, {"phaseModels": {"coding": "exotic-model"}})
    assert oneshot._resolve_model("someprovider", None, spec) == "exotic-model"
    assert oneshot._resolve_model("someprovider", None, None) == oneshot._FALLBACK_MODEL


# ---------------------------------------------------------------------------
# The client for each provider
# ---------------------------------------------------------------------------


@pytest.fixture
def online(monkeypatch):
    import offline_policy

    monkeypatch.setattr(
        offline_policy,
        "resolve_offline_route",
        lambda _p, _s, _t, provider, model, chosen=False: (provider, model, None),
    )


def _build(provider: str, **kwargs):
    return oneshot._build_client(
        provider,
        kwargs.pop("model", "m"),
        "be brief",
        kwargs.pop("project_dir", None),
        kwargs.pop("spec_dir", None),
        1,
        **kwargs,
    )


def test_windsurf_and_google_get_their_own_clients(online):
    from core.agent_client import GoogleAgentClient, WindsurfAgentClient

    assert isinstance(_build("windsurf"), WindsurfAgentClient)
    assert isinstance(_build("gemini"), GoogleAgentClient)


def test_a_compatible_provider_without_a_key(online, monkeypatch):
    import provider_models_catalog

    monkeypatch.setattr(provider_models_catalog, "_api_key_for", lambda _p: "")
    provider = sorted(oneshot._COMPATIBLE)[0]
    with pytest.raises(ValueError, match="No API key"):
        _build(provider)


def test_an_exotic_provider_uses_the_full_factory_with_a_task(
    online, monkeypatch, tmp_path
):
    from core import client as client_mod

    seen = {}

    def factory(**kwargs):
        seen.update(kwargs)
        return "full client"

    monkeypatch.setattr(client_mod, "create_agent_client", factory)
    built = _build("exotic", project_dir=str(tmp_path), spec_dir=str(tmp_path / "s"))
    assert built == "full client"
    assert seen["provider"] == "exotic"


def test_an_exotic_provider_without_a_task_falls_back_to_claude(online, monkeypatch):
    monkeypatch.setattr(
        oneshot, "_claude_client", lambda model, *_a, **_k: f"claude:{model}"
    )
    assert _build("exotic") == f"claude:{oneshot._DEFAULT_MODELS['claude']}"


# ---------------------------------------------------------------------------
# Callbacks that fail
# ---------------------------------------------------------------------------


class _Client:
    def __init__(self, *texts: str, error: Exception | None = None) -> None:
        self.texts, self.error, self.last_usage = texts, error, None

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_exc):
        return False

    async def query(self, _prompt):
        return None

    async def receive_response(self):
        for text in self.texts:
            yield AgentMessage(
                role=MessageRole.ASSISTANT,
                content=[ContentBlock(type=ContentBlockType.TEXT, text=text)],
            )
        if self.error is not None:
            raise self.error


def _run(monkeypatch, client, **kwargs):
    monkeypatch.setattr(oneshot, "_build_client", lambda *a, **k: client)
    return asyncio.run(
        oneshot.oneshot_completion("hi", provider="claude", model="m", **kwargs)
    )


def _boom(*_args):
    raise RuntimeError("consumer bug")


def test_a_failing_delta_consumer_does_not_stop_the_answer(monkeypatch):
    assert (
        _run(monkeypatch, _Client("", "Hello", " world"), on_delta=_boom)
        == "Hello world"
    )


def test_a_failing_error_consumer_does_not_mask_the_failure(monkeypatch):
    client = _Client(error=RuntimeError("provider down"))
    assert _run(monkeypatch, client, on_error=_boom) == ""


def test_a_failing_error_consumer_on_a_refused_provider(monkeypatch):
    monkeypatch.setattr(oneshot, "drives_itself", lambda _p: False)
    monkeypatch.setattr(oneshot, "runs_own_agent", lambda *_a: False)
    result = asyncio.run(
        oneshot.oneshot_completion(
            "hi", provider="exotic", model="m", require_provider=True, on_error=_boom
        )
    )
    assert result == ""
