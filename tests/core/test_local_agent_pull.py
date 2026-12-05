"""The local (Ollama) client: finding its server, pulling a model, trimming history.

The local server is a fake HTTP session: no Ollama, no network.
"""

from __future__ import annotations

import asyncio
import json
from typing import Any

import pytest
from core.agent_clients import local
from core.agent_clients.base import (
    AgentMessage,
    ContentBlock,
    ContentBlockType,
    MessageRole,
)
from core.agent_clients.local import LocalAgentClient


@pytest.fixture(autouse=True)
def _no_local_env(monkeypatch):
    for name in ("OLLAMA_BASE_URL", "LOCAL_LLM_BASE_URL", "LMSTUDIO_BASE_URL"):
        monkeypatch.delenv(name, raising=False)


def test_an_unreadable_saved_config_falls_back_to_the_default(monkeypatch):
    from src.connectors import llm_config

    def broken(_name):
        raise OSError("unreadable")

    monkeypatch.setattr(llm_config, "load_provider_config", broken)
    assert local._resolve_local_base_url(None) == local._normalize_local_base_url(None)


@pytest.mark.parametrize(
    ("obj", "expected"),
    [
        ("not a dict", None),
        ({"name": "unknown_tool"}, None),
        ({"name": "read_file", "arguments": "{bad json"}, {}),
        ({"function": {"name": "read_file", "parameters": ["x"]}}, {}),
        ({"tool": "read_file", "args": {"path": "a"}}, {"path": "a"}),
    ],
)
def test_a_json_object_becomes_a_tool_call_only_when_it_names_a_tool(obj, expected):
    call = local._normalize_text_tool_call(obj, {"read_file"})
    assert (call["function"]["arguments"] if call else None) == expected


@pytest.mark.parametrize(
    ("raw", "says"),
    [
        ("pull model manifest: file does not exist", "introuvable"),
        ("repo has no gguf files", "GGUF"),
        ("write: no space left on device", "Espace disque"),
        ("open blob-partial: no such file or directory", "incohérent"),
        ("tls handshake", "tls handshake"),
        ("", "erreur inconnue"),
    ],
)
def test_a_pull_error_says_what_to_do(raw, says):
    assert says in LocalAgentClient._explain_pull_error("llama3.3", raw)


def test_durations_and_sizes_are_written_for_people():
    assert LocalAgentClient._format_duration(90)
    assert LocalAgentClient._format_bytes(3 * 1024**3)


# ---------------------------------------------------------------------------
# A fake Ollama server
# ---------------------------------------------------------------------------


class _Content:
    def __init__(self, lines: list[bytes], error: Exception | None) -> None:
        self._lines, self._error = lines, error

    def __aiter__(self):
        return self._iterate()

    async def _iterate(self):
        for line in self._lines:
            yield line
        if self._error is not None:
            raise self._error


class _Resp:
    def __init__(self, status=200, data=None, lines=(), error=None) -> None:
        self.status, self._data = status, data
        self.content = _Content(list(lines), error)

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_exc):
        return False

    async def json(self):
        return self._data

    async def text(self):
        return "pull model manifest: file does not exist"


class _Http:
    def __init__(self, tags: Any, pull: Any) -> None:
        self.tags, self.pull = tags, pull

    def get(self, _url, **_kwargs):
        if isinstance(self.tags, BaseException):
            raise self.tags
        return self.tags

    def post(self, _url, **_kwargs):
        if isinstance(self.pull, BaseException):
            raise self.pull
        return self.pull


def _client(http: _Http | None = None, **kwargs) -> LocalAgentClient:
    client = LocalAgentClient(model=kwargs.pop("model", "llama3.3"), **kwargs)
    if http is not None:
        client._http_client = http
    return client


def _pull(client: LocalAgentClient) -> list[tuple[str, str]]:
    async def run():
        return [event async for event in client._pull_ollama_model_stream()]

    return asyncio.run(run())


def _tags(*names: str) -> _Resp:
    return _Resp(data={"models": [{"name": n} for n in names]})


@pytest.mark.parametrize(
    ("tags", "installed"),
    [
        (_tags("llama3.3:latest"), True),
        (_tags("llama3.3:70b"), False),
        (_Resp(status=500), False),
        (OSError("refused"), False),
    ],
)
def test_is_the_model_installed(tags, installed):
    client = _client(_Http(tags, None))
    assert asyncio.run(client._model_is_installed()) is installed


def test_a_client_without_a_model_has_nothing_installed():
    client = _client(_Http(_tags("x"), None))
    client.model = ""
    assert asyncio.run(client._model_is_installed()) is False


def test_offline_mode_never_downloads():
    assert _pull(_client(offline_only=True)) == [
        ("error", "Offline mode blocks automatic model downloads")
    ]


def test_a_pull_reports_progress_then_done(monkeypatch):
    lines = [
        b"\n",
        b"not json\n",
        json.dumps({"status": "pulling", "completed": 50, "total": 100}).encode(),
        json.dumps({"status": "success"}).encode(),
    ]
    events = _pull(_client(_Http(_tags(), _Resp(lines=lines))))
    assert events[0][0] == "progress" and "50%" in events[0][1]
    assert events[-1] == ("done", "")


def test_a_refused_pull_is_explained():
    events = _pull(_client(_Http(_tags(), _Resp(status=404))))
    assert events == [("error", events[0][1])]
    assert "introuvable" in events[0][1]


@pytest.mark.parametrize(("installed", "outcome"), [(True, "done"), (False, "error")])
def test_an_error_line_is_checked_against_the_disk(installed, outcome):
    tags = _tags("llama3.3:latest") if installed else _tags()
    lines = [json.dumps({"error": "no such file or directory"}).encode()]
    events = _pull(_client(_Http(tags, _Resp(lines=lines))))
    assert events[-1][0] == outcome


@pytest.mark.parametrize(("installed", "outcome"), [(True, "done"), (False, "error")])
def test_a_dropped_connection_is_checked_against_the_disk(installed, outcome):
    tags = _tags("llama3.3:latest") if installed else _tags()
    pull = _Resp(lines=[], error=ConnectionResetError("reset"))
    assert _pull(_client(_Http(tags, pull)))[-1][0] == outcome


# ---------------------------------------------------------------------------
# History from another provider
# ---------------------------------------------------------------------------


def _message(text: str) -> AgentMessage:
    return AgentMessage(
        role=MessageRole.USER,
        content=[ContentBlock(type=ContentBlockType.TEXT, text=text)],
    )


def test_an_empty_history_is_resumed_as_is():
    client = _client()
    asyncio.run(client.resume([]))
    assert not client._resumed_history


def test_a_long_history_is_trimmed_to_the_local_window(monkeypatch, capsys):
    monkeypatch.setenv("OLLAMA_CONTEXT_LENGTH", "not-a-number")
    client = _client()
    history = [_message("x" * 4000) for _ in range(6)]
    asyncio.run(client.resume(history))
    assert 1 <= len(client._resumed_history) < len(history)
    assert "Historique tronqué" in capsys.readouterr().out


def test_the_http_session_is_made_once():
    client = _client()

    async def run():
        first = client._get_http_client()
        same = client._get_http_client() is first
        await first.close()
        return same

    assert asyncio.run(run())
