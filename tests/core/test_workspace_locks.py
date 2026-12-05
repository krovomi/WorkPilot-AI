"""The merge and spec-numbering locks: stale, held, and released."""

from __future__ import annotations

import pytest
from core.workspace import models
from core.workspace.models import (
    MergeLock,
    MergeLockError,
    SpecNumberLock,
    SpecNumberLockError,
)

LOCKS = [
    (lambda root: MergeLock(root, "001-a"), MergeLockError),
    (lambda root: SpecNumberLock(root), SpecNumberLockError),
]


@pytest.mark.parametrize(("make", "_error"), LOCKS)
def test_a_lock_left_by_a_dead_process_is_taken_over(
    tmp_path, monkeypatch, make, _error
):
    lock = make(tmp_path)
    lock.lock_dir.mkdir(parents=True)
    lock.lock_file.write_text("424242", encoding="utf-8")
    monkeypatch.setattr(models, "pid_is_running", lambda _pid: False)
    with lock:
        assert lock.acquired
    assert not lock.lock_file.exists()


@pytest.mark.parametrize(("make", "error"), LOCKS)
def test_a_lock_held_by_a_live_process_times_out(tmp_path, monkeypatch, make, error):
    import time

    lock = make(tmp_path)
    lock.lock_dir.mkdir(parents=True)
    lock.lock_file.write_text("1", encoding="utf-8")
    monkeypatch.setattr(models, "pid_is_running", lambda _pid: True)
    clock = iter(range(0, 1000, 20))
    monkeypatch.setattr(time, "time", lambda: next(clock))
    monkeypatch.setattr(time, "sleep", lambda _s: None)
    with pytest.raises(error, match="Could not acquire"):
        lock.__enter__()
    assert lock.lock_file.read_text(encoding="utf-8") == "1"


@pytest.mark.parametrize(("make", "_error"), LOCKS)
def test_a_release_that_fails_is_not_an_error(tmp_path, monkeypatch, make, _error):
    from pathlib import Path

    lock = make(tmp_path)
    lock.__enter__()

    def refuse(self, missing_ok=False):
        raise PermissionError("locked by an antivirus")

    monkeypatch.setattr(Path, "unlink", refuse)
    lock.__exit__(None, None, None)


def test_the_next_spec_number_looks_in_every_worktree(tmp_path):
    (tmp_path / ".workpilot" / "specs" / "003-main").mkdir(parents=True)
    task = tmp_path / ".workpilot" / "worktrees" / "tasks" / "t1"
    (task / ".workpilot" / "specs" / "007-other").mkdir(parents=True)
    (tmp_path / ".workpilot" / "worktrees" / "tasks" / "stray.txt").write_text(
        "", encoding="utf-8"
    )
    with SpecNumberLock(tmp_path) as lock:
        assert lock.get_next_spec_number() == 8
        assert lock.get_next_spec_number() == 8


def test_the_next_number_needs_the_lock(tmp_path):
    with pytest.raises(SpecNumberLockError, match="must be acquired"):
        SpecNumberLock(tmp_path).get_next_spec_number()
