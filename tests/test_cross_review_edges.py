"""Cross review edges: findings without substance, git or the disk failing, odd records."""

from __future__ import annotations

import json
from pathlib import Path

from cross_review import review
from cross_review.review import Reviewer, Verdict, parse_verdict

REVIEWER = Reviewer("openai", "gpt-5.5")


def test_findings_that_are_not_records_or_say_nothing_are_dropped():
    text = json.dumps(
        {
            "verdict": "disagree",
            "findings": [
                "loose",
                {"severity": "blocker"},
                {"severity": "blocker", "issue": "x"},
            ],
        }
    )
    verdict = parse_verdict(text)
    assert verdict.verdict == "disagree" and [f["issue"] for f in verdict.findings] == [
        "x"
    ]


def test_git_that_cannot_start_is_a_failure(tmp_path, monkeypatch):
    def missing(*args, **kwargs):
        raise OSError("git")

    monkeypatch.setattr(review.subprocess, "run", missing)
    assert review._git(tmp_path, "status") == (1, "")


def test_a_worktree_git_cannot_stage_has_no_fingerprint(tmp_path, monkeypatch):
    codes = iter([0, 128])
    monkeypatch.setattr(review, "_git", lambda cwd, *args, env=None: (next(codes), ""))
    assert review.tree_fingerprint(tmp_path) is None


def test_a_verdict_that_cannot_be_written_is_not_recorded(tmp_path):
    missing = tmp_path / "gone"
    assert review.write_verdict(missing, Verdict("agree"), REVIEWER, None, None) is None


def test_a_plan_that_is_not_a_record_is_left_alone(tmp_path):
    plan = tmp_path / "implementation_plan.json"
    plan.write_text("[1]", encoding="utf-8")
    assert (
        review.write_verdict(tmp_path, Verdict("agree"), REVIEWER, "t", "claude")[
            "verdict"
        ]
        == "agree"
    )
    assert plan.read_text(encoding="utf-8") == "[1]"


def test_a_plan_that_cannot_be_rewritten_keeps_the_record(tmp_path, monkeypatch):
    (tmp_path / "implementation_plan.json").write_text("{}", encoding="utf-8")
    real_replace = review.os.replace

    def replace(src, dst):
        if Path(dst).name == "implementation_plan.json":
            raise PermissionError("locked")
        real_replace(src, dst)

    monkeypatch.setattr(review.os, "replace", replace)
    review.write_verdict(tmp_path, Verdict("agree"), REVIEWER, "t", "claude")
    assert review.read_verdict(tmp_path)["verdict"] == "agree"
    assert (
        json.loads((tmp_path / "implementation_plan.json").read_text(encoding="utf-8"))
        == {}
    )


def test_a_record_with_an_unknown_verdict_is_none(tmp_path):
    (tmp_path / review.VERDICT_FILE).write_text(
        json.dumps({"verdict": "maybe"}), encoding="utf-8"
    )
    assert review.read_verdict(tmp_path) is None
