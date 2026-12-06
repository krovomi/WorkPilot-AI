"""Server mode: erasing declared times from a clone's cards when an
organization turns declaration off (``server/services/declared_time.py``)."""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import pytest

_BACKEND = Path(__file__).resolve().parents[2] / "apps" / "backend"
if str(_BACKEND) not in sys.path:
    sys.path.insert(0, str(_BACKEND))

DECLARED = {"declaredTime": {"mode": "manual", "bracket": "2-4h"}, "priority": "high"}


def _card(folder: Path, data: object) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / "task_metadata.json"
    path.write_text(json.dumps(data), encoding="utf-8")
    return path


def test_only_the_board_s_own_cards_are_rewritten(tmp_path):
    from server.services.declared_time import _erase_in

    clone = tmp_path / "clone"
    specs = clone / ".workpilot" / "specs"
    kept = _card(specs / "001-a", DECLARED)
    _card(specs / "002-b", ["not", "a", "card"])
    _card(specs / "003-c", {"priority": "low"})
    outside = _card(tmp_path / "elsewhere" / "009-x", DECLARED)
    if not hasattr(os, "symlink"):  # pragma: no cover - every CI platform has it
        pytest.skip("no symlinks")
    try:
        (specs / "004-link").symlink_to(outside.parent, target_is_directory=True)
        (clone / ".workpilot" / "worktrees").mkdir(parents=True)
        (clone / ".workpilot" / "worktrees" / "tasks").symlink_to(
            tmp_path / "elsewhere", target_is_directory=True
        )
    except OSError:  # pragma: no cover - Windows without the privilege
        pytest.skip("symlinks not allowed")

    assert _erase_in(str(clone)) == 1
    assert json.loads(kept.read_text(encoding="utf-8")) == {"priority": "high"}
    # A card reached through a link is not the board's: left as it was.
    assert "declaredTime" in json.loads(outside.read_text(encoding="utf-8"))


def test_a_clone_without_cards_erases_nothing(tmp_path):
    from server.services.declared_time import _erase_in

    assert _erase_in(str(tmp_path / "missing")) == 0


def test_a_card_that_cannot_be_rewritten_is_left_and_counted_out(tmp_path, monkeypatch):
    from server.services import declared_time

    clone = tmp_path / "clone"
    path = _card(clone / ".workpilot" / "specs" / "001-a", DECLARED)

    def refuse(*_args, **_kwargs):
        raise OSError("read-only")

    monkeypatch.setattr(declared_time.os, "replace", refuse)
    assert declared_time._erase_in(str(clone)) == 0
    assert "declaredTime" in json.loads(path.read_text(encoding="utf-8"))
    assert list(path.parent.glob("*.tmp")) == []
