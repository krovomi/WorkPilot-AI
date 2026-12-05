"""pi's command line, trust file and RPC helpers on their edges."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pytest
from core.agent_clients import pi_cli
from core.agent_clients.pi_cli import PiCliAgentClient, PiCliError


def _client(tmp_path: Path, **kwargs) -> PiCliAgentClient:
    kwargs.setdefault("spec_dir", tmp_path / "spec")

    async def no_process(*_a, **_k):
        raise OSError("not started in this test")

    return PiCliAgentClient(
        project_dir=str(tmp_path), executable="pi", process_factory=no_process, **kwargs
    )


def test_an_unknown_mode_is_refused():
    with pytest.raises(ValueError, match="Invalid pi mode"):
        pi_cli.build_pi_args(
            executable="pi",
            mode="tui",
            model=None,
            session_id="abc",
            resume=False,
            tools=None,
            thinking_level=None,
            project_skills=False,
        )


def test_a_trust_file_that_is_not_an_object_decides_nothing(tmp_path):
    agent_dir = tmp_path / "agent"
    agent_dir.mkdir()
    (agent_dir / "trust.json").write_text(json.dumps(["x"]), encoding="utf-8")
    first_resource = pi_cli._TRUST_GATED_PROJECT_RESOURCES[0]
    (tmp_path / ".pi" / first_resource).mkdir(parents=True)
    assert pi_cli.pi_trust_state(tmp_path, agent_dir=agent_dir) == "undecided"


def test_the_trust_file_lives_in_pi_s_agent_folder():
    assert pi_cli._pi_agent_dir().name


@pytest.mark.parametrize(
    ("content", "text"),
    [("plain", "plain"), (None, ""), ([{"type": "text", "text": "a"}, "x"], "a")],
)
def test_the_text_of_a_pi_message(content, text):
    assert pi_cli._text_of(content) == text


async def test_an_empty_prompt_runs_nothing(tmp_path):
    client = _client(tmp_path)
    await client.query("")
    assert [m async for m in client.receive_response()] == []


async def test_a_pi_that_cannot_start(tmp_path):
    client = _client(tmp_path, mode="json")
    await client.query("hello")
    with pytest.raises(PiCliError):
        [m async for m in client.receive_response()]


async def test_rpc_helpers_without_a_running_pi(tmp_path):
    client = _client(tmp_path, mode="json")
    assert await client.compact() is False
    await client.abort()  # json mode: nothing to ask

    rpc = _client(tmp_path, mode="rpc")
    await rpc.abort()  # no process yet
    assert await rpc._rpc_stderr_text() == ""


async def test_an_abort_that_cannot_be_sent_is_dropped(tmp_path):
    client = _client(tmp_path, mode="rpc")

    class Running:
        returncode = None

    async def broken(_command):
        raise OSError("broken pipe")

    client._process = Running()
    client._rpc_send = broken  # type: ignore[method-assign]
    await client.abort()
    client._process = None


async def test_stderr_that_never_finishes_reads_as_empty(tmp_path, monkeypatch):
    client = _client(tmp_path, mode="rpc")
    never = asyncio.get_running_loop().create_future()
    client._rpc_stderr = never

    async def timeout(awaitable, timeout):
        raise TimeoutError

    monkeypatch.setattr(pi_cli.asyncio, "wait_for", timeout)
    assert await client._rpc_stderr_text() == ""
    never.cancel()
