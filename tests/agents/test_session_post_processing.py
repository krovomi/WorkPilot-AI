"""What the session layer records after a coding session, and how the
provider-agnostic session reports each kind of failure and feeds the live view.

The git repository, the plan, the recovery records and the status file are
real; the insight extractor, the memory store and Linear are stand-ins (each
reaches a model or a service).
"""

from __future__ import annotations

import json
import subprocess
from collections.abc import AsyncIterator
from pathlib import Path

import agents.session as session
import pytest
from core.agent_client import (
    AgentMessage,
    ContentBlock,
    ContentBlockType,
    MessageRole,
)
from services.recovery import RecoveryManager
from task_logger import LogPhase

# -- post-session processing -----------------------------------------------------------


def _plan(spec: Path, status: str, **extra) -> None:
    plan = {
        "feature": "Post session",
        "workflow_type": "feature",
        "phases": [
            {
                "id": "1",
                "name": "Implementation",
                "subtasks": [
                    {
                        "id": "1.1",
                        "description": "Add a total",
                        "status": status,
                        **extra,
                    }
                ],
            }
        ],
    }
    (spec / "implementation_plan.json").write_text(json.dumps(plan), encoding="utf-8")


def _commit(repo: Path, name: str) -> None:
    (repo / name).write_text("total = 1\n", encoding="utf-8")
    subprocess.run(["git", "add", name], cwd=repo, check=True, capture_output=True)
    subprocess.run(
        ["git", "commit", "-m", f"add {name}"],
        cwd=repo,
        check=True,
        capture_output=True,
    )


class _Services:
    def __init__(self, monkeypatch, *, insights=None, memory=(True, "vault")):
        self.linear: list[tuple] = []
        self.memory: list[dict] = []

        async def extract(**kwargs):
            if isinstance(insights, Exception):
                raise insights
            return insights or {}

        async def save(**kwargs):
            self.memory.append(kwargs)
            if isinstance(memory, Exception):
                raise memory
            return memory

        async def completed(**kwargs):
            self.linear.append(
                ("completed", kwargs["completed_count"], kwargs["total_count"])
            )

        async def failed(**kwargs):
            self.linear.append(("failed", kwargs["error_summary"]))

        monkeypatch.setattr(session, "extract_session_insights", extract)
        monkeypatch.setattr(session, "save_session_memory", save)
        monkeypatch.setattr(session, "linear_subtask_completed", completed)
        monkeypatch.setattr(session, "linear_subtask_failed", failed)
        monkeypatch.setattr(session, "after_session", lambda *a, **kw: None)


@pytest.fixture
def build(temp_git_repo):
    spec = temp_git_repo / ".workpilot" / "specs" / "001-post"
    spec.mkdir(parents=True)
    _commit(temp_git_repo, "seed.py")
    return temp_git_repo, spec, RecoveryManager(spec, temp_git_repo)


async def _process(repo, spec, recovery, *, commit: str | None = None, **kwargs):
    before = session.get_latest_commit(repo)
    count_before = session.get_commit_count(repo)
    if commit:
        _commit(repo, commit)
    return await session.post_session_processing(
        spec_dir=spec,
        project_dir=repo,
        subtask_id="1.1",
        session_num=1,
        commit_before=before,
        commit_count_before=count_before,
        recovery_manager=recovery,
        **kwargs,
    )


@pytest.mark.asyncio
async def test_a_completed_subtask_tells_linear_and_keeps_what_was_learned(
    build, monkeypatch, capsys
):
    repo, spec, recovery = build
    _plan(spec, "completed")
    services = _Services(
        monkeypatch,
        insights={"file_insights": [{"file": "total.py"}], "patterns_discovered": []},
    )

    assert await _process(repo, spec, recovery, commit="total.py", linear_enabled=True)

    assert services.linear == [("completed", 1, 1)]
    assert services.memory[0]["discoveries"]["file_insights"] == [{"file": "total.py"}]
    out = capsys.readouterr().out
    assert "Linear progress recorded" in out
    assert "Extracted 1 file insights, 0 patterns" in out
    assert "Session saved to the shared brain (vault)" in out
    assert recovery.get_attempt_count("1.1") == 1


@pytest.mark.asyncio
async def test_memory_that_is_off_is_said(build, monkeypatch, capsys) -> None:
    repo, spec, recovery = build
    _plan(spec, "completed")
    _Services(monkeypatch, memory=(False, "none"))

    assert await _process(repo, spec, recovery)

    assert (
        "Session memory not saved (memory is off or failed)" in capsys.readouterr().out
    )


@pytest.mark.asyncio
async def test_failing_insights_and_memory_do_not_undo_a_completed_subtask(
    build, monkeypatch, capsys
):
    repo, spec, recovery = build
    _plan(spec, "completed")
    services = _Services(
        monkeypatch, insights=RuntimeError("no model"), memory=OSError("vault locked")
    )

    assert await _process(repo, spec, recovery)

    assert services.memory[0]["discoveries"] is None
    assert "Memory save failed" in capsys.readouterr().out


@pytest.mark.asyncio
async def test_a_blocked_subtask_is_reported_to_linear_with_its_reason(
    build, monkeypatch, capsys
):
    repo, spec, recovery = build
    _plan(spec, "blocked", blocked_reason="Needs a person to sign in to the store")
    services = _Services(monkeypatch)

    assert await _process(repo, spec, recovery, linear_enabled=True)

    assert services.linear == [
        ("failed", "Blocked: Needs a person to sign in to the store")
    ]
    assert "Subtask 1.1 blocked: Needs a person to sign in" in capsys.readouterr().out


@pytest.mark.asyncio
async def test_a_subtask_left_in_progress_keeps_its_partial_commit(
    build, monkeypatch, capsys
):
    repo, spec, recovery = build
    _plan(spec, "in_progress")
    services = _Services(
        monkeypatch, insights=RuntimeError("no model"), memory=OSError("x")
    )

    assert not await _process(
        repo, spec, recovery, commit="half.py", linear_enabled=True
    )

    assert services.linear == [("failed", "Session ended without completion")]
    assert services.memory[0]["success"] is False
    assert "Recorded partial progress commit" in capsys.readouterr().out
    assert recovery.get_attempt_count("1.1") == 1


@pytest.mark.asyncio
async def test_a_subtask_still_pending_is_a_failed_attempt(build, monkeypatch, capsys):
    repo, spec, recovery = build
    _plan(spec, "pending")
    services = _Services(
        monkeypatch, insights=RuntimeError("no model"), memory=OSError("x")
    )

    assert not await _process(repo, spec, recovery, linear_enabled=True)

    assert services.linear == [("failed", "Subtask status: pending")]
    assert "Subtask 1.1 not completed (status: pending)" in capsys.readouterr().out


@pytest.mark.asyncio
async def test_no_plan_means_no_result(build, monkeypatch, capsys) -> None:
    repo, spec, recovery = build
    _Services(monkeypatch)

    assert not await _process(repo, spec, recovery)

    assert "Could not load implementation plan" in capsys.readouterr().out


@pytest.mark.asyncio
async def test_a_subtask_missing_from_the_plan_means_no_result(
    build, monkeypatch, capsys
):
    repo, spec, recovery = build
    _plan(spec, "completed")
    _Services(monkeypatch)

    assert not await session.post_session_processing(
        spec_dir=spec,
        project_dir=repo,
        subtask_id="9.9",
        session_num=1,
        commit_before=None,
        commit_count_before=0,
        recovery_manager=recovery,
    )

    assert "Subtask 9.9 not found in plan" in capsys.readouterr().out


# -- the provider-agnostic session -----------------------------------------------------


class _Client:
    model = "llama3.3"
    last_session_id = None
    last_usage = None

    def __init__(self, messages, error: Exception | None = None):
        self._messages = messages
        self._error = error

    def provider_name(self) -> str:
        return "ollama"

    async def query(self, prompt: str) -> None:
        return None

    async def receive_response(self) -> AsyncIterator[AgentMessage]:
        for message in self._messages:
            yield message
        if self._error is not None:
            raise self._error


def _assistant(*blocks: ContentBlock) -> AgentMessage:
    return AgentMessage(role=MessageRole.ASSISTANT, content=list(blocks))


def _text(text: str) -> ContentBlock:
    return ContentBlock(type=ContentBlockType.TEXT, text=text)


def _tool(name: str, tool_input: dict, tool_id: str) -> ContentBlock:
    return ContentBlock(
        type=ContentBlockType.TOOL_USE,
        tool_name=name,
        tool_input=tool_input,
        tool_id=tool_id,
    )


def _result(content: str, tool_id: str, is_error: bool = False) -> ContentBlock:
    return ContentBlock(
        type=ContentBlockType.TOOL_RESULT,
        result_content=content,
        tool_use_id=tool_id,
        is_error=is_error,
    )


async def _run(spec: Path, client: _Client, **kwargs):
    return await session._run_agent_client_session(
        client, "implement the total", spec, phase=LogPhase.CODING, **kwargs
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("error", "kind", "said"),
    [
        (
            "400 too many tools in one request",
            "tool_concurrency",
            "Tool concurrency limit",
        ),
        ("prompt is too long: 210000 tokens", "prompt_too_long", "Prompt too long"),
        ("429 slow down", "rate_limit", "Rate limit reached"),
        ("401 invalid x-api-key", "authentication", "Authentication error"),
        ("connection reset by peer", "other", "Error during agent session"),
    ],
)
async def test_each_failure_is_named_for_the_loop(tmp_path, capsys, error, kind, said):
    status, _response, info = await _run(tmp_path, _Client([], RuntimeError(error)))

    assert (status, info["type"], info["exception_type"]) == (
        "error",
        kind,
        "RuntimeError",
    )
    assert said in capsys.readouterr().out


class _Stream:
    def __init__(self, fails: bool = False):
        self.fails = fails
        self.events: list[tuple] = []

    def __getattr__(self, name):
        async def emit(*args, **kwargs):
            if self.fails:
                raise ConnectionError("live view gone")
            self.events.append((name, *args))

        return emit


def _work() -> list[AgentMessage]:
    return [
        _assistant(
            _text("Writing the total."),
            _tool("Write", {"file_path": "total.py", "content": "total = 1\n"}, "t1"),
        ),
        AgentMessage(role=MessageRole.USER, content=[_result("written", "t1")]),
        _assistant(_tool("Bash", {"command": "pytest -q " + "x" * 400}, "t2")),
        AgentMessage(role=MessageRole.USER, content=[_result("1 passed", "t2")]),
        _assistant(_text("Done.")),
    ]


@pytest.mark.asyncio
async def test_the_live_view_sees_the_text_files_and_commands(tmp_path, capsys):
    stream = _Stream()

    status, response, _ = await _run(
        tmp_path, _Client(_work()), streaming_wrapper=stream, verbose=True
    )

    assert status == "continue"
    assert response == "Writing the total.Done."
    names = [event[0] for event in stream.events]
    assert names[:3] == ["emit_agent_thinking", "emit_tool_use", "emit_file_change"]
    assert ("emit_file_change", "total.py", "update", "total = 1\n") in stream.events
    assert any(
        e[0] == "emit_command" and e[1].startswith("pytest -q") for e in stream.events
    )
    assert ("emit_command_output", "1 passed") in stream.events
    assert "   Input: {'command': 'pytest -q" in capsys.readouterr().out


@pytest.mark.asyncio
async def test_a_broken_live_view_never_stops_the_session(tmp_path) -> None:
    status, response, _ = await _run(
        tmp_path, _Client(_work()), streaming_wrapper=_Stream(fails=True)
    )

    assert (status, response) == ("continue", "Writing the total.Done.")


@pytest.mark.asyncio
async def test_without_a_task_log_each_tool_is_printed(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(session, "get_task_logger", lambda spec_dir: None)

    status, _response, _ = await _run(tmp_path, _Client(_work()), verbose=True)

    assert status == "continue"
    out = capsys.readouterr().out
    assert "[Tool: Write]" in out
    assert "   Input: {'file_path': 'total.py', 'content': 'total = 1\\n'}" in out


@pytest.mark.asyncio
async def test_a_blocked_subtask_in_a_worktree_is_synced_and_counted(
    build, monkeypatch, capsys
):
    from ui import StatusManager

    repo, spec, recovery = build
    _plan(spec, "blocked", blocked_reason="Waiting for a manual check")
    _Services(monkeypatch)
    source = repo / "main-project" / ".workpilot" / "specs" / "001-post"
    source.mkdir(parents=True)
    status = StatusManager(repo)

    assert await _process(
        repo, spec, recovery, status_manager=status, source_spec_dir=source
    )

    out = capsys.readouterr().out
    assert "Implementation plan synced to main project" in out
    synced = json.loads((source / "implementation_plan.json").read_text("utf-8"))
    assert synced["phases"][0]["subtasks"][0]["status"] == "blocked"
    status.flush()
    counted = status.read()
    assert (counted.subtasks_completed, counted.subtasks_total) == (0, 1)
