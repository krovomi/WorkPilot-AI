"""The context guard's edges: sizes, boundaries, mid-turn native compaction, failures it absorbs."""

from __future__ import annotations

import asyncio
import json
import sys
import types
from pathlib import Path

import pytest
from context_mgmt import guard as guard_module
from context_mgmt.decide import Decision
from context_mgmt.guard import ContextGuard, _entry_chars, _tool_output_ratio
from context_mgmt.marker import write_context_action
from context_mgmt.policy import _cache


def _fails(*args, **kwargs):
    raise RuntimeError("down")


class _Emitter:
    def __init__(self, fail: bool = False):
        self.fail, self.events = fail, []

    def emit(self, kind, payload):
        if self.fail:
            raise RuntimeError("pipe closed")
        self.events.append((kind, payload))


@pytest.fixture
def spec(tmp_path: Path) -> Path:
    _cache.clear()
    folder = tmp_path / "spec"
    folder.mkdir()
    (folder / "task_metadata.json").write_text(
        json.dumps({"contextPolicy": {"mode": "auto"}}), encoding="utf-8"
    )
    return folder


def _guard(
    spec: Path, emitter=None, client=None, phase="coding", subtask="1.1"
) -> ContextGuard:
    return ContextGuard(
        spec_dir=spec,
        project_dir=spec,
        phase=phase,
        subtask_id=subtask,
        client=client or types.SimpleNamespace(),
        provider="ollama",
        model="llama3",
        emitter=emitter,
    )


def test_tool_inputs_count_and_tool_results_make_the_ratio():
    entries = [
        {"content": [{"type": "tool_use", "tool_input": {"path": "a.py"}}]},
        {
            "content": [
                {"type": "tool_result", "result_content": "x" * 30},
                {"type": "text", "text": "y" * 10},
            ]
        },
    ]
    assert _entry_chars(entries[0]) == len(json.dumps({"path": "a.py"}))
    assert _tool_output_ratio(entries) == 0.75


def test_a_state_file_that_is_not_a_record_or_cannot_be_written(spec, monkeypatch):
    guard = _guard(spec)
    state = spec / "context" / "state.json"
    state.parent.mkdir()
    state.write_text("[1]", encoding="utf-8")
    guard._record_action("compact")
    assert json.loads(state.read_text(encoding="utf-8")) == {"compactions": {"1.1": 1}}
    monkeypatch.setattr(Path, "write_text", _fails_os)
    guard._record_action("compact")  # lost count: at most one extra compaction
    assert guard._compactions() == 1


def _fails_os(*args, **kwargs):
    raise PermissionError("locked")


def test_the_gauge_is_a_mirror_that_never_breaks_the_session(spec, monkeypatch):
    _guard(spec).emit_usage(force=True)  # no emitter: nothing to do
    monkeypatch.setitem(
        sys.modules, "task_logger", types.SimpleNamespace(get_task_logger=_fails)
    )
    guard = _guard(spec, emitter=_Emitter(fail=True))
    guard.emit_usage(force=True)
    guard._emit_applied(Decision("clear", "auto", "full"), 80.0, 10.0)


def test_the_task_log_tells_a_new_thread(spec, monkeypatch):
    logged = []
    logger = types.SimpleNamespace(log_info=logged.append)
    monkeypatch.setitem(
        sys.modules,
        "task_logger",
        types.SimpleNamespace(get_task_logger=lambda spec_dir: logger),
    )
    _guard(spec)._emit_applied(Decision("clear", "auto", "full"), 80.0, None)
    assert logged == ["🧠 New thread (auto) at 80% — full"]


@pytest.mark.parametrize(
    ("entries", "boundary"),
    [
        ([{"phase": "planning"}], True),
        ([{"phase": "coding", "subtask_id": "1.0"}], True),
        ([{"phase": "coding", "subtask_id": "1.1"}], False),
        ([{"role": "user"}], False),
    ],
)
def test_a_task_boundary_is_another_phase_or_subtask(spec, entries, boundary):
    assert _guard(spec)._is_task_boundary(entries) is boundary


def test_a_native_compaction_mid_turn_is_reported(spec):
    emitter = _Emitter()
    guard = _guard(spec, emitter=emitter)
    guard.observe(
        types.SimpleNamespace(
            content=[], raw=types.SimpleNamespace(subtype="compact_boundary")
        )
    )
    applied = [p for kind, p in emitter.events if kind == "CONTEXT_ACTION_APPLIED"]
    assert (
        applied[0]["reason"] == "native compaction" and applied[0]["afterPct"] is None
    )


def _conversation_log(monkeypatch, replay: list) -> list:
    compacted = []
    module = types.ModuleType("core.conversation_log")
    module.read_log = lambda spec_dir, provider, model: replay
    module.replace_with_summary = lambda spec_dir, provider, model, **kw: (
        compacted.append(kw["summary"]) or True
    )
    module.archive_all_logs = lambda spec_dir, tag: 0
    monkeypatch.setitem(sys.modules, "core.conversation_log", module)
    return compacted


def test_a_requested_compaction_before_the_replay_uses_the_summary(spec, monkeypatch):
    kept = [
        {
            "role": "assistant",
            "phase": "coding",
            "content": [{"type": "text", "text": "kept"}],
        }
    ]
    compacted = _conversation_log(monkeypatch, kept)

    async def summary(entries, **kwargs):
        return "SUMMARY"

    monkeypatch.setattr(guard_module, "summarize_conversation", summary)
    write_context_action(spec, "compact")
    entries = [
        {
            "role": "user",
            "phase": "coding",
            "subtask_id": "1.1",
            "content": [{"type": "text", "text": "x"}],
        }
    ]
    assert asyncio.run(_guard(spec).pre_session(entries, "go on")) == kept
    assert compacted == ["SUMMARY"]


def test_a_log_that_cannot_be_read_replays_nothing(spec, monkeypatch):
    module = types.ModuleType("core.conversation_log")
    module.read_log = _fails
    monkeypatch.setitem(sys.modules, "core.conversation_log", module)
    guard = _guard(spec)
    assert guard._own_entries() == [] and guard._pending_handoff_text() == ""
