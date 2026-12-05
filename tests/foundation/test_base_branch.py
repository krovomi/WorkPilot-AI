"""Which branch a task starts from: the card, then DEFAULT_BRANCH, then git."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

import pytest
from foundation import base_branch


@pytest.mark.parametrize(
    "name",
    [None, 7, "", "   ", "x" * 256, "---", "feat/ünïcode", "a b", "main\nignore"],
)
def test_names_that_are_not_safe_branch_names(name):
    assert base_branch.validate_branch_name(name) is None


def test_a_good_name_is_trimmed():
    assert base_branch.validate_branch_name("  release/1.6_x  ") == "release/1.6_x"


def _metadata(spec_dir: Path, content: str) -> Path:
    spec_dir.mkdir(parents=True, exist_ok=True)
    (spec_dir / "task_metadata.json").write_text(content, encoding="utf-8")
    return spec_dir


def test_the_card_names_the_branch_and_whether_to_stay_local(tmp_path):
    spec = _metadata(
        tmp_path / "spec", json.dumps({"baseBranch": "develop", "useLocalBranch": True})
    )
    assert base_branch.get_base_branch_from_metadata(spec) == "develop"
    assert base_branch.get_use_local_branch_from_metadata(spec) is True


@pytest.mark.parametrize("content", ["{not json", None])
def test_unreadable_metadata_is_ignored(tmp_path, content):
    spec = tmp_path / "spec"
    if content is None:
        # A directory where the file should be cannot be opened as one.
        (spec / "task_metadata.json").mkdir(parents=True)
    else:
        _metadata(spec, content)
    assert base_branch.get_base_branch_from_metadata(spec) is None
    assert base_branch.get_use_local_branch_from_metadata(spec) is False


def test_no_metadata_at_all(tmp_path):
    assert base_branch.get_base_branch_from_metadata(tmp_path) is None
    assert base_branch.get_use_local_branch_from_metadata(tmp_path) is False


@pytest.fixture
def git(monkeypatch: pytest.MonkeyPatch):
    """Branches git knows; a branch mapped to an exception makes git raise it."""
    known: dict[str, object] = {}
    asked: list[str] = []

    def run(cmd, **_kwargs):
        branch = cmd[-1]
        asked.append(branch)
        answer = known.get(branch)
        if isinstance(answer, BaseException):
            raise answer
        return subprocess.CompletedProcess(
            cmd, 0 if answer else 1, stdout="", stderr=""
        )

    monkeypatch.setattr(base_branch.subprocess, "run", run)
    monkeypatch.delenv("DEFAULT_BRANCH", raising=False)
    return known, asked


def test_the_card_wins_over_everything(tmp_path, git, monkeypatch):
    spec = _metadata(tmp_path / "spec", json.dumps({"baseBranch": "feature/x"}))
    monkeypatch.setenv("DEFAULT_BRANCH", "trunk")
    assert base_branch.detect_base_branch(spec, tmp_path) == "feature/x"
    assert git[1] == []


def test_default_branch_is_used_when_git_has_it(tmp_path, git, monkeypatch):
    known, _asked = git
    known["trunk"] = True
    monkeypatch.setenv("DEFAULT_BRANCH", "trunk")
    assert base_branch.detect_base_branch(tmp_path, tmp_path) == "trunk"


def test_a_slow_git_moves_on_to_the_usual_names(tmp_path, git, monkeypatch):
    known, asked = git
    known["trunk"] = subprocess.TimeoutExpired("git", 3)
    known["main"] = subprocess.TimeoutExpired("git", 3)
    known["develop"] = True
    monkeypatch.setenv("DEFAULT_BRANCH", "trunk")

    assert base_branch.detect_base_branch(tmp_path, tmp_path) == "develop"
    assert asked == ["trunk", "main", "master", "develop"]


@pytest.mark.parametrize("default", [None, "trunk"])
def test_main_when_git_knows_none_of_them(tmp_path, git, monkeypatch, default):
    if default:
        monkeypatch.setenv("DEFAULT_BRANCH", default)
    assert base_branch.detect_base_branch(tmp_path, tmp_path) == "main"
