"""Setting up a project's .workpilot folder: the .gitignore it needs, committed when git can, the old folder moved."""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

import init
import pytest
from init import (
    AUTO_CLAUDE_GITIGNORE_ENTRIES,
    _commit_gitignore,
    _is_git_repo,
    _migrate_legacy_auto_claude_dir,
    ensure_all_gitignore_entries,
    ensure_gitignore_entry,
    init_workpilot_dir,
)


@pytest.fixture(autouse=True)
def _no_hook_git_env(monkeypatch):
    for name in list(os.environ):
        if name.startswith("GIT_"):
            monkeypatch.delenv(name)


def _git(root: Path, *args: str) -> str:
    return subprocess.run(
        ["git", *args], cwd=root, check=True, capture_output=True, text=True
    ).stdout


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    _git(tmp_path, "init", "-q")
    _git(tmp_path, "config", "user.name", "Ana")
    _git(tmp_path, "config", "user.email", "ana@example.test")
    _git(tmp_path, "config", "commit.gpgsign", "false")
    return tmp_path


def test_one_entry_is_added_once_after_the_last_line(tmp_path: Path):
    assert ensure_gitignore_entry(tmp_path) is True
    assert (tmp_path / ".gitignore").read_text(encoding="utf-8") == (
        "# WorkPilot AI data directory\n.workpilot/\n"
    )
    other = tmp_path / "other"
    other.mkdir()
    (other / ".gitignore").write_text("node_modules", encoding="utf-8")
    assert ensure_gitignore_entry(other, ".workpilot") is True
    assert ensure_gitignore_entry(other, ".workpilot/") is False
    assert (other / ".gitignore").read_text(encoding="utf-8") == (
        "node_modules\n\n# WorkPilot AI data directory\n.workpilot\n"
    )


def test_every_entry_is_added_and_committed_in_a_repository(repo: Path):
    (repo / ".gitignore").write_text(".workpilot\nlogs/security", encoding="utf-8")
    added = ensure_all_gitignore_entries(repo, auto_commit=True)
    assert ".workpilot/" not in added and "logs/security/" not in added
    assert len(added) == len(AUTO_CLAUDE_GITIGNORE_ENTRIES) - 2
    assert "chore: add workpilot entries" in _git(repo, "log", "--format=%s")
    assert ensure_all_gitignore_entries(repo, auto_commit=True) == []
    # Nothing left to commit still counts as committed.
    assert _commit_gitignore(repo) is True


def test_outside_a_repository_or_without_git_nothing_is_committed(
    tmp_path: Path, monkeypatch
):
    monkeypatch.setenv("GIT_CEILING_DIRECTORIES", str(tmp_path.parent))
    assert _is_git_repo(tmp_path) is False
    assert len(ensure_all_gitignore_entries(tmp_path, auto_commit=True)) == len(
        AUTO_CLAUDE_GITIGNORE_ENTRIES
    )
    monkeypatch.setattr(init, "get_git_executable", lambda: str(tmp_path / "no-git"))
    assert _is_git_repo(tmp_path) is False


def test_a_gitignore_git_refuses_to_stage_or_commit_is_not_committed(
    repo: Path, monkeypatch
):
    (repo / ".gitignore").write_text("x\n", encoding="utf-8")
    real = subprocess.run

    def refusing(step: str):
        def run(args, **kwargs):
            if args[1] == step:
                return subprocess.CompletedProcess(args, 1, "", "refused")
            return real(args, **kwargs)

        return run

    monkeypatch.setattr(init.subprocess, "run", refusing("add"))
    assert _commit_gitignore(repo) is False
    monkeypatch.setattr(init.subprocess, "run", refusing("commit"))
    assert _commit_gitignore(repo) is False

    def broken(args, **kwargs):
        if args[1] == "add":
            raise OSError("disk gone")
        return real(args, **kwargs)

    monkeypatch.setattr(init.subprocess, "run", broken)
    assert _commit_gitignore(repo) is False


def test_the_old_folder_is_moved_once(tmp_path: Path, monkeypatch):
    (tmp_path / ".auto-claude" / "specs").mkdir(parents=True)
    assert _migrate_legacy_auto_claude_dir(tmp_path) is True
    assert (tmp_path / ".workpilot" / "specs").is_dir()
    assert _migrate_legacy_auto_claude_dir(tmp_path) is False

    other = tmp_path / "other"
    (other / ".auto-claude").mkdir(parents=True)
    import shutil

    def refuse(*_args):
        raise OSError("busy")

    monkeypatch.setattr(shutil, "move", refuse)
    assert _migrate_legacy_auto_claude_dir(other) is False
    assert (other / ".auto-claude").is_dir()


def test_the_gitignore_is_checked_once_per_folder(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("GIT_CEILING_DIRECTORIES", str(tmp_path.parent))
    folder, updated = init_workpilot_dir(tmp_path)
    assert folder == tmp_path / ".workpilot" and updated is True

    (tmp_path / ".gitignore").unlink()
    _folder, updated = init_workpilot_dir(tmp_path)
    assert updated is True and (folder / ".gitignore_checked").is_file()
    (tmp_path / ".gitignore").unlink()
    _folder, updated = init_workpilot_dir(tmp_path)
    assert updated is False and not (tmp_path / ".gitignore").exists()
