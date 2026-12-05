"""repair_worktree_changed_files on a real git worktree."""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

import pytest
from core import encoding_repair

FFFD = "�"
BOM = b"\xef\xbb\xbf"


def _git(cwd: Path, *args: str) -> str:
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    return subprocess.run(
        ["git", *args],
        cwd=cwd,
        check=True,
        capture_output=True,
        text=True,
        encoding="utf-8",
        env=env,
    ).stdout


@pytest.fixture
def repo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    for key in [k for k in os.environ if k.startswith("GIT_")]:
        monkeypatch.delenv(key)
    root = tmp_path / "repo"
    root.mkdir()
    _git(root, "init", "-q", "-b", "main")
    _git(root, "config", "user.email", "t@example.com")
    _git(root, "config", "user.name", "Test")
    _git(root, "config", "core.autocrlf", "false")
    (root / "Strings.resx").write_bytes(
        BOM + "<value>Notes de crédit</value>\n".encode()
    )
    (root / "Libellés.resx").write_bytes("<value>Été</value>\n".encode())
    (root / "same.txt").write_bytes(b"plain\n")
    _git(root, "add", ".")
    _git(root, "commit", "-q", "-m", "base")
    _git(root, "checkout", "-q", "-b", "task")
    return root


def test_mangled_accents_are_restored_from_the_base_and_committed(repo: Path):
    # The edit dropped the BOM and mangled the accent, then added a new line.
    (repo / "Strings.resx").write_bytes(
        f"<value>Notes de cr{FFFD}dit</value>\n<value>Nouveau {FFFD}</value>\n".encode()
    )
    (repo / "Libellés.resx").write_bytes(f"<value>{FFFD}t{FFFD}</value>\n".encode())

    result = encoding_repair.repair_worktree_changed_files(repo, "main")

    assert sorted(result["repaired"]) == ["Libellés.resx", "Strings.resx"]
    assert (repo / "Strings.resx").read_bytes() == BOM + (
        f"<value>Notes de crédit</value>\n<value>Nouveau {FFFD}</value>\n".encode()
    )
    assert (repo / "Libellés.resx").read_bytes() == "<value>Été</value>\n".encode()
    assert result["unrepaired"] == {"Strings.resx": [f"<value>Nouveau {FFFD}</value>"]}
    assert "restore non-ASCII" in _git(repo, "log", "-1", "--format=%s")
    assert _git(repo, "status", "--porcelain") == ""


def test_a_file_added_by_the_task_has_nothing_to_restore_from(repo: Path):
    (repo / "new.resx").write_bytes(f"<value>{FFFD}</value>\n".encode())
    _git(repo, "add", "new.resx")

    result = encoding_repair.repair_worktree_changed_files(repo, "main", commit=False)

    assert result["repaired"] == []
    assert result["unrepaired"] == {"new.resx": ["<no base version to restore from>"]}


def test_binary_clean_deleted_and_unreadable_files_are_left_alone(
    repo: Path, monkeypatch: pytest.MonkeyPatch
):
    (repo / "same.txt").write_bytes(b"\xff\xfe binary now\n")
    (repo / "Strings.resx").write_bytes(
        BOM + "<value>Notes de crédit !</value>\n".encode()
    )
    (repo / "Libellés.resx").unlink()

    result = encoding_repair.repair_worktree_changed_files(repo, "main")

    assert result["repaired"] == []
    assert result["unrepaired"] == {}
    assert "error" not in result


def test_a_base_that_is_not_utf8_is_not_used(repo: Path):
    (repo / "same.txt").write_bytes(b"caf\xe9\n")
    _git(repo, "commit", "-qam", "latin-1 on the task branch")
    _git(repo, "branch", "-f", "latin", "HEAD")
    (repo / "same.txt").write_bytes(f"caf{FFFD}\n".encode())

    result = encoding_repair.repair_worktree_changed_files(repo, "latin", commit=False)

    assert result["repaired"] == []
    assert (repo / "same.txt").read_bytes() == f"caf{FFFD}\n".encode()


def test_unreadable_or_unwritable_files_are_skipped(
    repo: Path, monkeypatch: pytest.MonkeyPatch
):
    (repo / "Strings.resx").write_bytes(
        f"<value>Notes de cr{FFFD}dit</value>\n".encode()
    )
    (repo / "Libellés.resx").write_bytes(f"<value>{FFFD}t{FFFD}</value>\n".encode())
    real_read, real_write = Path.read_bytes, Path.write_bytes

    def read_bytes(self):
        if self.name == "Libellés.resx":
            raise PermissionError("locked")
        return real_read(self)

    def write_bytes(self, data):
        if self.name == "Strings.resx":
            raise PermissionError("read-only")
        return real_write(self, data)

    monkeypatch.setattr(Path, "read_bytes", read_bytes)
    monkeypatch.setattr(Path, "write_bytes", write_bytes)

    result = encoding_repair.repair_worktree_changed_files(repo, "main")

    assert result["repaired"] == []


def test_an_unknown_base_falls_back_to_the_ref_and_reports_git(repo: Path):
    result = encoding_repair.repair_worktree_changed_files(repo, "no-such-branch")
    assert result["base"] == "no-such-branch"
    assert result["error"]


def test_it_never_raises(repo: Path, monkeypatch: pytest.MonkeyPatch):
    def broken(*_args, **_kwargs):
        raise OSError("git vanished")

    monkeypatch.setattr(encoding_repair.subprocess, "run", broken)
    result = encoding_repair.repair_worktree_changed_files(repo, "main")
    assert result["error"] == "git vanished"


def test_a_file_whose_corruption_has_no_source_is_reported_not_rewritten(repo: Path):
    (repo / "same.txt").write_bytes(f"plain\nnouveau {FFFD}\n".encode())

    result = encoding_repair.repair_worktree_changed_files(repo, "main")

    assert result["repaired"] == []
    assert result["unrepaired"] == {"same.txt": [f"nouveau {FFFD}"]}


def test_a_clean_line_is_its_own_repair():
    assert encoding_repair.repair_line_from_base("crédit", ["autre"]) == "crédit"
