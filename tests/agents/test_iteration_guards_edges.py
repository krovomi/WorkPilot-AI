"""The loop detector and the cost budget before a coder session."""

from __future__ import annotations

import importlib
from pathlib import Path
from types import SimpleNamespace

import pytest
from agents import iteration_guards
from agents.loop_detection import LOOP_DETECTION_ENV_VAR, get_detector
from foundation.build_signals import BuildPaused
from ui import BuildState


def _status() -> SimpleNamespace:
    status = SimpleNamespace(updates=[])
    status.update = lambda **kw: status.updates.append(kw)
    return status


def test_a_repeated_diff_pauses_even_when_the_note_cannot_be_written(
    tmp_path: Path, monkeypatch
):
    monkeypatch.setenv(LOOP_DETECTION_ENV_VAR, "1")
    # The spec folder is gone: the PAUSE note cannot be written, the pause holds.
    spec = tmp_path / "specs" / "042-flip-flop"
    detector = get_detector(spec)
    detector.reset()
    monkeypatch.setattr(detector, "hash_diff", lambda project_dir: "a" * 64)
    status = _status()

    # The first diff is new: the coder goes on.
    iteration_guards._check_loop(spec, tmp_path, 2, "coding", status)
    assert status.updates == []

    with pytest.raises(BuildPaused):
        iteration_guards._check_loop(spec, tmp_path, 3, "coding", status)

    assert status.updates == [{"state": BuildState.PAUSED}]
    assert not spec.exists()
    detector.reset()


def test_a_spent_budget_pauses_before_the_session(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(
        importlib.import_module("cost_budget"),
        "check_before_session",
        lambda spec_dir, phase: "task budget reached",
    )
    status = _status()

    with pytest.raises(BuildPaused):
        iteration_guards._check_budget(tmp_path, "planning", status)

    assert status.updates == [{"state": BuildState.PAUSED}]
