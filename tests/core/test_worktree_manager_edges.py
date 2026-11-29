"""WorktreeManager on its edges, with git answers scripted per command."""

from __future__ import annotations

import os
import subprocess
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from core.worktree import WorktreeError, WorktreeManager


def _done(code: int = 0, out: str = "", err: str = "") -> subprocess.CompletedProcess:
    return subprocess.CompletedProcess([], code, out, err)


class _Git:
    """Answers by the first argument words; records every call."""

    def __init__(self, answers: dict[str, subprocess.CompletedProcess]) -> None:
        self.answers, self.calls = answers, []

    def __call__(self, args, cwd=None, timeout=60):
        self.calls.append(args)
        for words in sorted(self.answers, key=len, reverse=True):
            if " ".join(args).startswith(words):
                return self.answers[words]
        return _done()


@pytest.fixture
def manager(tmp_path, monkeypatch):
    def use(
        answers: dict[str, subprocess.CompletedProcess],
    ) -> tuple[WorktreeManager, _Git]:
        git = _Git(answers)
        mgr = WorktreeManager(tmp_path, base_branch="develop")
        monkeypatch.setattr(mgr, "_run_git", git)
        return mgr, git

    return use


def _worktree(mgr: WorktreeManager, spec: str = "001-x") -> Path:
    path = mgr.get_worktree_path(spec)
    path.mkdir(parents=True)
    return path


# ---------------------------------------------------------------------------
# Is a worktree registered
# ---------------------------------------------------------------------------


def test_a_failing_worktree_list_registers_nothing(tmp_path, manager):
    mgr, _git = manager({"worktree list": _done(1)})
    assert mgr._worktree_is_registered(tmp_path) is False


def test_a_missing_path_is_matched_by_its_name(tmp_path, manager):
    gone = tmp_path / "gone"
    mgr, _git = manager({"worktree list": _done(out=f"worktree {gone.resolve()}\n")})
    assert mgr._worktree_is_registered(gone) is True


def test_a_path_that_cannot_be_compared_falls_back_to_its_name(
    tmp_path, manager, monkeypatch
):
    mgr, _git = manager(
        {"worktree list": _done(out=f"worktree {tmp_path.resolve()}\nworktree\n")}
    )

    def broken(_a, _b):
        raise OSError("stale handle")

    monkeypatch.setattr(os.path, "samefile", broken)
    assert mgr._worktree_is_registered(tmp_path) is True


# ---------------------------------------------------------------------------
# Worktree stats
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "date",
    [
        (datetime.now(UTC) - timedelta(days=3)).isoformat(timespec="seconds"),
        (datetime.now() - timedelta(days=3)).isoformat(timespec="seconds"),
    ],
)
def test_the_last_commit_age_is_read_with_or_without_a_zone(manager, date):
    mgr, _git = manager({"log -1": _done(out=f"{date}\n")})
    _worktree(mgr)
    assert mgr._get_worktree_stats("001-x")["days_since_last_commit"] == 3


def test_an_unreadable_commit_date_leaves_the_age_unknown(manager):
    mgr, _git = manager(
        {
            "log -1": _done(out="last tuesday\n"),
            "diff --numstat": _done(out="3\t1\ta.py\n-\t-\tlogo.png\nnot a row\n"),
        }
    )
    _worktree(mgr)
    stats = mgr._get_worktree_stats("001-x")
    assert stats["days_since_last_commit"] is None
    assert (stats["additions"], stats["deletions"]) == (3, 1)


# ---------------------------------------------------------------------------
# Creating, inspecting, committing
# ---------------------------------------------------------------------------


def test_a_stale_folder_that_cannot_be_removed_stops_creation(manager, monkeypatch):
    import shutil

    mgr, _git = manager(
        {"worktree list": _done(out=""), "rev-parse --verify workpilot": _done(1)}
    )
    _worktree(mgr)
    monkeypatch.setattr(shutil, "rmtree", lambda *_a, **_k: None)
    with pytest.raises(WorktreeError, match="stale worktree directory"):
        mgr.create_worktree("001-x")


def test_a_partial_worktree_folder_is_removed(manager):
    mgr, git = manager({})
    path = _worktree(mgr)
    mgr._cleanup_partial_worktree(path, "workpilot/001-x")
    assert not path.exists()
    assert ["branch", "-D", "workpilot/001-x"] in git.calls


def test_a_status_that_fails_reports_no_changes(manager):
    mgr, _git = manager({"status": _done(1)})
    _worktree(mgr)
    assert mgr._has_uncommitted_changes("001-x") == (False, [])


def test_an_unreadable_commit_count_is_unknown(manager):
    mgr, _git = manager({"rev-list --count": _done(out="many\n")})
    _worktree(mgr)
    assert mgr._count_commits_ahead("001-x", "develop") is None


def test_nothing_to_commit_is_a_success(manager, monkeypatch):
    from core import worktree

    mgr, _git = manager(
        {"commit": _done(1, out="nothing to commit, working tree clean")}
    )
    _worktree(mgr)
    monkeypatch.setattr(worktree, "ensure_artifact_excludes", lambda *_a: [])
    assert mgr.commit_in_worktree("001-x", "msg") is True


def test_staged_blank_lines_are_skipped_when_unstaging(manager, monkeypatch):
    from core import worktree

    staged = "src/a.py\n \n.workpilot/specs/001/spec.md\n"
    mgr, git = manager({"diff --cached": _done(out=staged)})
    monkeypatch.setattr(worktree, "run_git", lambda _args, **_k: _done(out=""))
    mgr._unstage_gitignored_files()
    reset = [c for c in git.calls if c[:1] == ["reset"]]
    assert reset and ".workpilot/specs/001/spec.md" in reset[0]
    assert "src/a.py" not in reset[0]


# ---------------------------------------------------------------------------
# Merging
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("no_commit", [False, True])
def test_a_branch_already_up_to_date_merges_and_is_removed(
    manager, monkeypatch, no_commit, capsys
):
    from core.worktree_common import WorktreeInfo

    mgr, _git = manager({"merge": _done(1, out="Already up to date.")})
    info = WorktreeInfo(
        path=Path("."),
        branch="workpilot/001-x",
        spec_name="001-x",
        base_branch="develop",
    )
    removed = []
    monkeypatch.setattr(mgr, "get_worktree_info", lambda _s: info)
    monkeypatch.setattr(mgr, "strip_build_artifacts", lambda _s: [])
    monkeypatch.setattr(mgr, "_get_current_branch", lambda: "develop")
    monkeypatch.setattr(
        mgr, "remove_worktree", lambda s, delete_branch: removed.append(s)
    )
    assert mgr.merge_worktree("001-x", delete_after=True, no_commit=no_commit) is True
    assert removed == ["001-x"]
    assert ("No changes to stage." in capsys.readouterr().out) is no_commit
