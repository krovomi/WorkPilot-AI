"""The worktree recipe on its edges: a step that cannot start, copies that fail,
ports that cannot be reserved or released, a time budget spent, a record that
cannot be written."""

from __future__ import annotations

import io
import json
import sys

import pytest
from core.workspace import recipe_run
from core.workspace.recipe import parse_recipe
from core.workspace.recipe_run import (
    prepare_worktree,
    read_setup_record,
    setup_prompt_section,
    teardown_worktree,
)


@pytest.fixture(autouse=True)
def _approved(monkeypatch, tmp_path):
    monkeypatch.delenv("WORKPILOT_WORKTREE_SETUP", raising=False)
    monkeypatch.setenv("WORKPILOT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setattr(recipe_run, "is_approved", lambda *_a: True)
    monkeypatch.setattr(recipe_run, "_ignored", lambda *_a: True)


def _dirs(tmp_path):
    project, worktree = tmp_path / "project", tmp_path / "worktree"
    project.mkdir()
    worktree.mkdir()
    return project, worktree


def test_a_program_that_cannot_start_is_a_failed_step(tmp_path, monkeypatch):
    def refuse(*_a, **_k):
        raise PermissionError("not executable")

    monkeypatch.setattr(recipe_run.subprocess, "run", refuse)
    step = recipe_run._run((sys.executable, "-V"), tmp_path, {}, 5, io.StringIO())
    assert (step.status, step.detail) == ("failed", "not executable")


def test_a_present_target_is_left_and_a_failed_copy_is_reported(tmp_path, monkeypatch):
    project, worktree = _dirs(tmp_path)
    (project / ".env").write_text("A=1", encoding="utf-8")
    (project / "kept.txt").write_text("x", encoding="utf-8")
    (worktree / "kept.txt").write_text("already", encoding="utf-8")
    (project / "cache").mkdir()

    def refuse(*_a, **_k):
        raise OSError(13, "Permission denied")

    monkeypatch.setattr(recipe_run.shutil, "copy2", refuse)
    errors: list[str] = []
    assert (
        recipe_run._bring((".env", "kept.txt"), project, worktree, errors, link=False)
        == []
    )
    assert errors == [".env: Permission denied"]
    # A real symlink needs a privilege on Windows: the call is what counts here.
    links = []
    monkeypatch.setattr(
        recipe_run.Path,
        "symlink_to",
        lambda self, src, **_k: links.append((self.name, src)),
    )
    assert recipe_run._bring(("cache",), project, worktree, errors, link=True) == [
        "cache"
    ]
    assert links == [("cache", project / "cache")]


def test_an_invalid_recipe_is_recorded_not_run(tmp_path):
    project, worktree = _dirs(tmp_path)
    report = prepare_worktree(project, worktree, "001-x", parse_recipe("[nope]\n"))
    assert report.status == "invalid"
    section = setup_prompt_section(worktree)
    assert "is invalid and was not run: unknown section(s): nope" in section
    assert section.count("unknown section") == 1


def test_a_record_that_cannot_be_written_keeps_the_report(tmp_path, monkeypatch):
    project, worktree = _dirs(tmp_path)

    def refuse(*_a):
        raise OSError("read-only")

    monkeypatch.setattr(recipe_run, "_write_record", refuse)
    assert prepare_worktree(project, worktree, "001-x", parse_recipe("")).status


def test_no_port_block_and_no_time_left_make_a_partial_setup(tmp_path, monkeypatch):
    project, worktree = _dirs(tmp_path)

    def no_ports(*_a):
        raise TimeoutError("lock held")

    monkeypatch.setattr(recipe_run, "reserve_ports", no_ports)
    clock = iter([0.0, 1e9, 1e9, 1e9])
    monkeypatch.setattr(recipe_run.time, "monotonic", lambda: next(clock, 1e9))
    recipe = parse_recipe(
        f"[setup]\ncommands = [['{sys.executable.replace(chr(92), '/')}', '-V']]\n"
        "[ports]\ncount = 2\n"
    )
    report = prepare_worktree(project, worktree, "001-x", recipe)
    assert report.status == "partial"
    assert report.errors == ["no port block reserved: lock held"]
    assert [s.status for s in report.steps] == ["timeout"]
    record = read_setup_record(worktree)
    assert json.dumps(record)
    assert "- no port block reserved: lock held" in setup_prompt_section(worktree)


def test_ports_that_cannot_be_released_do_not_stop_the_removal(tmp_path, monkeypatch):
    project, worktree = _dirs(tmp_path)

    def locked(*_a):
        raise OSError("lock held")

    monkeypatch.setattr(recipe_run, "release_ports", locked)
    assert teardown_worktree(project, worktree, "001-x") == []
