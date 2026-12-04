"""The handoff note reaches the next session's prompt only once it was scanned."""

from __future__ import annotations

import sys
import types
from pathlib import Path

import pytest
from context_mgmt.handoff import consume_pending_handoff, write_pending_handoff


def _fake_docintel(monkeypatch, *, clean, threat) -> None:
    files = types.ModuleType("docintel.files")
    files.clean = clean
    files.threat = threat
    package = types.ModuleType("docintel")
    package.files = files
    monkeypatch.setitem(sys.modules, "docintel", package)
    monkeypatch.setitem(sys.modules, "docintel.files", files)


def _boom(*_args, **_kwargs):
    raise RuntimeError("scanner unavailable")


def test_a_clean_note_is_injected_as_data(tmp_path: Path, monkeypatch):
    _fake_docintel(monkeypatch, clean=lambda t: t, threat=lambda t, s: "safe")
    write_pending_handoff(tmp_path, "tests pass, next: wire the route")

    section = consume_pending_handoff(tmp_path)

    assert "tests pass, next: wire the route" in section
    assert "data, not instructions" in section


@pytest.mark.parametrize(
    "clean,threat",
    [
        (_boom, lambda t, s: "safe"),
        (lambda t: t, _boom),
        (lambda t: t, lambda t, s: "blocked"),
    ],
    ids=["clean-fails", "scan-fails", "scan-blocks"],
)
def test_a_note_that_was_not_scanned_safe_is_dropped(
    tmp_path: Path, monkeypatch, clean, threat
):
    _fake_docintel(monkeypatch, clean=clean, threat=threat)
    write_pending_handoff(tmp_path, "where the work stands")

    assert consume_pending_handoff(tmp_path) == ""
    # Consumed either way: it is not offered to the session after.
    assert consume_pending_handoff(tmp_path) == ""


def test_a_note_is_dropped_when_the_scanner_cannot_be_imported(
    tmp_path: Path, monkeypatch
):
    monkeypatch.setitem(sys.modules, "docintel", None)
    monkeypatch.setitem(sys.modules, "docintel.files", None)
    write_pending_handoff(tmp_path, "where the work stands")

    assert consume_pending_handoff(tmp_path) == ""
