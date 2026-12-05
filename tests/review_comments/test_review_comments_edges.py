"""Review comments when git, the file or the disk does not cooperate."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

import pytest
from foundation import review_comments
from foundation.review_comments import (
    REVIEW_COMMENTS_FILE,
    load_comments,
    mark_addressed,
)

COMMIT = "a" * 40


def _comment(cid: str, **extra) -> dict:
    return {
        "id": cid,
        "path": "app.py",
        "line": 2,
        "excerpt": ["b"],
        "status": "open",
        **extra,
    }


def _spec(tmp_path: Path, payload: object) -> Path:
    spec = tmp_path / "spec"
    spec.mkdir()
    (spec / REVIEW_COMMENTS_FILE).write_text(json.dumps(payload), encoding="utf-8")
    return spec


@pytest.fixture
def git(monkeypatch: pytest.MonkeyPatch):
    """What `git diff` and `git show` answer: (returncode, stdout) or an exception."""
    answers: dict[str, object] = {"diff": (0, ""), "show": (0, "a\nb\nc\n")}

    def run_git(args, **_kwargs):
        answer = answers[args[0]]
        if callable(answer):
            answer = answer(args)
        if isinstance(answer, BaseException):
            raise answer
        code, out = answer
        return subprocess.CompletedProcess(args, code, stdout=out, stderr="")

    monkeypatch.setattr(review_comments, "run_git", run_git)
    return answers


@pytest.mark.parametrize("payload", [{"comments": "nope"}, ["not", "a", "dict"]])
def test_a_file_without_a_comment_list_has_no_comments(tmp_path, payload):
    assert load_comments(_spec(tmp_path, payload)) == []


def test_a_file_that_is_not_json_has_no_comments(tmp_path):
    spec = tmp_path / "spec"
    spec.mkdir()
    (spec / REVIEW_COMMENTS_FILE).write_text("{oops", encoding="utf-8")
    assert load_comments(spec) == []
    assert load_comments(tmp_path) == []


def test_a_diff_that_touches_no_comment_writes_nothing(tmp_path, git):
    spec = _spec(tmp_path, {"comments": [_comment("c1")]})
    before = (spec / REVIEW_COMMENTS_FILE).read_text(encoding="utf-8")
    assert mark_addressed(spec, tmp_path, COMMIT) == 0
    assert (spec / REVIEW_COMMENTS_FILE).read_text(encoding="utf-8") == before


def test_nothing_happens_without_a_commit_to_compare_with(tmp_path, git):
    spec = _spec(tmp_path, {"comments": [_comment("c1")]})
    assert mark_addressed(spec, tmp_path, None) == 0
    assert mark_addressed(spec, tmp_path, "HEAD; rm -rf /") == 0


def test_a_failing_diff_changes_nothing(tmp_path, git):
    git["diff"] = (128, "")
    spec = _spec(tmp_path, {"comments": [_comment("c1")]})
    assert mark_addressed(spec, tmp_path, COMMIT) == 0


def test_a_file_missing_from_the_commit_and_a_comment_without_excerpt(tmp_path, git):
    git["diff"] = (0, "--- a/app.py\n+++ b/app.py\n@@ -2 +2 @@\n-b\n+B\n")
    spec = _spec(
        tmp_path,
        {"comments": [_comment("c1", excerpt=[]), _comment("c2", path="gone.py")]},
    )

    git["show"] = lambda args: (0 if args[1].endswith(":app.py") else 128, "a\nb\nc\n")

    assert mark_addressed(spec, tmp_path, COMMIT) == 1
    statuses = {c["id"]: c["status"] for c in load_comments(spec)}
    assert statuses == {"c1": "stale", "c2": "open"}


def test_git_raising_is_logged_not_raised(tmp_path, git):
    git["diff"] = OSError("git vanished")
    spec = _spec(tmp_path, {"comments": [_comment("c1")]})
    assert mark_addressed(spec, tmp_path, COMMIT) == 0


def test_a_failed_save_leaves_no_temporary_file(tmp_path, monkeypatch):
    spec = tmp_path / "spec"
    spec.mkdir()

    def refuse(_src, _dst):
        raise OSError("disk full")

    monkeypatch.setattr(review_comments.os, "replace", refuse)
    with pytest.raises(OSError, match="disk full"):
        review_comments._save(spec, [_comment("c1")])
    assert list(spec.iterdir()) == []
