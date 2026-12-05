"""Requirement links in the cases `test_requirement_links.py` does not play.

A spec that cannot be read, git that cannot run or refuses, plans and session
records with odd shapes, a spec without requirement ids handed to the writer,
a ledger entry that is a link, and a ledger holding links, the task's own
entry or a damaged record.
"""

from __future__ import annotations

import json

import pytest
from foundation.platform import is_windows
from requirement_trace import LEDGER_DIR, earlier_requirements, links, write_links

from tests.test_requirement_links import (
    _record,
    project,  # noqa: F401 - the fixture
)


def test_a_spec_that_cannot_be_read_is_empty(tmp_path) -> None:
    (tmp_path / "spec.md").mkdir()
    assert links._text(tmp_path / "spec.md") == ""


def test_git_that_cannot_run_or_refuses_answers_nothing(tmp_path, monkeypatch):
    assert links._git_lines(tmp_path, "rev-parse", "HEAD") is None  # not a repo

    def broken(*_args, **_kwargs):
        raise OSError("git is not installed")

    monkeypatch.setattr(links, "run_git", broken)
    assert links._git_lines(tmp_path, "ls-files") is None


def test_plan_files_skip_odd_entries_and_number_unnamed_subtasks() -> None:
    plan = {
        "phases": [
            "not a phase",
            {"subtasks": ["not a subtask", {"files_to_modify": ["a.py", 3]}]},
        ]
    }
    assert links._plan_files(plan) == {"phase-2-subtask-2": {"a.py"}}


def test_a_session_record_without_a_subtask_is_ignored(tmp_path) -> None:
    lines = [
        json.dumps({"files": [{"path": "a.py"}], "metadata": {}}),
        _record("s1", "b.py"),
    ]
    (tmp_path / "agent-trace.jsonl").write_text("\n".join(lines) + "\n", "utf-8")
    assert links._session_files([tmp_path]) == {"s1": {"b.py"}}


def test_a_spec_without_requirement_ids_writes_nothing(project) -> None:  # noqa: F811
    root, spec = project
    (spec / "spec.md").write_text("# Orders\n\nNo ids here.\n", encoding="utf-8")
    assert write_links(root, [spec], root) is None
    assert not (root / LEDGER_DIR).exists()


@pytest.mark.skipif(is_windows(), reason="symlinks need privileges on Windows")
def test_a_ledger_entry_that_is_a_link_is_not_written(project, tmp_path):  # noqa: F811
    root, spec = project
    target = tmp_path / "outside.json"
    target.write_text("{}", encoding="utf-8")
    (root / LEDGER_DIR).mkdir(parents=True)
    (root / LEDGER_DIR / "001-orders.json").symlink_to(target)
    assert write_links(root, [spec], root) is None
    assert target.read_text(encoding="utf-8") == "{}"


@pytest.mark.skipif(is_windows(), reason="symlinks need privileges on Windows")
def test_the_ledger_skips_links_its_own_task_and_damaged_records(tmp_path) -> None:
    root = tmp_path / "project"
    ledger = root / LEDGER_DIR
    ledger.mkdir(parents=True)
    record = {"spec": "x", "requirements": [{"id": "FR-1", "files": ["a.py"]}]}
    outside = tmp_path / "outside.json"
    outside.write_text(json.dumps(record), encoding="utf-8")
    (ledger / "001-link.json").symlink_to(outside)
    (ledger / "002-self.json").write_text(json.dumps(record), encoding="utf-8")
    (ledger / "003-broken.json").write_text("{ broken", encoding="utf-8")
    odd = {"requirements": ["not a requirement", {"files": ["a.py"]}]}
    (ledger / "004-odd.json").write_text(json.dumps(odd), encoding="utf-8")

    found = earlier_requirements(root, ["a.py"], exclude_spec="002-self")

    assert found == [
        {"spec": "004-odd", "id": "", "title": "", "files": ["a.py"], "tests": []}
    ]


@pytest.mark.skipif(is_windows(), reason="symlinks need privileges on Windows")
def test_a_workpilot_folder_that_is_a_link_has_no_earlier_work(tmp_path) -> None:
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    root = tmp_path / "project"
    root.mkdir()
    (root / LEDGER_DIR.parent).symlink_to(elsewhere, target_is_directory=True)
    assert earlier_requirements(root, ["a.py"]) == []
    assert earlier_requirements(tmp_path / "nothing", ["a.py"]) == []
