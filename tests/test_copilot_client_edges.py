"""The Copilot client's sign-in, model fallback and history trimming, offline."""

from __future__ import annotations

import asyncio
import subprocess
from typing import Any

import pytest
from core.agent_clients import copilot
from core.agent_clients.base import (
    AgentMessage,
    ContentBlock,
    ContentBlockType,
    MessageRole,
)
from core.agent_clients.copilot import CopilotAgentClient


def test_model_ids_are_spelled_the_way_copilot_takes_them():
    assert copilot._normalize_copilot_model_id("") == ""
    assert copilot._copilot_fallback_model("claude-sonnet-4-5-20250929") == (
        "claude-sonnet-4.5"
    )
    assert (
        copilot._copilot_fallback_model("gpt-4o")
        == copilot._COPILOT_DEFAULT_FALLBACK_MODEL
    )


# ---------------------------------------------------------------------------
# The GitHub token from the GitHub CLI
# ---------------------------------------------------------------------------


@pytest.fixture
def gh(monkeypatch: pytest.MonkeyPatch):
    import shutil

    answers: dict[str, Any] = {}

    def run(cmd, **_kwargs):
        answer = answers.get(cmd[2])
        if isinstance(answer, BaseException):
            raise answer
        code, out = answer or (1, "")
        return subprocess.CompletedProcess(cmd, code, stdout=out, stderr="")

    monkeypatch.delenv("GITHUB_CLI_PATH", raising=False)
    monkeypatch.setattr(shutil, "which", lambda _n: "/usr/bin/gh")
    monkeypatch.setattr(subprocess, "run", run)
    return answers


def test_no_gh_means_no_token(monkeypatch):
    import shutil

    monkeypatch.delenv("GITHUB_CLI_PATH", raising=False)
    monkeypatch.setattr(shutil, "which", lambda _n: None)
    assert CopilotAgentClient._get_github_token_from_cli() == ""


def test_a_token_whose_scope_check_fails_is_still_used(gh):
    gh["token"] = (0, "gho_token\n")
    gh["status"] = OSError("gh crashed")
    assert CopilotAgentClient._get_github_token_from_cli() == "gho_token"


def test_a_token_without_the_copilot_scope_is_used_with_a_warning(gh, capsys):
    gh["token"] = (0, "gho_token\n")
    gh["status"] = (0, "Token scopes: 'gist', 'repo'\n")
    assert CopilotAgentClient._get_github_token_from_cli() == "gho_token"
    assert "missing 'copilot' scope" in capsys.readouterr().out


def test_gh_that_cannot_run(gh):
    gh["token"] = subprocess.TimeoutExpired("gh", 10)
    assert CopilotAgentClient._get_github_token_from_cli() == ""


# ---------------------------------------------------------------------------
# The session token
# ---------------------------------------------------------------------------


def _client(**kwargs: Any) -> CopilotAgentClient:
    return CopilotAgentClient(
        github_token=kwargs.pop("github_token", "gho_x"), **kwargs
    )


def test_no_github_token_is_a_sign_in_error(monkeypatch):
    client = _client()
    client.github_token = ""
    with pytest.raises(ValueError, match="No GitHub token"):
        asyncio.run(client._get_copilot_token())


def test_the_http_session_is_made_once():
    client = _client()

    async def run():
        first = client._get_http_client()
        same = client._get_http_client() is first
        await first.close()
        return same

    assert asyncio.run(run())


# ---------------------------------------------------------------------------
# The model to retry with
# ---------------------------------------------------------------------------


class _Resp:
    def __init__(self, status: int, data: Any = None) -> None:
        self.status, self._data = status, data

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_exc):
        return False

    async def text(self) -> str:
        return "refused"

    async def json(self) -> Any:
        return self._data


class _Session:
    def __init__(self, answer: Any) -> None:
        self.answer = answer

    def get(self, _url, **_kwargs):
        if isinstance(self.answer, BaseException):
            raise self.answer
        return self.answer


def _fallback(model: str, answer: Any) -> str:
    client = _client()
    client.model = model

    async def token():
        return "session"

    client._get_copilot_token = token  # type: ignore[method-assign]
    return asyncio.run(client._served_fallback(_Session(answer), {}))


def test_the_normalised_spelling_is_tried_first():
    assert _fallback("claude-opus-4-1-20250805", None) == "claude-opus-4.1"


@pytest.mark.parametrize("answer", [OSError("offline"), _Resp(500)])
def test_without_models_the_default_fallback(answer):
    assert _fallback("gpt-x", answer) == copilot._COPILOT_DEFAULT_FALLBACK_MODEL


def test_the_default_fallback_when_the_account_serves_it(monkeypatch):
    import copilot_models

    monkeypatch.setattr(copilot_models, "is_served", lambda _m, _e: True)
    assert _fallback("gpt-x", _Resp(200, {"data": []})) == (
        copilot._COPILOT_DEFAULT_FALLBACK_MODEL
    )


# ---------------------------------------------------------------------------
# History carried over from another provider
# ---------------------------------------------------------------------------


def _message(text: str) -> AgentMessage:
    return AgentMessage(
        role=MessageRole.USER,
        content=[ContentBlock(type=ContentBlockType.TEXT, text=text)],
    )


def test_an_empty_history_is_resumed_as_is():
    client = _client()
    asyncio.run(client.resume([]))
    assert client._resumed_history in ([], None)


def test_a_long_history_loses_its_oldest_messages(monkeypatch, capsys):
    client = _client(model="gpt-4o")
    monkeypatch.setattr(copilot, "_COPILOT_HISTORY_CHAR_LIMIT", {})
    monkeypatch.setattr(copilot, "_COPILOT_HISTORY_CHAR_LIMIT_DEFAULT", 600)
    history = [_message(f"message {n} " + "x" * 200) for n in range(5)]

    asyncio.run(client.resume(history))

    kept = client._resumed_history
    assert 1 <= len(kept) < len(history)
    assert kept[-1] is history[-1]
    assert "History truncated" in capsys.readouterr().out


def test_a_short_history_is_kept_whole(capsys):
    client = _client(model="gpt-4o")
    history = [_message("hello"), _message("again")]
    asyncio.run(client.resume(history))
    assert client._resumed_history == history
    assert "History truncated" not in capsys.readouterr().out
