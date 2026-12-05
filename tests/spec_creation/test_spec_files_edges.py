"""Spec files in the cases `test_spec_edges.py` does not play.

A plan that cannot be read for the log, a pending folder whose age cannot be
read, a rename whose target already exists, and a legacy phase whose chunks
stand beside a phase that already has subtasks.
"""

from __future__ import annotations

import json
import logging
import os
import time
from pathlib import Path

from spec.pipeline import models
from spec.validate_pkg.auto_fix import auto_fix_plan

from tests.spec_creation.test_spec_edges import (
    _executor,
    spec_dir,  # noqa: F401 - the fixture
)


def test_a_plan_that_cannot_be_read_is_a_read_error(spec_dir, caplog):  # noqa: F811
    plan = spec_dir / "implementation_plan.json"
    plan.mkdir()  # exists, but read_text() refuses a folder
    with caplog.at_level(logging.INFO):
        _executor(spec_dir)._log_plan_content(plan, "after planning")
    assert "after planning — read error" in caplog.text


def test_a_pending_folder_whose_age_cannot_be_read_is_kept(tmp_path, monkeypatch):
    stale = tmp_path / "001-pending"
    stale.mkdir()
    old = time.time() - 3600
    os.utime(stale, (old, old))
    real = Path.stat
    calls: list[int] = []

    def flaky(self, *args, **kwargs):
        if self.name == "001-pending":
            calls.append(1)
            if len(calls) > 1:  # is_dir() reads it, the age check does not
                raise PermissionError(self)
        return real(self, *args, **kwargs)

    monkeypatch.setattr(Path, "stat", flaky)
    models.cleanup_orphaned_pending_folders(tmp_path)
    monkeypatch.undo()
    assert stale.is_dir()


def test_a_rename_whose_target_exists_keeps_the_pending_name(tmp_path) -> None:
    pending = tmp_path / "002-pending"
    pending.mkdir()
    (pending / "requirements.json").write_text(
        json.dumps({"task_description": "Export invoices"}), encoding="utf-8"
    )
    taken = tmp_path / f"002-{models.generate_spec_name('Export invoices')}"
    taken.mkdir()
    assert models.rename_spec_dir_from_requirements(pending) == pending
    assert pending.is_dir()


def test_chunks_beside_a_phase_with_subtasks_become_its_subtasks(
    spec_dir,  # noqa: F811
) -> None:
    (spec_dir / "implementation_plan.json").write_text(
        json.dumps(
            {
                "feature": "Export invoices",
                "workflow_type": "feature",
                "phases": [
                    {"id": "1", "subtasks": [{"id": "1.1", "description": "CSV"}]},
                    {"id": "2", "chunks": [{"id": "2.1", "description": "PDF"}]},
                ],
            }
        ),
        encoding="utf-8",
    )
    assert auto_fix_plan(spec_dir) is True
    plan = json.loads((spec_dir / "implementation_plan.json").read_text("utf-8"))
    assert plan["phases"][1]["subtasks"][0]["description"] == "PDF"
