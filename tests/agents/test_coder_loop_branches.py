"""The coder loop's checkpoints around each session.

Before a session: a pause from the app, a PAUSE file, a build already
complete, a subtask a dead process left half done, a subtask whose files do
not exist. After one: an agent that asks whether to block a manual check, a
hot swap. The client and the session are stand-ins (the model boundary, as in
``test_coder_error_branches.py``); the plan, the recovery records, the status
file and the events are real.

Every run is bounded by ``max_iterations``: a regression fails, it never hangs.
"""

from __future__ import annotations

import json
import logging
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from foundation.build_signals import BuildHalted, BuildPaused
from foundation.pause_state import write_pause_state


def _write_plan(spec: Path, *subtasks: dict) -> None:
    plan = {
        "feature": "Loop branches",
        "workflow_type": "feature",
        "phases": [{"id": "1", "name": "Implementation", "subtasks": list(subtasks)}],
    }
    (spec / "implementation_plan.json").write_text(json.dumps(plan), encoding="utf-8")


def _subtask(sid: str, status: str = "pending", **extra) -> dict:
    return {"id": sid, "description": f"Implement {sid}", "status": status, **extra}


def _status_of(spec: Path, sid: str) -> str:
    plan = json.loads((spec / "implementation_plan.json").read_text(encoding="utf-8"))
    [subtask] = [s for s in plan["phases"][0]["subtasks"] if s["id"] == sid]
    return subtask["status"]


class _Client:
    model = "claude-test"

    def __init__(self) -> None:
        self.queries: list[str] = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_args):
        return False

    def provider_name(self) -> str:
        return "claude"

    async def query(self, prompt: str) -> None:
        self.queries.append(prompt)

    async def receive_response(self):
        class _Text:
            text = "Marked it blocked."

        class _Message:
            content = [_Text()]

        yield _Message()


@pytest.fixture
def loop(monkeypatch, temp_git_repo):
    from agents import coder

    spec = temp_git_repo / ".workpilot" / "specs" / "001-loop"
    spec.mkdir(parents=True)
    (spec / "spec.md").write_text("# Loop branches\n", encoding="utf-8")
    client = _Client()
    monkeypatch.setattr(coder, "create_agent_client", lambda *a, **kw: client)
    monkeypatch.setattr(coder, "get_memory_context", AsyncMock(return_value=None))
    monkeypatch.setattr(coder, "load_subtask_context", lambda *a, **kw: {})
    monkeypatch.setattr(coder, "post_session_processing", AsyncMock(return_value=True))
    monkeypatch.setattr(coder, "AUTO_CONTINUE_DELAY_SECONDS", 0)
    sleeps: list[float] = []

    async def sleep(seconds, *_a, **_kw):
        sleeps.append(seconds)

    monkeypatch.setattr(coder.asyncio, "sleep", sleep)

    def sessions(*steps):
        script = iter(steps)
        prompts: list[str] = []

        async def session(_client, prompt, *_args, **_kwargs):
            prompts.append(prompt)
            step = next(script)
            if callable(step):
                return step()
            return step

        monkeypatch.setattr(coder, "run_agent_session", session)
        return prompts

    return coder, temp_git_repo, spec, sessions, client


def _complete(spec: Path, sid: str):
    def done():
        path = spec / "implementation_plan.json"
        plan = json.loads(path.read_text(encoding="utf-8"))
        for subtask in plan["phases"][0]["subtasks"]:
            if subtask["id"] == sid:
                subtask["status"] = "completed"
        path.write_text(json.dumps(plan), encoding="utf-8")
        return "complete", "done", {}

    return done


# -- before a session ----------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_pause_from_the_app_stops_the_build_where_it_is(loop, capsys):
    coder, project, spec, sessions, _ = loop
    _write_plan(spec, _subtask("1.1"))
    write_pause_state(
        spec, phase="coding", subtask_id="1.1", provider="claude", model="opus"
    )
    prompts = sessions()

    with pytest.raises(BuildPaused) as paused:
        await coder.run_autonomous_agent(project, spec, "test-model", max_iterations=3)

    assert (paused.value.phase, paused.value.subtask_id) == ("coding", "1.1")
    assert prompts == []
    out = capsys.readouterr().out
    assert "TASK PAUSED" in out
    assert "Paused subtask: 1.1" in out
    assert "Provider: claude (opus)" in out


@pytest.mark.asyncio
async def test_a_pause_file_stops_the_build_with_its_message(loop, capsys):
    coder, project, spec, sessions, _ = loop
    _write_plan(spec, _subtask("1.1"))
    (spec / "PAUSE").write_text("checking the schema first\n", encoding="utf-8")
    sessions()

    with pytest.raises(BuildPaused) as paused:
        await coder.run_autonomous_agent(project, spec, "test-model", max_iterations=3)

    assert paused.value.phase == "coding"
    out = capsys.readouterr().out
    assert "PAUSED BY HUMAN" in out
    assert "Message: checking the schema first" in out


@pytest.mark.asyncio
async def test_a_build_already_complete_says_so_and_runs_nothing(loop, capsys):
    coder, project, spec, sessions, _ = loop
    _write_plan(spec, _subtask("1.1", "completed"), _subtask("1.2", "completed"))
    prompts = sessions()

    await coder.run_autonomous_agent(project, spec, "test-model", max_iterations=3)

    assert prompts == []
    events = [
        json.loads(line.split(":", 1)[1])
        for line in capsys.readouterr().out.splitlines()
        if line.startswith("__TASK_EVENT__:")
    ]
    assert {"type": "ALL_SUBTASKS_DONE", "totalCount": 2}.items() <= {
        **events[-1]
    }.items()


@pytest.mark.asyncio
async def test_a_subtask_a_dead_process_left_is_continued(loop, capsys):
    coder, project, spec, sessions, _ = loop
    _write_plan(spec, _subtask("1.1", "completed"), _subtask("1.2", "in_progress"))
    prompts = sessions(_complete(spec, "1.2"))

    await coder.run_autonomous_agent(project, spec, "test-model", max_iterations=3)

    assert "Resuming interrupted subtask(s): 1.2" in capsys.readouterr().out
    assert len(prompts) == 1 and "1.2" in prompts[0]
    assert _status_of(spec, "1.2") == "completed"


@pytest.mark.asyncio
async def test_a_subtask_whose_files_do_not_exist_is_not_run_and_ends_stuck(
    loop, capsys
):
    coder, project, spec, sessions, _ = loop
    _write_plan(
        spec, _subtask("1.1", files_to_modify=["src/does_not_exist/handler.py"])
    )
    prompts = sessions()

    await coder.run_autonomous_agent(
        project, spec, "test-model", max_iterations=coder.MAX_SUBTASK_RETRIES + 2
    )

    # No session is spent on it: each iteration records a failed attempt.
    assert prompts == []
    out = capsys.readouterr().out
    assert "File validation failed: Planned files do not exist" in out
    assert (
        f"Subtask 1.1 marked as STUCK after {coder.MAX_SUBTASK_RETRIES} failed "
        "validation attempts"
    ) in out
    # Stuck is blocked: the build goes on to review, listing it for a person.
    assert _status_of(spec, "1.1") == "blocked"
    assert "STUCK SUBTASKS (need manual intervention)" in out


# -- after a session -----------------------------------------------------------------


@pytest.mark.asyncio
async def test_an_agent_asking_whether_to_block_a_manual_check_is_answered(loop):
    coder, project, spec, sessions, client = loop
    _write_plan(spec, _subtask("1.1"))
    sessions(
        ("continue", "Should I mark this subtask as blocked?", {}),
        _complete(spec, "1.1"),
    )

    await coder.run_autonomous_agent(project, spec, "test-model", max_iterations=4)

    [answer] = client.queries
    assert "mark the subtask completed" in answer
    assert "blocked_reason" in answer


@pytest.mark.asyncio
async def test_a_hot_swap_reruns_the_same_subtask(loop):
    coder, project, spec, sessions, _ = loop
    _write_plan(spec, _subtask("1.1"))
    prompts = sessions(("hot_swap", "", {}), _complete(spec, "1.1"))

    await coder.run_autonomous_agent(project, spec, "test-model", max_iterations=4)

    assert len(prompts) == 2
    assert all("1.1" in p for p in prompts)
    assert _status_of(spec, "1.1") == "completed"


# -- the swarm ---------------------------------------------------------------------


def _swarm(monkeypatch, coder, spec, *built: str, complete: bool):
    calls: list[tuple] = []

    async def run_swarm_phase(project_dir, spec_dir, source_spec_dir):
        calls.append((project_dir, spec_dir, source_spec_dir))
        if len(calls) == 1:
            for sid in built:
                _complete(spec, sid)()
            return complete
        return False

    monkeypatch.setattr(coder, "run_swarm_phase", run_swarm_phase)
    return calls


@pytest.mark.asyncio
async def test_a_swarm_that_built_everything_ends_the_coding(loop, monkeypatch):
    coder, project, spec, sessions, _ = loop
    _write_plan(spec, _subtask("1.1"), _subtask("1.2"))
    calls = _swarm(monkeypatch, coder, spec, "1.1", "1.2", complete=True)
    prompts = sessions()

    await coder.run_autonomous_agent(project, spec, "test-model", max_iterations=3)

    assert prompts == []
    assert calls == [(project, spec, None)]
    assert _status_of(spec, "1.2") == "completed"


@pytest.mark.asyncio
async def test_what_the_swarm_left_is_built_by_the_coder(loop, monkeypatch):
    coder, project, spec, sessions, _ = loop
    _write_plan(spec, _subtask("1.1"), _subtask("1.2"))
    _swarm(monkeypatch, coder, spec, "1.1", complete=False)
    prompts = sessions(_complete(spec, "1.2"))

    await coder.run_autonomous_agent(project, spec, "test-model", max_iterations=3)

    assert len(prompts) == 1 and "1.2" in prompts[0]
    assert _status_of(spec, "1.2") == "completed"


@pytest.mark.asyncio
async def test_usage_tracking_that_cannot_start_costs_the_build_nothing(
    loop, monkeypatch, capsys
):
    coder, project, spec, sessions, _ = loop
    _write_plan(spec, _subtask("1.1", "completed"))
    prompts = sessions()

    def full_disk(**_kwargs):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(coder, "_ut_start_build", full_disk)

    await coder.run_autonomous_agent(project, spec, "test-model", max_iterations=3)

    assert prompts == []
    assert "ALL_SUBTASKS_DONE" in capsys.readouterr().out


# -- around the loop -----------------------------------------------------------------


def _write_waiting_phase(spec: Path, waiting: dict) -> None:
    """A done phase, then one waiting on a phase the plan does not have."""
    plan = {
        "feature": "Loop branches",
        "workflow_type": "feature",
        "phases": [
            {"id": "1", "name": "Done", "subtasks": [_subtask("1.1", "completed")]},
            {"id": "2", "name": "Waiting", "depends_on": ["9"], "subtasks": [waiting]},
        ],
    }
    (spec / "implementation_plan.json").write_text(json.dumps(plan), encoding="utf-8")


def _status_in_plan(spec: Path, sid: str) -> str:
    plan = json.loads((spec / "implementation_plan.json").read_text(encoding="utf-8"))
    [subtask] = [
        s for phase in plan["phases"] for s in phase["subtasks"] if s["id"] == sid
    ]
    return subtask["status"]


@pytest.mark.asyncio
async def test_a_swarm_worker_that_built_its_subtask_leaves_the_rest_paused(
    loop, monkeypatch
):
    coder, project, spec, sessions, _ = loop
    from core.progress import SWARM_SUBTASK_ENV

    monkeypatch.setenv(SWARM_SUBTASK_ENV, "1.1")
    _write_plan(spec, _subtask("1.1"), _subtask("1.2"))
    sessions(_complete(spec, "1.1"))
    paused = []
    monkeypatch.setattr(
        coder,
        "audit_event",
        lambda *a, **kw: (
            paused.append(kw["payload"]) if kw["kind"] == "agent_paused" else None
        ),
    )

    await coder.run_autonomous_agent(project, spec, "test-model", max_iterations=3)

    assert paused == [{"completed_subtasks": 1, "total_subtasks": 2, "remaining": 1}]
    assert _status_of(spec, "1.2") == "pending"


def _linear(monkeypatch, coder, task):
    calls: list[str] = []

    async def started(spec_dir):
        calls.append("started")

    async def complete(spec_dir):
        calls.append("complete")

    async def stuck(spec_dir, subtask_id, attempt_count):
        calls.append(f"stuck {subtask_id} after {attempt_count}")

    monkeypatch.setattr(coder, "is_linear_enabled", lambda: True)
    monkeypatch.setattr(coder.LinearTaskState, "load", staticmethod(lambda spec: task))
    monkeypatch.setattr(coder, "linear_task_started", started)
    monkeypatch.setattr(coder, "linear_build_complete", complete)
    monkeypatch.setattr(coder, "linear_task_stuck", stuck)
    return calls


def _plan_written(spec: Path):
    def plan():
        _write_plan(spec, _subtask("1.1"))
        return "continue", "plan written", {}

    return plan


@pytest.mark.asyncio
async def test_a_linear_task_is_started_with_the_plan_and_closed_with_the_build(
    loop, monkeypatch, capsys
):
    coder, project, spec, sessions, _ = loop
    task = coder.LinearTaskState(task_id="LIN-1", status="Todo")
    calls = _linear(monkeypatch, coder, task)
    sessions(_plan_written(spec), _complete(spec, "1.1"))

    await coder.run_autonomous_agent(project, spec, "test-model", max_iterations=4)

    assert calls == ["started", "complete"]
    out = capsys.readouterr().out
    assert "Linear integration: ENABLED" in out
    assert "LIN-1" in out


@pytest.mark.asyncio
async def test_linear_without_a_task_for_the_spec_is_only_a_warning(
    loop, monkeypatch, capsys
):
    coder, project, spec, sessions, _ = loop
    _write_plan(spec, _subtask("1.1"))
    calls = _linear(monkeypatch, coder, None)
    sessions(_complete(spec, "1.1"))

    await coder.run_autonomous_agent(project, spec, "test-model", max_iterations=3)

    assert calls == []
    assert "Linear enabled but no task created for this spec" in capsys.readouterr().out


@pytest.mark.asyncio
async def test_a_subtask_failing_its_last_attempt_is_stuck_and_linear_told(
    loop, monkeypatch, capsys
):
    coder, project, spec, sessions, _ = loop
    _write_plan(spec, _subtask("1.1"))
    calls = _linear(monkeypatch, coder, coder.LinearTaskState(task_id="LIN-1"))
    attempts = coder.MAX_SUBTASK_RETRIES
    monkeypatch.setattr(
        coder.RecoveryManager, "get_attempt_count", lambda self, sid: attempts
    )
    monkeypatch.setattr(coder, "post_session_processing", AsyncMock(return_value=False))
    sessions(("continue", "tried", {}))

    # Stuck is blocked, and blocked counts as done: the build goes on to review.
    await coder.run_autonomous_agent(project, spec, "test-model", max_iterations=1)

    assert calls == [f"stuck 1.1 after {attempts}"]
    assert _status_of(spec, "1.1") == "blocked"
    out = capsys.readouterr().out
    assert f"Previous attempts: {attempts}" in out
    assert f"Subtask 1.1 marked as STUCK after {attempts} attempts" in out
    assert "Linear notified of stuck subtask" in out


def _audits(monkeypatch, coder):
    decisions: list[dict] = []
    events: list[dict] = []
    monkeypatch.setattr(coder, "audit_decision", lambda *a, **kw: decisions.append(kw))
    monkeypatch.setattr(coder, "audit_event", lambda *a, **kw: events.append(kw))
    return decisions, events


@pytest.mark.asyncio
async def test_a_router_override_replaces_the_model_and_says_why(loop, monkeypatch):
    coder, project, spec, sessions, _ = loop
    _write_plan(spec, _subtask("1.1", "completed"))
    sessions()
    decisions, _ = _audits(monkeypatch, coder)
    monkeypatch.setattr(
        coder,
        "apply_router_override",
        lambda model, **kw: (
            "small-model",
            {"estimated_cost_usd": 0.01, "reason": "simple"},
        ),
    )

    await coder.run_autonomous_agent(project, spec, "big-model", max_iterations=2)

    [decision] = decisions
    assert (decision["chosen"], decision["rejected"]) == ("small-model", ("big-model",))
    assert "big-model → small-model" in decision["rationale"]


@pytest.mark.asyncio
async def test_a_cheaper_model_is_suggested_but_the_choice_kept(loop, monkeypatch):
    coder, project, spec, sessions, _ = loop
    _write_plan(spec, _subtask("1.1", "completed"))
    sessions()
    decisions, _ = _audits(monkeypatch, coder)
    monkeypatch.setattr(
        coder, "apply_router_override", lambda model, **kw: (model, None)
    )
    monkeypatch.setattr(
        coder,
        "suggest_routed_model",
        lambda **kw: {
            "model": "small-model",
            "estimated_cost_usd": 0.01,
            "reason": "simple",
        },
    )

    await coder.run_autonomous_agent(project, spec, "big-model", max_iterations=2)

    [decision] = decisions
    assert (decision["chosen"], decision["rejected"]) == ("big-model", ("small-model",))
    assert "user choice big-model kept" in decision["rationale"]


@pytest.mark.asyncio
async def test_a_failing_router_and_domain_lookup_cost_the_build_nothing(
    loop, monkeypatch
):
    coder, project, spec, sessions, _ = loop
    _write_plan(spec, _subtask("1.1", "completed"))
    prompts = sessions()

    def broken(*a, **kw):
        raise RuntimeError("router store unreadable")

    monkeypatch.setattr(coder, "apply_router_override", broken)
    monkeypatch.setattr(coder, "load_domain_addendum", broken)

    await coder.run_autonomous_agent(project, spec, "big-model", max_iterations=2)

    assert prompts == []


@pytest.mark.asyncio
async def test_a_domain_addendum_and_the_context_optimizer_are_recorded(
    loop, monkeypatch
):
    coder, project, spec, sessions, _ = loop
    _write_plan(spec, _subtask("1.1", "completed"))
    sessions()
    _, events = _audits(monkeypatch, coder)
    monkeypatch.setattr(
        coder, "load_domain_addendum", lambda spec, role: "Use IFRS 17."
    )
    monkeypatch.setattr(coder, "cognitive_context_enabled", lambda: True)

    await coder.run_autonomous_agent(project, spec, "test-model", max_iterations=2)

    actors = {event["actor"]: event for event in events}
    assert actors["domain_agents"]["payload"] == {"addendum_chars": 12}
    assert actors["cognitive_context"]["kind"] == "system_event"


class _Stream:
    def __init__(self, *, start_fails=False, end_fails=False):
        self.start_fails = start_fails
        self.end_fails = end_fails
        self.started: list[dict] = []
        self.responses: list[str] = []
        self.ended = 0

    async def start_session(self, info):
        if self.start_fails:
            raise ConnectionError("stream server down")
        self.started.append(info)

    async def emit_agent_response(self, text):
        self.responses.append(text)

    def __getattr__(self, name):
        # The other events (thinking, tool calls…) are not what these tests read.
        async def ignored(*_args, **_kwargs):
            return None

        return ignored

    async def end_session(self):
        self.ended += 1
        if self.end_fails:
            raise ConnectionError("stream server gone")


def _complete_saying(spec: Path, sid: str, response: str):
    def done():
        _complete(spec, sid)()
        return "continue", response, {}

    return done


def _streaming(monkeypatch, coder, stream):
    monkeypatch.setattr(coder, "STREAMING_AVAILABLE", True)
    monkeypatch.setattr(
        coder, "create_streaming_wrapper", lambda sid, enable_recording: stream
    )


@pytest.mark.asyncio
async def test_a_streamed_build_sends_each_response_and_ends_its_session(
    loop, monkeypatch, capsys
):
    coder, project, spec, sessions, _ = loop
    _write_plan(spec, _subtask("1.1"), _subtask("1.2"))
    stream = _Stream()
    _streaming(monkeypatch, coder, stream)
    sessions(_complete_saying(spec, "1.1", "x" * 600), _complete(spec, "1.2"))

    await coder.run_autonomous_agent(
        project, spec, "test-model", max_iterations=3, streaming_session_id="s-1"
    )

    assert stream.started[0]["session_id"] == "s-1"
    assert stream.responses[0] == "x" * 500
    assert stream.ended == 1
    assert "Streaming session ended: s-1" in capsys.readouterr().out


@pytest.mark.asyncio
async def test_a_stream_that_cannot_start_leaves_the_build_unstreamed(
    loop, monkeypatch, caplog
):
    coder, project, spec, sessions, _ = loop
    _write_plan(spec, _subtask("1.1"))
    stream = _Stream(start_fails=True)
    _streaming(monkeypatch, coder, stream)
    sessions(_complete_saying(spec, "1.1", "done"), _complete(spec, "1.1"))

    with caplog.at_level(logging.WARNING, logger=coder.logger.name):
        await coder.run_autonomous_agent(
            project, spec, "test-model", max_iterations=3, streaming_session_id="s-1"
        )

    assert stream.responses == [] and stream.ended == 0
    assert "Failed to start streaming session: stream server down" in caplog.text


@pytest.mark.asyncio
async def test_a_stream_that_cannot_end_is_only_logged(loop, monkeypatch, caplog):
    coder, project, spec, sessions, _ = loop
    _write_plan(spec, _subtask("1.1"))
    _streaming(monkeypatch, coder, _Stream(end_fails=True))
    sessions(_complete(spec, "1.1"))

    with caplog.at_level(logging.WARNING, logger=coder.logger.name):
        await coder.run_autonomous_agent(
            project, spec, "test-model", max_iterations=3, streaming_session_id="s-1"
        )

    assert "Failed to end streaming session: stream server gone" in caplog.text


@pytest.mark.asyncio
async def test_a_halted_build_still_ends_its_stream(loop, monkeypatch, caplog):
    coder, project, spec, sessions, _ = loop
    _write_plan(spec, _subtask("1.1"))
    stream = _Stream(end_fails=True)
    _streaming(monkeypatch, coder, stream)
    sessions(("continue", "", {}))

    with caplog.at_level(logging.WARNING, logger=coder.logger.name):
        with pytest.raises(BuildHalted, match="Iteration limit reached"):
            await coder.run_autonomous_agent(
                project,
                spec,
                "test-model",
                max_iterations=1,
                streaming_session_id="s-1",
            )

    assert stream.ended == 1
    assert "Failed to end streaming session: stream server gone" in caplog.text


@pytest.mark.asyncio
async def test_a_blocked_manual_check_is_found_and_left_for_review(loop, capsys):
    coder, project, spec, sessions, _ = loop
    _write_waiting_phase(spec, _subtask("2.1", verification={"type": "manual"}))
    prompts = sessions()

    await coder.run_autonomous_agent(project, spec, "test-model", max_iterations=3)

    assert prompts == []
    out = capsys.readouterr().out
    assert "Found manual verification subtask: 2.1 (status=pending)" in out
    assert _status_in_plan(spec, "2.1") == "completed"


@pytest.mark.asyncio
async def test_work_no_phase_can_reach_halts_the_build(loop, capsys):
    coder, project, spec, sessions, _ = loop
    _write_waiting_phase(spec, _subtask("2.1"))
    sessions()

    with pytest.raises(BuildHalted, match="No runnable subtasks remain"):
        await coder.run_autonomous_agent(project, spec, "test-model", max_iterations=3)

    assert "No pending subtasks found" in capsys.readouterr().out


@pytest.mark.asyncio
async def test_an_unreadable_plan_is_said_before_the_build_halts(
    loop, monkeypatch, capsys
):
    coder, project, spec, sessions, _ = loop
    _write_waiting_phase(spec, _subtask("2.1"))
    sessions()
    monkeypatch.setattr(coder, "load_implementation_plan", lambda spec_dir: None)

    with pytest.raises(BuildHalted):
        await coder.run_autonomous_agent(project, spec, "test-model", max_iterations=3)

    assert "Could not load implementation plan" in capsys.readouterr().out


@pytest.mark.asyncio
async def test_a_plan_slow_to_appear_is_waited_for(loop, monkeypatch, capsys):
    coder, project, spec, sessions, _ = loop
    planned = []
    real_next = coder.get_next_subtask
    # One miss for the planner's own end-of-session look, one for the loop's.
    misses = iter([None, None])

    def next_subtask(spec_dir):
        if planned and next(misses, True) is None:
            return None
        return real_next(spec_dir)

    def plan():
        planned.append(True)
        return _plan_written(spec)()

    monkeypatch.setattr(coder, "get_next_subtask", next_subtask)
    prompts = sessions(plan, _complete(spec, "1.1"))

    await coder.run_autonomous_agent(project, spec, "test-model", max_iterations=4)

    out = capsys.readouterr().out
    assert "Waiting for implementation plan to be ready..." in out
    assert "Found subtask 1.1 after 2s delay" in out
    assert len(prompts) == 2 and "1.1" in prompts[1]


@pytest.mark.asyncio
async def test_a_plan_that_never_appears_ends_the_loop(loop, monkeypatch, capsys):
    coder, project, spec, sessions, _ = loop
    planned = []
    real_next = coder.get_next_subtask
    monkeypatch.setattr(
        coder,
        "get_next_subtask",
        lambda spec_dir: None if planned else real_next(spec_dir),
    )

    def plan():
        planned.append(True)
        return _plan_written(spec)()

    sessions(plan)

    with pytest.raises(BuildHalted):
        await coder.run_autonomous_agent(project, spec, "test-model", max_iterations=4)

    out = capsys.readouterr().out
    assert "Retry 3/3: No subtask found yet..." in out


@pytest.mark.asyncio
async def test_a_local_model_that_only_narrates_halts_the_phase(loop, monkeypatch):
    coder, project, spec, sessions, _ = loop
    import services.rate_limit_shield as shield

    _write_plan(spec, _subtask("1.1"))
    sessions(("continue", "I would edit main.py like this...", {}))
    monkeypatch.setattr(shield, "handle_local_model_no_tools", lambda *a: True)

    with pytest.raises(BuildHalted) as halted:
        await coder.run_autonomous_agent(project, spec, "qwen-small", max_iterations=3)

    assert halted.value.phase == "coding"
    assert "décrit le travail au lieu d'appeler les outils" in str(halted.value)


@pytest.mark.asyncio
async def test_planning_pruned_by_the_effort_runs_when_there_is_no_plan(
    loop, monkeypatch, capsys
):
    coder, project, spec, sessions, _ = loop
    import workflows.runner as runner

    monkeypatch.setattr(
        runner,
        "builtin_plan",
        lambda profile: runner.BuiltinPlan(
            planning_runs=False, coding_dispatch="inline", effort="low"
        ),
    )
    prompts = sessions(_plan_written(spec), _complete(spec, "1.1"))

    await coder.run_autonomous_agent(
        project, spec, "test-model", max_iterations=4, profile=object()
    )

    assert len(prompts) == 2
    assert "Planning was pruned by the effort profile" in capsys.readouterr().out


@pytest.mark.asyncio
async def test_a_workflow_plan_that_cannot_be_read_falls_back_to_defaults(
    loop, monkeypatch
):
    coder, project, spec, sessions, _ = loop
    import workflows.runner as runner

    def unreadable(profile):
        raise ValueError("workflow.yaml is not a mapping")

    monkeypatch.setattr(runner, "builtin_plan", unreadable)
    _write_plan(spec, _subtask("1.1"))
    prompts = sessions(_complete(spec, "1.1"))

    await coder.run_autonomous_agent(
        project, spec, "test-model", max_iterations=3, profile=object()
    )

    assert len(prompts) == 1
    assert _status_of(spec, "1.1") == "completed"


@pytest.mark.asyncio
async def test_a_broken_hot_swap_marker_leaves_the_session_as_it_was(loop, monkeypatch):
    coder, project, spec, sessions, _ = loop
    import agents.hot_swap as hot_swap

    def unreadable(spec_dir, phase):
        raise ValueError("hot_swap.json is corrupt")

    monkeypatch.setattr(hot_swap, "consume_hot_swap_for_phase", unreadable)
    _write_plan(spec, _subtask("1.1"))
    prompts = sessions(_complete(spec, "1.1"))

    await coder.run_autonomous_agent(project, spec, "test-model", max_iterations=3)

    assert len(prompts) == 1


@pytest.mark.asyncio
async def test_a_hot_swap_asked_before_the_session_is_applied_and_logged(loop):
    from agents.hot_swap import write_hot_swap_marker

    coder, project, spec, sessions, _ = loop
    _write_plan(spec, _subtask("1.1"))
    assert write_hot_swap_marker(spec, "coding", model="claude-haiku-test")
    prompts = sessions(_complete(spec, "1.1"))

    await coder.run_autonomous_agent(project, spec, "test-model", max_iterations=3)

    assert len(prompts) == 1
    metadata = json.loads((spec / "task_metadata.json").read_text(encoding="utf-8"))
    assert "claude-haiku-test" in json.dumps(metadata)
    logs = (spec / "task_logs.json").read_text(encoding="utf-8")
    assert "claude-haiku-test" in logs


@pytest.mark.asyncio
async def test_a_complete_build_whose_done_event_fails_still_ends(
    loop, monkeypatch, caplog
):
    import logging

    coder, project, spec, sessions, _ = loop
    _write_plan(spec, _subtask("1.1", "completed"))
    prompts = sessions()

    def unwritable(_spec_dir):
        raise OSError("event pipe closed")

    monkeypatch.setattr(coder.TaskEventEmitter, "from_spec_dir", unwritable)
    with caplog.at_level(logging.DEBUG, logger=coder.logger.name):
        await coder.run_autonomous_agent(project, spec, "test-model", max_iterations=3)

    assert prompts == []
    assert "Failed to emit ALL_SUBTASKS_DONE event" in caplog.text


@pytest.mark.asyncio
async def test_without_a_task_log_the_reset_notice_is_printed(
    loop, monkeypatch, capsys
):
    from context_mgmt.reset_limit import MAX_CONSECUTIVE_RESETS

    coder, project, spec, sessions, _ = loop
    monkeypatch.setattr(coder, "get_task_logger", lambda _spec: None)
    _write_plan(spec, _subtask("1.1"))
    reset = ("context_reset", "", {"context_reset": True, "action": "clear"})
    sessions(*[reset] * MAX_CONSECUTIVE_RESETS, _complete(spec, "1.1"))

    await coder.run_autonomous_agent(
        project, spec, "test-model", max_iterations=MAX_CONSECUTIVE_RESETS + 2
    )

    assert _status_of(spec, "1.1") == "completed"
    assert "automatic compact/clear is off" in capsys.readouterr().out
