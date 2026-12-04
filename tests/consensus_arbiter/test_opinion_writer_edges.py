"""Opinion writer edges: odd confidences and issues, a failed write, git missing or slow."""

from __future__ import annotations

import subprocess
import sys
import types
from pathlib import Path

from consensus_arbiter import opinion_writer as writer


def test_a_confidence_that_is_not_a_number_is_the_middle():
    assert writer._normalize_opinion({"confidence": "very"})["confidence"] == 0.5


def test_a_write_that_fails_returns_nothing(tmp_path, monkeypatch):
    def broken(path, content):
        raise OSError("read-only")

    monkeypatch.setattr(writer, "_atomic_write", broken)
    assert writer.write_opinions(tmp_path, "qa-reviewer", []) is None


def test_a_rejection_reads_only_issues_that_are_records():
    issues = [
        "loose text",
        {"title": "vague"},
        {"title": "null check", "location": "src/a.py:3"},
    ]
    (opinion,) = writer.build_qa_reviewer_opinions("rejected", ["src/a.py"], issues)
    assert (
        opinion["affected_files"] == ["src/a.py"]
        and opinion["recommendation"] == "Fix required: null check"
    )


def test_a_slow_git_diff_is_no_change(tmp_path, monkeypatch):
    monkeypatch.setattr(writer, "_detect_base_branch", lambda spec, project: "develop")

    def slow(*args, **kwargs):
        raise subprocess.TimeoutExpired("git", 10)

    monkeypatch.setattr(writer.subprocess, "run", slow)
    assert writer.get_task_changed_files(tmp_path, tmp_path) == []


def _without_shared_detection(monkeypatch) -> None:
    module = types.ModuleType("foundation.base_branch")

    def detect(spec_dir, project_dir):
        raise RuntimeError("no spec")

    module.detect_base_branch = detect
    monkeypatch.setitem(sys.modules, "foundation.base_branch", module)


def test_the_base_branch_falls_back_to_origin_head_then_main(tmp_path, monkeypatch):
    _without_shared_detection(monkeypatch)
    answers = iter(
        [
            subprocess.CompletedProcess([], 0, "origin/develop\n", ""),
            subprocess.CompletedProcess([], 128, "", "not a repo"),
            FileNotFoundError("git"),
        ]
    )

    def run(*args, **kwargs):
        answer = next(answers)
        if isinstance(answer, BaseException):
            raise answer
        return answer

    monkeypatch.setattr(writer.subprocess, "run", run)
    assert writer._detect_base_branch(tmp_path, Path(tmp_path)) == "develop"
    assert writer._detect_base_branch(tmp_path, tmp_path) == "main"
    assert writer._detect_base_branch(tmp_path, tmp_path) == "main"
