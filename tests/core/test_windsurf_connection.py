"""How the Windsurf client finds its key and chooses gRPC (local IDE) or REST.

No IDE, no network: the credential discovery of
``integrations.windsurf_proxy.auth`` is answered by the ``ide`` fixture.
"""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest
from core.agent_clients.windsurf import WindsurfAgentClient
from integrations.windsurf_proxy import auth

# Not real keys: their prefix is all the client looks at.
IDE_KEY = "sk-ws-" + "0" * 8
OTHER_IDE_KEY = "sk-ws-" + "1" * 8
SSO_KEY = "enterprise-" + "a" * 8
OAUTH_KEY = "oauth_" + "b" * 8


@pytest.fixture
def ide(monkeypatch: pytest.MonkeyPatch):
    """The local IDE as the client sees it; tests change what it answers."""
    for name in ("WINDSURF_API_KEY", "WINDSURF_OAUTH_TOKEN", "CODEIUM_API_KEY"):
        monkeypatch.delenv(name, raising=False)
    state = {
        "running": False,
        "stored": None,  # get_api_key: a key, or None to raise
        "state_db": None,  # _get_api_key_from_state_db
        "creds": None,  # discover_credentials: creds, or an exception
    }

    def get_api_key():
        if state["stored"] is None:
            raise RuntimeError("no stored key")
        return state["stored"]

    def state_db():
        if isinstance(state["state_db"], BaseException):
            raise state["state_db"]
        return state["state_db"]

    def discover():
        creds = state["creds"]
        if isinstance(creds, BaseException) or creds is None:
            raise creds or RuntimeError("no IDE process")
        return creds

    monkeypatch.setattr(auth, "is_windsurf_running", lambda: state["running"])
    monkeypatch.setattr(auth, "get_api_key", get_api_key)
    monkeypatch.setattr(auth, "_get_api_key_from_state_db", state_db)
    monkeypatch.setattr(auth, "discover_credentials", discover)
    return state


def _creds(key: str = IDE_KEY):
    return SimpleNamespace(api_key=key, port=4242)


def _enter(client: WindsurfAgentClient) -> WindsurfAgentClient:
    return asyncio.run(client.__aenter__())


def test_an_anthropic_model_name_is_translated():
    assert WindsurfAgentClient(model="claude-sonnet-4-5-20250929").model == (
        "claude-4.5-sonnet"
    )


def test_a_stored_sso_token_without_the_ide_goes_to_rest(ide):
    ide["stored"] = SSO_KEY
    client = _enter(WindsurfAgentClient())
    assert client._api_key == SSO_KEY
    assert client._use_local_grpc is False


def test_an_ide_key_prefers_the_fresher_one_in_the_ide_state(ide, monkeypatch):
    monkeypatch.setenv("WINDSURF_API_KEY", IDE_KEY)
    ide.update(running=True, state_db=OTHER_IDE_KEY, creds=_creds())
    client = _enter(WindsurfAgentClient())
    assert client._api_key == OTHER_IDE_KEY
    assert client._use_local_grpc is True


def test_a_broken_ide_state_keeps_the_env_key(ide, monkeypatch):
    monkeypatch.setenv("WINDSURF_API_KEY", IDE_KEY)
    ide.update(running=True, state_db=OSError("locked"), creds=_creds())
    assert _enter(WindsurfAgentClient())._api_key == IDE_KEY


def test_the_running_ide_gives_its_own_key(ide):
    ide.update(running=True, creds=_creds())
    client = _enter(WindsurfAgentClient())
    assert client._api_key == IDE_KEY
    assert client._use_local_grpc is True


def test_an_ide_that_hides_its_key_and_its_credentials(ide):
    ide.update(running=True, creds=RuntimeError("no csrf"))
    with pytest.raises(RuntimeError, match="gRPC discovery failed"):
        _enter(WindsurfAgentClient())


def test_an_ide_key_needs_the_ide(ide, monkeypatch):
    monkeypatch.setenv("WINDSURF_API_KEY", IDE_KEY)
    with pytest.raises(RuntimeError, match="IDE is not running"):
        _enter(WindsurfAgentClient())


def test_an_ide_key_with_unreadable_ide_credentials(ide, monkeypatch):
    monkeypatch.setenv("WINDSURF_API_KEY", IDE_KEY)
    ide.update(running=True, creds=RuntimeError("no csrf"))
    with pytest.raises(RuntimeError, match="credential discovery failed"):
        _enter(WindsurfAgentClient())


def test_an_oauth_token_goes_to_rest_even_with_the_ide(ide, monkeypatch):
    monkeypatch.setenv("WINDSURF_OAUTH_TOKEN", OAUTH_KEY)
    ide.update(running=True, creds=_creds())
    assert _enter(WindsurfAgentClient())._use_local_grpc is False


def test_an_sso_token_with_the_ide_uses_grpc_then_falls_back(ide, monkeypatch):
    monkeypatch.setenv("CODEIUM_API_KEY", SSO_KEY)
    ide.update(running=True, creds=_creds())
    assert _enter(WindsurfAgentClient())._use_local_grpc is True

    ide["creds"] = RuntimeError("no csrf")
    assert _enter(WindsurfAgentClient())._use_local_grpc is False


def test_no_key_anywhere(ide):
    with pytest.raises(RuntimeError, match="no API key found"):
        _enter(WindsurfAgentClient())


def test_tools_that_cannot_be_set_up_leave_a_text_only_session(
    ide, monkeypatch, tmp_path
):
    from core.runtimes import tool_executor

    def broken(*_args, **_kwargs):
        raise RuntimeError("no tools")

    ide["stored"] = SSO_KEY
    monkeypatch.setattr(tool_executor, "ToolExecutor", broken)
    client = _enter(WindsurfAgentClient(project_dir=str(tmp_path)))
    assert client._tool_executor is None


def test_leaving_closes_the_http_client_and_an_empty_query_yields_nothing():
    closed = []

    class Http:
        async def close(self):
            closed.append(True)

    client = WindsurfAgentClient()
    client._http_client = Http()

    async def run():
        await client.__aexit__(None, None, None)
        return [m async for m in client.receive_response()]

    assert asyncio.run(run()) == []
    assert closed == [True]
    assert client._http_client is None


# ---------------------------------------------------------------------------
# gRPC without tools: streaming and its retry
# ---------------------------------------------------------------------------


@pytest.fixture
def grpc(monkeypatch: pytest.MonkeyPatch):
    from integrations.windsurf_proxy import grpc_client, models

    calls: list[str] = []
    script: list[object] = []

    async def stream_chat(**_kwargs):
        calls.append("stream")
        step = script.pop(0)
        if isinstance(step, BaseException):
            raise step
        for chunk in step:
            yield chunk

    async def no_sleep(_seconds):
        return None

    monkeypatch.setattr(grpc_client, "stream_chat", stream_chat)
    monkeypatch.setattr(models, "requires_cascade", lambda _m: False)
    monkeypatch.setattr(models, "resolve_model", lambda m: (1, m))
    monkeypatch.setattr(auth, "invalidate_process_cache", lambda: None)
    monkeypatch.setattr(auth, "discover_credentials", lambda: _creds())
    monkeypatch.setattr(asyncio, "sleep", no_sleep)
    return calls, script


def _answer(client: WindsurfAgentClient) -> str:
    message = asyncio.run(client._grpc_response("hello"))
    return "".join(block.text or "" for block in message.content)


def test_streamed_chunks_make_the_answer(grpc):
    _calls, script = grpc
    script.append(["Hel", "lo"])
    assert _answer(WindsurfAgentClient(system_prompt="be brief")) == "Hello"


def test_a_cascade_session_error_is_retried_once(grpc):
    calls, script = grpc
    script.extend([RuntimeError("FAILED_PRECONDITION: cascade session"), ["ok"]])
    assert _answer(WindsurfAgentClient()) == "ok"
    assert calls == ["stream", "stream"]


def test_another_streaming_error_is_not_retried(grpc):
    calls, script = grpc
    script.append(RuntimeError("unavailable"))
    assert "Windsurf gRPC error: unavailable" in _answer(WindsurfAgentClient())
    assert calls == ["stream"]
