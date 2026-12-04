"""Report store edges: folders that resolve elsewhere or are links, odd names and records."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from compliance_collector import store


def _report(framework="soc2", label="2026-09") -> dict:
    return {"framework": {"id": framework}, "period": {"label": label}, "summary": {}}


def _link(target: Path, link: Path) -> bool:
    try:
        link.symlink_to(target, target_is_directory=target.is_dir())
    except (OSError, NotImplementedError):
        return False
    return True


def test_a_folder_that_resolves_out_of_the_project_is_refused(tmp_path, monkeypatch):
    real = Path.resolve

    def resolve(self, *args, **kwargs):
        if self.name == "compliance":
            return Path("/elsewhere/compliance")
        return real(self, *args, **kwargs)

    monkeypatch.setattr(Path, "resolve", resolve)
    assert store._folder(tmp_path) is None


def test_a_broken_config_reads_as_the_default(tmp_path):
    folder = tmp_path / ".workpilot" / "compliance"
    folder.mkdir(parents=True)
    (folder / "config.json").write_text("{broken", encoding="utf-8")
    assert store.load_config(tmp_path) == {"frameworks": [], "monthly": False}


def test_a_config_is_never_written_through_a_link(tmp_path):
    (tmp_path / ".workpilot").mkdir()
    (tmp_path / "outside").mkdir()
    if not _link(tmp_path / "outside", tmp_path / ".workpilot" / "compliance"):
        return  # no links on this system
    with pytest.raises(OSError, match="symbolic link"):
        store.save_config(tmp_path, {"frameworks": ["soc2"]})
    assert list((tmp_path / "outside").iterdir()) == []


def test_a_report_with_a_name_that_is_not_one_is_refused(tmp_path):
    with pytest.raises(ValueError, match="not a report name"):
        store.save_report(tmp_path, _report(framework="../x"))


def test_a_report_file_that_is_a_link_is_not_overwritten(tmp_path):
    folder = tmp_path / ".workpilot" / "compliance" / "reports"
    folder.mkdir(parents=True)
    target = tmp_path / "kept.json"
    target.write_text("{}", encoding="utf-8")
    if not _link(target, folder / "soc2-2026-09.json"):
        return  # no links on this system
    with pytest.raises(OSError, match="symbolic link"):
        store.save_report(tmp_path, _report())
    assert target.read_text(encoding="utf-8") == "{}"


def test_files_that_are_not_readable_reports_are_not_listed(tmp_path):
    store.save_report(tmp_path, _report())
    folder = tmp_path / ".workpilot" / "compliance" / "reports"
    (folder / "notes.txt").write_text("x", encoding="utf-8")
    (folder / "soc2-2026-10.json").write_text(
        json.dumps(["not a record"]), encoding="utf-8"
    )
    assert [r["name"] for r in store.list_reports(tmp_path)] == ["soc2-2026-09.json"]
