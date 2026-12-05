"""Codex CLI routing and process handling on their edges, offline."""

from __future__ import annotations

import asyncio

import pytest
from core import codex_cli_client as codex
from core.codex_cli_client import CodexCliAgentClient, CodexCliError


@pytest.fixture
def codex_auth(monkeypatch):
    monkeypatch.setenv("OPENAI_AUTH_MODE", "codex-cli")


@pytest.fixture
def catalog(monkeypatch):
    import provider_models_catalog

    state = {
        "key": "not-a-real-key",
        "codex": [],
        "api": {"source": "live", "models": []},
    }

    def list_models(provider):
        if provider == "openai-codex":
            if isinstance(state["codex"], BaseException):
                raise state["codex"]
            return {"models": [{"value": v} for v in state["codex"]]}
        return state["api"]

    monkeypatch.setattr(
        provider_models_catalog, "_api_key_for", lambda _p: state["key"]
    )
    monkeypatch.setattr(provider_models_catalog, "list_models", list_models)
    return state


def test_without_codex_auth_no_model_goes_to_the_api(monkeypatch):
    monkeypatch.delenv("OPENAI_AUTH_MODE", raising=False)
    assert codex.openai_model_uses_api_key("gpt-x") is False


def test_a_model_codex_serves_stays_on_codex(codex_auth, catalog):
    catalog["codex"] = ["gpt-x"]
    assert codex.openai_model_uses_api_key("gpt-x") is False


def test_an_api_only_model_goes_to_the_api(codex_auth, catalog):
    catalog["api"] = {"source": "cache", "models": [{"value": "gpt-api"}]}
    assert codex.openai_model_uses_api_key("gpt-api") is True


def test_a_catalog_that_fails_keeps_codex(codex_auth, catalog):
    catalog["codex"] = RuntimeError("catalog offline")
    assert codex.openai_model_uses_api_key("gpt-x") is False


def test_an_option_value_with_shell_characters_is_refused():
    with pytest.raises(ValueError, match="Invalid Codex model"):
        codex._validated_option("gpt & calc", "model")


def test_an_error_object_is_read_for_its_message():
    assert "boom" in codex._safe_error_text({"error": "boom"})


def _client(tmp_path, factory=None, **kwargs) -> CodexCliAgentClient:
    async def no_process(*_a, **_k):
        raise OSError("not started in this test")

    return CodexCliAgentClient(
        project_dir=str(tmp_path),
        executable=kwargs.pop("executable", "codex"),
        process_factory=factory or no_process,
        **kwargs,
    )


async def test_entering_and_leaving_without_a_process(tmp_path):
    async with _client(tmp_path) as client:
        assert client is not None


async def test_an_empty_query_runs_nothing(tmp_path):
    client = _client(tmp_path)
    await client.query("")
    assert [m async for m in client.receive_response()] == []


async def test_a_codex_that_cannot_start(tmp_path):
    client = _client(tmp_path, system_prompt="be careful")
    await client.query("hello")
    with pytest.raises(CodexCliError):
        [m async for m in client.receive_response()]


async def test_no_codex_installed(tmp_path, monkeypatch):
    client = _client(tmp_path, executable=None)
    monkeypatch.setattr(client, "_resolve_executable", lambda: None)
    await client.query("hello")
    with pytest.raises(CodexCliError, match="not installed"):
        [m async for m in client.receive_response()]


async def test_a_process_without_stdin(tmp_path):
    class NoStdin:
        stdin = None
        stdout = stderr = None
        returncode = None

    async def factory(*_a, **_k):
        return NoStdin()

    client = _client(tmp_path, factory)
    with pytest.raises(RuntimeError, match="stdin pipe is unavailable"):
        await client._start_process("hello")
    client._process = None


async def test_a_process_that_ignores_terminate_is_killed(tmp_path, monkeypatch):
    killed = []

    class Stubborn:
        returncode = None

        def terminate(self):
            pass

        def kill(self):
            killed.append(True)
            self.returncode = -9

        async def wait(self):
            return self.returncode

    async def timeout(_awaitable, timeout):
        _awaitable.close()
        raise TimeoutError

    client = _client(tmp_path)
    client._process = Stubborn()
    monkeypatch.setattr(codex.asyncio, "wait_for", timeout)
    await client._stop_process()
    assert killed == [True]


def test_history_is_replayed_once(tmp_path):
    from core.agent_clients.base import (
        AgentMessage,
        ContentBlock,
        ContentBlockType,
        MessageRole,
    )

    client = _client(tmp_path, system_prompt="rules")
    asyncio.run(
        client.resume(
            [
                AgentMessage(
                    role=MessageRole.USER,
                    content=[ContentBlock(type=ContentBlockType.TEXT, text="before")],
                )
            ]
        )
    )
    first = client._compose_prompt("now")
    assert "rules" in first and "before" in first and first.endswith("now")
    assert "before" not in client._compose_prompt("again")
