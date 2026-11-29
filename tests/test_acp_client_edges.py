"""The ACP client when the agent misbehaves: refusals, odd answers, broken turns.

`tests/test_acp_client.py` replays real Gemini CLI exchanges. Here a scripted
agent answers each request the way a test says, so each failure the client
guards against can be produced on purpose.
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import pytest
from core.agent_clients.acp import AcpAgentClient, AcpAuthenticationError, AcpError
from core.agent_clients.acp_permissions import PermissionQuestion

SESSION = "s-1"
INIT = {"protocolVersion": 1, "agentCapabilities": {}, "authMethods": []}


class Err:
    def __init__(self, code: int, message: str) -> None:
        self.code, self.message = code, message


class _Stdout:
    def __init__(self) -> None:
        self.queue: asyncio.Queue[bytes] = asyncio.Queue()

    async def readline(self) -> bytes:
        return await self.queue.get()


class _Stderr:
    def __init__(self, agent: Agent) -> None:
        self._agent = agent

    async def read(self) -> bytes:
        return self._agent.stderr_text


class _Stdin:
    def __init__(self, agent: Agent) -> None:
        self._agent = agent
        self._buffer = b""

    def write(self, data: bytes) -> None:
        self._buffer += data
        while b"\n" in self._buffer:
            line, self._buffer = self._buffer.split(b"\n", 1)
            self._agent.received(json.loads(line))

    async def drain(self) -> None:
        await asyncio.sleep(0)

    def close(self) -> None:
        self._agent.close()


class Agent:
    """An ACP agent whose answer to each method is a function of the test."""

    def __init__(self, **handlers: Any) -> None:
        defaults = {
            "initialize": lambda _a, _p: INIT,
            "session/new": lambda _a, _p: {"sessionId": SESSION},
            "session/prompt": lambda a, _p: a.say("ok"),
            "session/set_mode": lambda _a, _p: {},
        }
        self.handlers = {
            **defaults,
            **{k.replace("__", "/"): v for k, v in handlers.items()},
        }
        self.sent: list[dict[str, Any]] = []
        self.returncode: int | None = None
        self.stderr_text = b""
        self.stdout = _Stdout()
        self.stderr = _Stderr(self)
        self.stdin = _Stdin(self)
        self.starts = 0

    async def __call__(self, *_argv: str, **_kwargs: Any) -> Agent:
        self.starts += 1
        self.returncode = None
        self.stdout = _Stdout()
        return self

    def emit(self, message: dict[str, Any]) -> None:
        self.stdout.queue.put_nowait((json.dumps(message) + "\n").encode())

    def update(self, update: dict[str, Any], session: str = SESSION) -> None:
        self.emit(
            {
                "method": "session/update",
                "params": {"sessionId": session, "update": update},
            }
        )

    def say(self, text: str, stop: str = "end_turn", **extra: Any) -> dict[str, Any]:
        self.update(
            {
                "sessionUpdate": "agent_message_chunk",
                "content": {"type": "text", "text": text},
            }
        )
        return {"stopReason": stop, **extra}

    def received(self, message: dict[str, Any]) -> None:
        self.sent.append(message)
        if "method" not in message or "id" not in message:
            return
        handler = self.handlers.get(message["method"])
        if handler is None:
            self.emit(
                {"id": message["id"], "error": {"code": -32601, "message": "nope"}}
            )
            return
        outcome = handler(self, message.get("params") or {})
        if outcome is Ellipsis:
            return  # never answered
        if isinstance(outcome, Err):
            self.emit(
                {
                    "id": message["id"],
                    "error": {"code": outcome.code, "message": outcome.message},
                }
            )
        else:
            self.emit({"id": message["id"], "result": outcome})

    def close(self) -> None:
        self.returncode = 0
        self.stdout.queue.put_nowait(b"")

    async def wait(self) -> int:
        return self.returncode or 0

    def terminate(self) -> None:
        self.close()

    def kill(self) -> None:
        self.close()

    def methods(self) -> list[str]:
        return [m["method"] for m in self.sent if "method" in m]


class Broker:
    def __init__(self, answer: str | None = None) -> None:
        self.answer = answer
        self.questions: list[PermissionQuestion] = []

    async def ask(self, question: PermissionQuestion) -> str | None:
        self.questions.append(question)
        return self.answer


@pytest.fixture
def project(tmp_path: Path) -> Path:
    root = tmp_path / "project"
    (root / ".workpilot" / "specs" / "001").mkdir(parents=True)
    return root


def _client(project: Path, agent: Agent, **kwargs: Any) -> AcpAgentClient:
    return AcpAgentClient(
        provider="gemini-cli",
        project_dir=str(project),
        spec_dir=project / ".workpilot" / "specs" / "001",
        broker=kwargs.pop("broker", Broker()),
        executable="gemini",
        process_factory=agent,
        **kwargs,
    )


async def _turn(client: AcpAgentClient, prompt: str = "Do it.") -> list[Any]:
    await client.query(prompt)
    return [message async for message in client.receive_response()]


def _texts(messages: list[Any]) -> list[str]:
    return [b.text for m in messages for b in m.content if b.text]


# ── starting ─────────────────────────────────────────────────────────────


def test_a_provider_that_is_not_an_acp_agent(project):
    with pytest.raises(AcpError, match="not an ACP agent"):
        AcpAgentClient(provider="openai", project_dir=str(project))


def test_the_native_session_is_never_assumed(project):
    assert _client(project, Agent()).resumes_native_session() is False


async def test_a_process_that_cannot_start(project):
    async def refuse(*_a, **_k):
        raise OSError("exec format error")

    client = _client(project, Agent())
    client._process_factory = refuse
    with pytest.raises(AcpError, match="could not start"):
        await _turn(client)


async def test_writing_to_no_process(project):
    with pytest.raises(AcpError, match="is not running"):
        await _client(project, Agent())._write({"method": "x"})


async def test_an_initialize_refusal(project):
    agent = Agent(initialize=lambda _a, _p: Err(-32603, "busy"))
    with pytest.raises(AcpError, match="refused initialize: busy"):
        await _turn(_client(project, agent))


async def test_session_new_without_an_id(project):
    agent = Agent(session__new=lambda _a, _p: {"modes": None})
    with pytest.raises(AcpError, match="without a session id"):
        await _turn(_client(project, agent))


async def test_session_new_refused_for_another_reason(project):
    agent = Agent(session__new=lambda _a, _p: Err(-32603, "disk full"))
    with pytest.raises(AcpError, match="refused session/new: disk full"):
        await _turn(_client(project, agent))


async def test_signing_in_with_the_key_that_fails(project, monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "not-a-real-key")
    init = {**INIT, "authMethods": [{"id": "gemini-api-key"}]}
    agent = Agent(
        initialize=lambda _a, _p: init,
        session__new=lambda _a, _p: Err(-32000, "auth required"),
        authenticate=lambda _a, _p: Err(-32000, "bad key"),
    )
    with pytest.raises(
        AcpAuthenticationError, match="could not sign in with gemini-api-key"
    ):
        await _turn(_client(project, agent))


async def test_a_session_that_cannot_be_loaded_starts_over_with_the_log(project):
    from core.agent_clients.base import (
        AgentMessage,
        ContentBlock,
        ContentBlockType,
        MessageRole,
    )

    caps = {**INIT, "agentCapabilities": {"loadSession": True}}
    prompts: list[str] = []

    def prompt(agent, params):
        prompts.append(params["prompt"][0]["text"])
        return agent.say("ok")

    agent = Agent(
        initialize=lambda _a, _p: caps,
        session__load=lambda _a, _p: Err(-32603, "unknown session"),
        session__prompt=prompt,
    )
    client = _client(project, agent, session_id="old-session")
    await client.resume(
        [
            AgentMessage(
                role=MessageRole.USER,
                content=[
                    ContentBlock(type=ContentBlockType.TEXT, text="earlier question")
                ],
            )
        ]
    )
    async with client:
        await _turn(client)
    assert "session/new" in agent.methods()
    assert "earlier question" in prompts[0]


# ── modes ────────────────────────────────────────────────────────────────


async def test_a_read_only_type_without_a_plan_mode_keeps_the_approval_mode(project):
    modes = {"availableModes": [{"id": "default"}], "currentModeId": "yolo"}
    agent = Agent(session__new=lambda _a, _p: {"sessionId": SESSION, "modes": modes})
    client = _client(project, agent, agent_type="spec_critic")
    async with client:
        await _turn(client)
    assert client.expected_mode == "default"
    assert client.current_mode == "default"


async def test_a_mode_refusal_stops_the_session(project):
    modes = {
        "availableModes": [{"id": "default"}, {"id": "plan"}],
        "currentModeId": "default",
    }
    agent = Agent(
        session__new=lambda _a, _p: {"sessionId": SESSION, "modes": modes},
        session__set_mode=lambda _a, _p: Err(-32603, "locked"),
    )
    with pytest.raises(AcpError, match="refused mode plan: locked"):
        await _turn(_client(project, agent, agent_type="spec_critic"))


def test_a_mode_change_that_names_no_mode_is_ignored(project):
    client = _client(project, Agent())
    client.current_mode = "default"
    client._mode_changed(None)
    assert client.current_mode == "default"


# ── a turn ───────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("stop", "match"),
    [("refusal", "refused to continue"), ("paused", "ended the turn with 'paused'")],
)
async def test_a_turn_that_does_not_end_normally(project, stop, match):
    agent = Agent(session__prompt=lambda a, _p: a.say("partial", stop=stop))
    with pytest.raises(AcpError, match=match):
        async with _client(project, agent) as client:
            await _turn(client)


async def test_a_turn_with_no_output(project):
    agent = Agent(session__prompt=lambda _a, _p: {"stopReason": "end_turn"})
    with pytest.raises(AcpError, match="returned no response"):
        async with _client(project, agent) as client:
            await _turn(client)


async def test_usage_without_a_context_update_is_reported(project):
    usage = {"inputTokens": 10, "outputTokens": 2}
    agent = Agent(session__prompt=lambda a, _p: a.say("ok", usage=usage))
    async with _client(project, agent) as client:
        await _turn(client)
    assert client.context_usage_source == "reported"
    assert client.last_usage["input_tokens"] == 10


@pytest.mark.parametrize(
    ("error", "raised", "match"),
    [
        (Err(401, "nope"), AcpAuthenticationError, "refused by its provider"),
        (Err(-32603, "Quota exceeded"), AcpError, "Gemini CLI: Quota exceeded"),
    ],
)
async def test_a_prompt_refused_by_the_agent(project, error, raised, match):
    agent = Agent(session__prompt=lambda _a, _p: error)
    with pytest.raises(raised, match=match):
        async with _client(project, agent) as client:
            await _turn(client)


@pytest.mark.parametrize(
    ("printed", "match"),
    [
        (b"segfault\n", r"closed its stream\. stderr: segfault$"),
        (b"", r"closed its stream\.$"),
    ],
)
async def test_a_stream_that_closes_mid_turn_says_what_the_agent_printed(
    project, printed, match
):
    def die(agent, _params):
        agent.close()
        return Ellipsis

    agent = Agent(session__prompt=die)
    agent.stderr_text = printed
    with pytest.raises(AcpError, match=match):
        async with _client(project, agent) as client:
            await _turn(client)


async def test_an_empty_prompt_starts_nothing(project):
    agent = Agent()
    client = _client(project, agent)
    await client.query("")
    assert [m async for m in client.receive_response()] == []
    assert agent.starts == 0


async def test_a_tool_call_flushes_the_text_before_it_and_odd_updates_are_skipped(
    project,
):
    def prompt(agent, _params):
        agent.update(
            {
                "sessionUpdate": "agent_message_chunk",
                "content": {"type": "text", "text": "Reading. "},
            }
        )
        agent.update({"sessionUpdate": "tool_call", "toolCallId": 7})  # no string id
        agent.update({"sessionUpdate": "plan", "entries": []})
        agent.update(
            {
                "sessionUpdate": "tool_call",
                "toolCallId": "t1",
                "kind": "read",
                "title": "Read a.py",
                "status": "pending",
            }
        )
        agent.update(
            {
                "sessionUpdate": "tool_call_update",
                "toolCallId": "t1",
                "status": "completed",
                "content": ["junk", {"type": "diff", "path": "a.py"}],
            }
        )
        agent.update(
            {
                "sessionUpdate": "agent_message_chunk",
                "content": {"type": "text", "text": "Done."},
            }
        )
        agent.update({"sessionUpdate": "agent_message_chunk"}, session="another")
        agent.emit(
            {
                "method": "session/update",
                "params": {"sessionId": SESSION, "update": "x"},
            }
        )
        agent.emit({"method": "other/notice", "params": {}})
        return {"stopReason": "end_turn"}

    agent = Agent(session__prompt=prompt)
    async with _client(project, agent) as client:
        messages = await _turn(client)
    texts = _texts(messages)
    assert texts[0] == "Reading. "
    assert texts[-1] == "Done."
    results = [b for m in messages for b in m.content if b.type.value == "tool_result"]
    assert "diff a.py" in str(results[0].result_content)


async def test_a_second_turn_reuses_the_running_session(project):
    agent = Agent()
    async with _client(project, agent) as client:
        await _turn(client)
        await _turn(client)
    assert agent.methods().count("initialize") == 1


async def test_an_error_that_is_not_an_object_and_an_answer_nobody_waits_for(project):
    agent = Agent(session__prompt=lambda _a, _p: Err(-1, "x"))
    async with _client(project, agent) as client:
        await client._ensure_session()
        agent.emit({"id": 999, "result": {}})
        agent.emit({"id": 1000, "error": "plain text"})
        future = asyncio.get_running_loop().create_future()
        client._pending[1001] = future
        agent.emit({"id": 1001, "error": "plain text"})
        with pytest.raises(Exception, match="plain text"):
            await future


# ── what the agent asks ──────────────────────────────────────────────────


async def test_an_unknown_request_is_answered_method_not_found(project):
    agent = Agent()
    async with _client(project, agent) as client:
        await client._ensure_session()
        await client._answer({"id": 5, "method": "terminal/create", "params": {}})
    reply = next(m for m in agent.sent if m.get("id") == 5 and "error" in m)
    assert reply["error"]["code"] == -32601


async def test_an_answer_that_cannot_be_sent_is_dropped(project):
    client = _client(project, Agent())
    await client._answer({"id": 5, "method": "terminal/create"})  # no process: logged


def _session_client(project: Path, **kwargs: Any) -> AcpAgentClient:
    client = _client(project, Agent(), **kwargs)
    client._session = SESSION
    return client


def test_a_write_for_another_session_or_without_text_is_invalid(project):
    from core.agent_clients.acp import _RpcError

    client = _session_client(project)
    with pytest.raises(_RpcError, match="Invalid params"):
        client._write_file(
            {"sessionId": "other", "path": str(project / "a"), "content": "x"}
        )


def test_a_write_outside_the_roots_is_refused(project, tmp_path):
    from core.agent_clients.acp import _RpcError

    client = _session_client(project)
    with pytest.raises(_RpcError, match="outside this build's write roots"):
        client._write_file(
            {
                "sessionId": SESSION,
                "path": str(tmp_path / "elsewhere.txt"),
                "content": "x",
            }
        )


def test_a_write_the_disk_refuses(project, monkeypatch):
    from core.agent_clients import acp
    from core.agent_clients.acp import _RpcError

    def refuse(_src, _dst):
        raise OSError("read-only file system")

    monkeypatch.setattr(acp.os, "replace", refuse)
    client = _session_client(project)
    with pytest.raises(_RpcError, match="Write failed"):
        client._write_file(
            {"sessionId": SESSION, "path": str(project / "a.txt"), "content": "x"}
        )


async def test_a_permission_for_another_session_is_refused_without_asking(project):
    broker = Broker("allow")
    client = _session_client(project, broker=broker)
    answer = await client._permission(
        {
            "sessionId": "other",
            "toolCall": {"kind": "read"},
            "options": [{"optionId": "allow", "kind": "allow_once"}],
        }
    )
    assert answer == {"outcome": {"outcome": "cancelled"}}
    assert broker.questions == []


def test_a_path_outside_the_project_is_shown_as_given(project, tmp_path):
    client = _client(project, Agent())
    assert client._shown_path(str(tmp_path / "x.txt")) == str(tmp_path / "x.txt")


async def test_cancelling_without_a_session_sends_nothing_and_a_dead_pipe_is_logged(
    project,
):
    agent = Agent()
    client = _client(project, agent)
    await client._cancel_turn()
    assert agent.sent == []

    async with client:
        await client._ensure_session()

        async def broken(_message):
            raise OSError("broken pipe")

        client._write = broken  # type: ignore[method-assign]
        await client._cancel_turn()


async def test_stderr_that_is_not_finished_or_failed_reads_as_empty(project):
    client = _client(project, Agent())
    assert await client._stderr_text() == ""

    async def boom():
        raise RuntimeError("gone")

    task = asyncio.ensure_future(boom())
    await asyncio.gather(task, return_exceptions=True)
    client._stderr = task
    assert await client._stderr_text() == ""


# ── who answers a permission question ────────────────────────────────────


def _question() -> PermissionQuestion:
    from core.agent_clients.acp_permissions import PermissionOption

    return PermissionQuestion(
        agent="Gemini CLI",
        title="Run tests",
        kind="execute",
        options=(
            PermissionOption("ok", "Allow", "allow_once"),
            PermissionOption("no", "Reject", "reject_once"),
        ),
        locations=(),
        request_id="22222222-2222-4222-8222-222222222222",
    )


def test_the_shared_answer_reader_is_made_once(monkeypatch):
    from core.agent_clients import acp_permissions

    monkeypatch.setattr(acp_permissions._StdinAnswers, "_instance", None)
    monkeypatch.setattr(acp_permissions.sys, "stdin", object())  # no .buffer
    first = acp_permissions._StdinAnswers.shared()
    assert acp_permissions._StdinAnswers.shared() is first


def test_lines_that_are_not_answers_are_skipped():
    from core.agent_clients.acp_permissions import ANSWER_PREFIX, _StdinAnswers

    lines = [
        f"{ANSWER_PREFIX}{{not json\n",
        f"{ANSWER_PREFIX}[1, 2]\n",
        f'{ANSWER_PREFIX}{{"requestId": 3, "optionId": "ok"}}\n',
        f'{ANSWER_PREFIX}{{"requestId": "nobody-waits", "optionId": "ok"}}\n',
    ]
    reader = _StdinAnswers([line.encode() for line in lines])
    reader._read()  # the thread may already have; reading again is harmless
    assert reader._waiters == {}


async def test_a_cancelled_question_is_resolved_as_cancelled(tmp_path, capsys):
    from core.agent_clients.acp_permissions import StdinBroker, _StdinAnswers

    broker = StdinBroker(tmp_path, answers=_StdinAnswers([]))
    asked = asyncio.create_task(broker.ask(_question()))
    await asyncio.sleep(0.05)
    asked.cancel()
    with pytest.raises(asyncio.CancelledError):
        await asked
    assert '"outcome": "cancelled"' in capsys.readouterr().out


@pytest.mark.parametrize(
    ("typed", "chosen"),
    [("2", "no"), ("1 ", "ok"), ("9", None), ("yes", None), (EOFError(), None)],
)
async def test_the_terminal_broker_reads_a_number(monkeypatch, typed, chosen):
    from core.agent_clients import acp_permissions

    def fake_input(_prompt):
        if isinstance(typed, BaseException):
            raise typed
        return typed

    monkeypatch.setattr("builtins.input", fake_input)
    assert await acp_permissions.TerminalBroker().ask(_question()) == chosen


def test_a_terminal_gets_the_terminal_broker(monkeypatch, tmp_path):
    from core.agent_clients import acp_permissions

    class Tty:
        def isatty(self):
            return True

    class Closed:
        def isatty(self):
            raise ValueError("I/O operation on closed file")

    monkeypatch.delenv(acp_permissions.CHANNEL_ENV, raising=False)
    monkeypatch.setattr(acp_permissions.sys, "stdin", Tty())
    assert isinstance(
        acp_permissions.broker_for(tmp_path), acp_permissions.TerminalBroker
    )
    monkeypatch.setattr(acp_permissions.sys, "stdin", Closed())
    assert isinstance(
        acp_permissions.broker_for(None), acp_permissions.UnansweredBroker
    )
