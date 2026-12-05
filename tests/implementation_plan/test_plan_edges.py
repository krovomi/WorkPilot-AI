"""The plan at its edges: a save that fails, statuses read from the subtasks, the progress header that cannot be written."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import implementation_plan.plan as plan_module
import pytest
from implementation_plan.enums import SubtaskStatus, VerificationType
from implementation_plan.phase import Phase
from implementation_plan.plan import ImplementationPlan
from implementation_plan.progress_file import PROGRESS_FILE, write_progress_header
from implementation_plan.subtask import Subtask
from implementation_plan.verification import Verification


def _plan(*statuses: SubtaskStatus, **kwargs) -> ImplementationPlan:
    subtasks = [Subtask(f"s{i}", f"step {i}", status=s) for i, s in enumerate(statuses)]
    return ImplementationPlan(
        feature="Export", phases=[Phase(1, "Build", subtasks=subtasks)], **kwargs
    )


# -- the plan -------------------------------------------------------------------------


def test_a_save_that_fails_leaves_the_plan_as_it_was(tmp_path: Path, monkeypatch):
    plan = _plan(SubtaskStatus.COMPLETED, qa_signoff={"status": "approved"})
    assert plan.to_dict()["qa_signoff"] == {"status": "approved"}
    before = plan.to_dict()

    def refuse(*_args, **_kwargs):
        raise OSError("disk full")

    monkeypatch.setattr(plan_module, "write_json_atomic", refuse)
    with pytest.raises(OSError):
        asyncio.run(plan.async_save(tmp_path / "plan.json"))
    assert plan.to_dict() == before and plan.status is None


@pytest.mark.parametrize(
    ("statuses", "signoff", "expected"),
    [
        ((), None, ("backlog", "pending")),
        (
            (SubtaskStatus.COMPLETED,),
            {"status": "approved"},
            ("human_review", "review"),
        ),
        ((SubtaskStatus.COMPLETED,), None, ("ai_review", "review")),
        (
            (SubtaskStatus.FAILED, SubtaskStatus.PENDING),
            None,
            ("in_progress", "in_progress"),
        ),
        ((SubtaskStatus.PENDING,), None, ("backlog", "pending")),
    ],
)
def test_the_status_follows_the_subtasks(statuses, signoff, expected):
    plan = _plan(*statuses, qa_signoff=signoff)
    plan.update_status_from_subtasks()
    assert (plan.status, plan.planStatus) == expected


def test_a_plan_waiting_for_approval_or_already_placed_keeps_its_status():
    waiting = _plan(SubtaskStatus.PENDING, status="human_review", planStatus="review")
    waiting.update_status_from_subtasks()
    assert (waiting.status, waiting.planStatus) == ("human_review", "review")

    empty = ImplementationPlan(
        feature="x", status="in_progress", planStatus="in_progress"
    )
    empty.update_status_from_subtasks()
    assert (empty.status, empty.planStatus) == ("in_progress", "in_progress")


def test_the_summary_names_the_failed_subtasks():
    summary = _plan(SubtaskStatus.FAILED, SubtaskStatus.COMPLETED).get_status_summary()
    assert "Failed: 1 subtasks need attention" in summary
    done = _plan(SubtaskStatus.COMPLETED).get_status_summary()
    assert "Status: COMPLETE" in done


# -- subtasks and phases ----------------------------------------------------------------


def test_a_subtask_keeps_every_field_it_was_given():
    subtask = Subtask(
        "s1",
        "Add the export",
        service="backend",
        all_services=True,
        files_to_modify=["a.py"],
        files_to_create=["b.py"],
        patterns_from=["c.py"],
        estimated_lines=40,
        verification=Verification(type=VerificationType.COMMAND, run="pytest"),
        expected_output="a decision",
        actual_output="done",
        started_at="t0",
        completed_at="t1",
        session_id=0,
        critique_result={"ok": True},
    )
    data = subtask.to_dict()
    assert Subtask.from_dict(data).to_dict() == data
    assert data["session_id"] == 0 and data["all_services"] is True


@pytest.mark.parametrize("lines", [0, -3, True, "12", 2.5])
def test_lines_the_planner_cannot_count_are_dropped(lines):
    data = {"id": "s", "description": "d", "estimated_lines": lines}
    assert Subtask.from_dict(data).estimated_lines is None


def test_a_failed_subtask_says_why():
    subtask = Subtask("s", "d", completed_at="t")
    subtask.fail("tests red")
    assert subtask.actual_output == "FAILED: tests red" and subtask.completed_at is None
    quiet = Subtask("q", "d")
    quiet.fail()
    assert quiet.actual_output is None
    quiet.complete()
    assert quiet.status is SubtaskStatus.COMPLETED and quiet.actual_output is None


def test_a_phase_takes_chunks_and_keeps_its_slice():
    phase = Phase(2, "UI", slice="frontend")
    phase.chunks = [Subtask("s", "d")]
    assert phase.subtasks[0].id == "s"
    assert phase.to_dict()["slice"] == "frontend"


# -- the progress header ----------------------------------------------------------------


@pytest.mark.parametrize("content", ["{broken", '["a list"]', None])
def test_a_plan_that_does_not_read_writes_no_header(tmp_path: Path, content):
    if content is not None:
        (tmp_path / "implementation_plan.json").write_text(content, encoding="utf-8")
    assert write_progress_header(tmp_path) is False
    assert not (tmp_path / PROGRESS_FILE).exists()


def test_a_header_that_cannot_be_written_is_reported(tmp_path: Path, monkeypatch):
    (tmp_path / "implementation_plan.json").write_text(
        json.dumps({"feature": "Export", "phases": []}), encoding="utf-8"
    )
    write_text = Path.write_text

    def refuse(self, *args, **kwargs):
        if self.name == PROGRESS_FILE:
            raise OSError("read-only")
        return write_text(self, *args, **kwargs)

    monkeypatch.setattr(Path, "write_text", refuse)
    assert write_progress_header(tmp_path) is False
