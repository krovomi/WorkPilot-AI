"""The virtual reviewer in the cases `test_reviewer.py` and `test_diff.py` skip.

A git that cannot start, a numstat with odd lines and a failing diff, a spec
that cannot be read, a diff too long for the reviewer, a diff summary that
fails, a review that cannot be written, and the two HTTP routes.
"""

from __future__ import annotations

import asyncio

import pytest
from virtual_reviewer import (
    VIRTUAL_REVIEW_FILENAME,
    VIRTUAL_REVIEWER_ENV_VAR,
    compute_review_summary,
    run_virtual_review,
)
from virtual_reviewer import api as vr_api
from virtual_reviewer import diff as vr_diff
from virtual_reviewer.diff import DiffSummary, compute_diff_summary

# ── diff ─────────────────────────────────────────────────────────────────────


def test_a_git_that_cannot_start_is_not_a_repo(tmp_path, monkeypatch) -> None:
    def refuse(*_args, **_kwargs):
        raise OSError("git is not installed")

    monkeypatch.setattr(vr_diff.subprocess, "run", refuse)
    summary = compute_diff_summary(tmp_path, tmp_path)
    assert summary.error == "not a git repo: git is not installed"
    assert summary.to_dict()["error"] == summary.error


def test_odd_numstat_lines_are_skipped_and_a_failed_diff_is_empty(
    tmp_path, monkeypatch
) -> None:
    answers = {
        ("rev-parse", "--is-inside-work-tree"): (0, "true\n", ""),
        ("diff", "HEAD", "--name-only"): (0, "app.py\nlogo.png\n", ""),
        ("diff", "HEAD", "--numstat"): (0, "3\t1\tapp.py\n-\t-\tlogo.png\nnoise\n", ""),
        ("diff", "HEAD"): (128, "", "fatal"),
    }
    monkeypatch.setattr(
        vr_diff, "_git", lambda args, cwd, for_model=False: answers[tuple(args)]
    )
    summary = compute_diff_summary(tmp_path, tmp_path)
    assert summary.files_changed == ["app.py", "logo.png"]
    assert (summary.insertions, summary.deletions) == (3, 1)
    assert summary.diff_excerpt == ""


# ── reviewer ─────────────────────────────────────────────────────────────────


def test_a_spec_that_cannot_be_read_counts_as_empty(tmp_path, monkeypatch) -> None:
    (tmp_path / "spec.md").mkdir()  # a folder where the spec should be
    monkeypatch.setattr(vr_diff, "compute_diff_summary", lambda *a: DiffSummary())
    summary = compute_review_summary(tmp_path, tmp_path)
    assert summary.spec_chars == 0
    assert summary.to_dict()["spec_id"] == tmp_path.name


def test_a_diff_too_long_for_the_reviewer_is_cut_and_marked(tmp_path, monkeypatch):
    monkeypatch.setattr(
        vr_diff,
        "compute_diff_summary",
        lambda *a: DiffSummary(diff_excerpt="x" * 30_000),
    )
    summary = compute_review_summary(tmp_path, tmp_path)
    assert summary.diff_truncated is True
    assert summary.diff_excerpt.endswith("…[truncated by virtual_reviewer cap]…\n")


def test_a_diff_summary_that_fails_is_reported(tmp_path, monkeypatch) -> None:
    def broken(*_args):
        raise RuntimeError("git exploded")

    monkeypatch.setattr(vr_diff, "compute_diff_summary", broken)
    (tmp_path / "spec.md").write_text("# Spec", encoding="utf-8")
    summary = compute_review_summary(tmp_path, tmp_path)
    assert summary.spec_chars == 6
    assert summary.error


def test_a_review_that_cannot_be_written_is_none(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(vr_diff, "compute_diff_summary", lambda *a: DiffSummary())
    (tmp_path / VIRTUAL_REVIEW_FILENAME).mkdir()

    class Client:
        async def invoke(self, prompt: str) -> str:
            return "## Summary\nLooks fine."

    assert asyncio.run(run_virtual_review(Client(), tmp_path, tmp_path)) is None


# ── routes ───────────────────────────────────────────────────────────────────


@pytest.fixture
def dirs(tmp_path, monkeypatch):
    monkeypatch.setattr(vr_diff, "compute_diff_summary", lambda *a: DiffSummary())
    spec = tmp_path / "spec"
    project = tmp_path / "project"
    spec.mkdir()
    project.mkdir()
    return spec, project


def test_the_summary_route_answers_the_inputs(dirs, monkeypatch) -> None:
    spec, project = dirs
    monkeypatch.delenv(VIRTUAL_REVIEWER_ENV_VAR, raising=False)
    answer = vr_api.summary(spec_dir=str(spec), project_dir=str(project))
    assert answer["success"] is True and answer["enabled"] is False
    assert answer["summary"]["spec_id"] == "spec"

    refused = vr_api.summary(spec_dir=str(spec / "gone"), project_dir=str(project))
    assert refused["success"] is False and "gone" not in refused["error"]


def test_the_run_route_writes_the_stub_when_enabled(dirs, monkeypatch) -> None:
    spec, project = dirs
    request = vr_api.RunRequest(spec_dir=str(spec), project_dir=str(project))

    monkeypatch.delenv(VIRTUAL_REVIEWER_ENV_VAR, raising=False)
    disabled = vr_api.run(request)
    assert (
        disabled["success"] is False and VIRTUAL_REVIEWER_ENV_VAR in disabled["error"]
    )

    monkeypatch.setenv(VIRTUAL_REVIEWER_ENV_VAR, "1")
    answer = vr_api.run(request)
    assert answer == {
        "success": True,
        "written_to": str(spec / VIRTUAL_REVIEW_FILENAME),
        "filename": VIRTUAL_REVIEW_FILENAME,
    }

    bad = vr_api.run(vr_api.RunRequest(spec_dir="-x", project_dir=str(project)))
    assert bad["success"] is False


def test_the_run_route_reports_a_failed_write_and_a_crash(dirs, monkeypatch) -> None:
    spec, project = dirs
    monkeypatch.setenv(VIRTUAL_REVIEWER_ENV_VAR, "1")
    request = vr_api.RunRequest(spec_dir=str(spec), project_dir=str(project))

    async def nothing(*_args):
        return None

    monkeypatch.setattr(vr_api, "run_virtual_review", nothing)
    assert vr_api.run(request) == {
        "success": False,
        "error": "virtual_review write failed",
    }

    async def crash(*_args):
        raise RuntimeError("/secret/path")

    monkeypatch.setattr(vr_api, "run_virtual_review", crash)
    answer = vr_api.run(request)
    assert answer["success"] is False and "/secret/path" not in answer["error"]
