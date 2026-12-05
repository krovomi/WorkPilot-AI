"""Archiving an oversized session never hides the error that called for it."""

from __future__ import annotations

import importlib
from pathlib import Path

from agents.session_signals import break_replay_channels


def test_a_disk_that_refuses_the_archive_is_reported_not_raised(
    tmp_path: Path, monkeypatch, caplog
):
    def refused(spec_dir, reason):
        raise PermissionError(13, "log in use")

    monkeypatch.setattr(
        importlib.import_module("core.conversation_log"), "archive_all_logs", refused
    )

    assert break_replay_channels(tmp_path) == 0
    assert "Could not archive oversized session state" in caplog.text
