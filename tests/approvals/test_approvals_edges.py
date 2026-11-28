"""Approval tiers at the edges: odd conditions, empty sections, git failures."""

from __future__ import annotations

import importlib
from pathlib import Path
from types import SimpleNamespace

import pytest
from approvals.conditions import ConditionError, evaluate, parse_condition
from approvals.facts import build_facts, changed_files
from approvals.load import load_approval_policy
from approvals.model import ChangedFile, PRFacts
from approvals.policy import parse_approvals
from runners import approvals_runner


def _facts(**kw) -> PRFacts:
    base = {"files": (ChangedFile("src/a.py", 1, 1),), "type": "fix", "ci": "green"}
    base.update(kw)
    return PRFacts(**base)


def test_trailing_spaces_end_a_condition():
    assert evaluate(parse_condition("pr/type = fix   "), _facts()) is True


@pytest.mark.parametrize(
    ("text", "message"),
    [
        ("(pr/type = fix ci = green", "is not closed"),
        ("pr/type ( fix", "is not a comparison"),
    ],
)
def test_a_condition_that_does_not_parse_says_where(text, message):
    with pytest.raises(ConditionError, match=message):
        parse_condition(text)


def test_has_on_a_single_value_is_false():
    assert evaluate(parse_condition("pr/type has fix"), _facts()) is False


def test_a_bump_title_on_dependency_files_only_is_a_dependency_change():
    facts = build_facts(
        [ChangedFile("package-lock.json", 3, 3)], title="update packages"
    )

    assert facts.type == "deps"


def test_empty_limits_and_rules_read_as_the_defaults():
    policy = parse_approvals({"approvals": {"limits": None, "rules": None}})

    assert policy.errors == ()
    assert policy.rules == ()
    assert policy.max_files == parse_approvals({"approvals": {}}).max_files


def test_an_empty_policy_file_is_no_section(tmp_path: Path):
    (tmp_path / "workpilot.policy.yaml").write_text("# nothing yet\n", encoding="utf-8")

    policy = load_approval_policy(tmp_path, env={})

    assert policy.errors == () and not policy.declared


def test_a_diff_git_cannot_give_is_no_change_set(tmp_path, monkeypatch):
    answers = {
        "merge-base": SimpleNamespace(returncode=0, stdout="abc123\n"),
        "diff": SimpleNamespace(returncode=128, stdout=""),
    }
    monkeypatch.setattr(
        importlib.import_module("foundation.git_executable"),
        "run_git",
        lambda args, **kw: answers[args[0]],
    )

    assert changed_files(tmp_path, "main") is None


def test_a_worktree_of_another_project_is_refused(tmp_path: Path):
    project, other = tmp_path / "project", tmp_path / "other"
    project.mkdir()
    other.mkdir()

    with pytest.raises(ValueError, match="does not belong to the project"):
        approvals_runner.run(
            [
                "--project-dir",
                str(project),
                "--worktree-dir",
                str(other),
                "--base-branch",
                "main",
            ]
        )
