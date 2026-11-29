"""Task events: the context read from the spec, and an output that refuses them."""

from __future__ import annotations

import builtins
import io
import json

import pytest
from core import task_event
from core.task_event import TaskEventEmitter, load_task_event_context


def test_the_sequence_goes_on_after_the_last_event(tmp_path):
    (tmp_path / "implementation_plan.json").write_text(
        json.dumps({"lastEvent": {"sequence": 4}}), encoding="utf-8"
    )
    (tmp_path / "task_metadata.json").write_text(
        json.dumps({"taskId": "t", "projectId": "p"}), encoding="utf-8"
    )
    context = load_task_event_context(tmp_path)
    assert (context.task_id, context.project_id, context.sequence_start) == (
        "t",
        "p",
        5,
    )


def test_unreadable_metadata_and_plan_start_from_the_folder(tmp_path):
    (tmp_path / "task_metadata.json").write_text("{broken", encoding="utf-8")
    (tmp_path / "implementation_plan.json").write_text("{broken", encoding="utf-8")
    context = load_task_event_context(tmp_path)
    assert (context.task_id, context.sequence_start) == (tmp_path.name, 0)


@pytest.fixture
def refusing_stdout(monkeypatch):
    def refuse(*_a, **_k):
        raise UnicodeEncodeError("cp1252", "→", 0, 1, "cannot encode")

    monkeypatch.setattr(builtins, "print", refuse)


@pytest.mark.parametrize("debug", [False, True])
def test_an_output_that_refuses_the_event_does_not_stop_the_task(
    tmp_path, monkeypatch, refusing_stdout, debug
):
    stderr = io.StringIO()
    monkeypatch.setattr(task_event, "_DEBUG", debug)
    monkeypatch.setattr(task_event.sys, "stderr", stderr)
    emitter = TaskEventEmitter.from_spec_dir(tmp_path)
    emitter.emit("PHASE", {"phase": "coding"})
    assert emitter._sequence == 0
    assert ("emit failed" in stderr.getvalue()) is debug


def test_a_stderr_that_refuses_too_is_silent(tmp_path, monkeypatch, refusing_stdout):
    class Closed:
        def write(self, _text):
            raise OSError("closed")

    monkeypatch.setattr(task_event, "_DEBUG", True)
    monkeypatch.setattr(task_event.sys, "stderr", Closed())
    TaskEventEmitter.from_spec_dir(tmp_path).emit("PHASE")


def test_a_plan_without_a_usable_sequence_starts_at_zero(tmp_path):
    (tmp_path / "implementation_plan.json").write_text(
        json.dumps({"lastEvent": {"sequence": "4"}}), encoding="utf-8"
    )
    assert load_task_event_context(tmp_path).sequence_start == 0
