"""Evidence edges: odd dates and records, each task record's verdict, git and folders that fail."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from compliance_collector import evidence


def _write(root: Path, rel: str, data) -> Path:
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        data if isinstance(data, str) else json.dumps(data), encoding="utf-8"
    )
    return path


def _link(target: Path, link: Path) -> bool:
    try:
        link.symlink_to(target, target_is_directory=target.is_dir())
    except (OSError, NotImplementedError):
        return False
    return True


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (True, None),
        ("  ", None),
        ("last week", None),
        ("2026-11-02T10:00:00", 1793613600.0),
        ("2026-11-02T10:00:00Z", 1793613600.0),
    ],
)
def test_dates_from_numbers_or_text(value, expected):
    assert evidence._when(value) == expected


def test_a_record_over_its_size_is_not_read(tmp_path, monkeypatch):
    path = _write(tmp_path, "big.json", {"a": 1})
    monkeypatch.setattr(evidence, "MAX_RECORD_BYTES", 2)
    assert evidence._read_json(path) is None


def test_a_missing_file_has_no_date(tmp_path):
    assert evidence._mtime(tmp_path / "gone") == 0.0


def test_a_specs_folder_that_cannot_be_listed_has_no_task(tmp_path, monkeypatch):
    (tmp_path / ".workpilot" / "specs").mkdir(parents=True)

    def denied(self):
        raise PermissionError("denied")

    monkeypatch.setattr(Path, "iterdir", denied)
    assert evidence._spec_dirs(tmp_path) == []


def test_a_record_in_a_linked_subfolder_is_not_read(tmp_path):
    spec = tmp_path / "001-a"
    spec.mkdir()
    _write(tmp_path, "elsewhere/verify.json", {"status": "pass"})
    if not _link(tmp_path / "elsewhere", spec / "verify"):
        return  # no links on this system: nothing can lead out of the task
    record, path = evidence._record(spec, "verify")
    assert record is None and path == spec / "verify" / "verify.json"


def test_each_task_record_gives_its_verdict(tmp_path):
    spec = tmp_path / "001-a"
    _write(
        spec,
        "hard_gates.json",
        {
            "at": 100,
            "results": ["odd", {"gate": "lint"}, {"gate": "tests-pass", "held": None}],
        },
    )
    _write(
        spec, "verify/verify.json", {"status": "pass", "score": 92, "finished_at": 200}
    )
    _write(spec, "mutation_gate.json", {"status": "fail", "score": 41.5, "at": 300})
    _write(
        spec,
        "security_scan_results.json",
        {"has_critical_issues": True, "scanned_at": 400},
    )
    _write(spec, "red_team.json", {"status": "none", "finished_at": 500})
    found = {(e.title, e.outcome, e.at) for e in evidence._task_evidence(spec)}
    assert found == {
        ("Gate tests-pass: unknown", "info", 100.0),
        ("App verification: pass, score 92", "pass", 200.0),
        ("Mutation testing: fail, score 41.5%", "fail", 300.0),
        ("Security scan: critical issue found", "fail", 400.0),
        ("Red team: none", "pass", 500.0),
    }


def test_a_record_without_any_date_is_left_out(tmp_path, monkeypatch):
    spec = tmp_path / "001-a"
    _write(spec, "review_state.json", {"approved": True})
    monkeypatch.setattr(evidence, "_mtime", lambda path: 0.0)
    assert evidence._task_evidence(spec) == []


def test_git_that_cannot_start_reads_as_no_answer(tmp_path, monkeypatch):
    def missing(args, cwd, timeout):
        raise OSError("git")

    monkeypatch.setattr(evidence, "run_git", missing)
    assert evidence._git(tmp_path, "status") is None


def test_commits_and_tags_of_the_period(tmp_path, monkeypatch):
    log = "\n".join(
        [
            "short line",
            "a" * 40 + "\x1fnot-a-date\x1fAna\x1fp\x1fx",
            "b" * 40 + "\x1f150\x1fAna\x1fp1\x1fTidy the cart",
            "c" * 40 + "\x1f160\x1fBob\x1fp1 p2\x1fMerge branch 'pay'",
        ]
    )
    tags = "v1\x1f170\nv0\x1f10\nbroken"

    def git(root, *args):
        return log if args[0] == "log" else tags

    monkeypatch.setattr(evidence, "_git", git)
    found = [
        (e.kind, e.title, e.outcome) for e in evidence._git_evidence(tmp_path, 100, 200)
    ]
    assert found == [
        ("change", "Tidy the cart", "info"),
        ("merge", "Merge branch 'pay'", "pass"),
        ("release", "Release v1", "info"),
    ]


def test_the_walk_without_git_stops_at_its_bound(tmp_path, monkeypatch):
    for name in ("a.txt", "b.txt", "c.txt"):
        _write(tmp_path, name, "x")
    monkeypatch.setattr(evidence, "MAX_WALK", 2)
    assert len(evidence._files(tmp_path, use_git=False)) == 2


def test_incident_notes_are_read_and_links_or_folders_skipped(tmp_path):
    folder = tmp_path / ".workpilot" / "incidents"
    _write(folder, "outage.md", "# Outage")
    (folder / "nested").mkdir()
    _write(tmp_path, "secret.json", {"title": "elsewhere"})
    _link(tmp_path / "secret.json", folder / "linked.json")
    assert [(e.title, e.source) for e in evidence._incident_records(tmp_path)] == [
        ("outage", ".workpilot/incidents/outage.md")
    ]


def test_a_linked_configuration_file_is_no_evidence(tmp_path):
    _write(tmp_path, "real-security.md", "# Policy")
    if not _link(tmp_path / "real-security.md", tmp_path / "SECURITY.md"):
        return  # no links on this system
    assert evidence._static_evidence(tmp_path, use_git=False) == []


def test_a_status_neither_passing_nor_failing_is_a_fact():
    assert evidence._status_outcome("skipped") == "info"


def test_a_folder_git_does_not_know_is_walked(tmp_path):
    _write(tmp_path, "SECURITY.md", "# Policy")
    assert evidence._files(tmp_path, use_git=True) == ["SECURITY.md"]


def test_an_incident_closed_before_it_opened_has_no_duration_and_other_files_are_skipped(
    tmp_path,
):
    folder = tmp_path / ".workpilot" / "incidents"
    _write(
        folder,
        "a.json",
        {"title": "Clock skew", "detected_at": 200, "resolved_at": 100},
    )
    _write(folder, "b.png", "not a record")
    (incident,) = evidence._incident_records(tmp_path)
    assert (incident.title, incident.outcome) == ("Clock skew", "pass")
