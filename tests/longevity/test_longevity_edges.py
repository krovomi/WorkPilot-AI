"""The longevity scorer at its edges: requests that do not hold, coverage files that do not read, snapshots that do not parse, files that vanish."""

from __future__ import annotations

import json
from pathlib import Path

import longevity.api as api
import pytest
from longevity.ingest import (
    SENTINEL_LATEST_SCAN_REL,
    CoverageParseError,
    load_sentinel_vulnerabilities,
    parse_coverage_xml,
    sentinel_snapshot_is_current,
)
from longevity.scorer import HealthGrade, LongevityProjection, LongevityScorer
from tech_debt.scanner import DebtReport

# -- the route --------------------------------------------------------------------------


def test_a_project_path_that_does_not_hold_is_refused():
    answer = api.score(api.ScoreRequest(project_path="-rf"))
    assert answer["success"] is False and "-rf" not in answer["error"]


def test_a_project_is_scored_with_or_without_signals(tmp_path: Path):
    (tmp_path / "a.py").write_text("x = 1\n", encoding="utf-8")
    plain = api.score(
        api.ScoreRequest(project_path=str(tmp_path), auto_load_sentinel=False)
    )
    assert plain["success"] is True and "report" in plain
    coverage = tmp_path / "coverage.xml"
    coverage.write_text('<coverage line-rate="0.9"/>', encoding="utf-8")
    enriched = api.score(
        api.ScoreRequest(project_path=str(tmp_path), coverage_xml=str(coverage))
    )
    assert enriched["success"] is True


def test_a_coverage_file_or_a_scan_that_fails_is_reported_without_detail(
    tmp_path: Path, monkeypatch
):
    missing = api.score(
        api.ScoreRequest(
            project_path=str(tmp_path), coverage_xml=str(tmp_path / "none.xml")
        )
    )
    assert missing["success"] is False and str(tmp_path) not in missing["error"]

    def broken(_path):
        raise RuntimeError(f"scan failed in {tmp_path}")

    monkeypatch.setattr(api, "score_codebase", broken)
    failed = api.score(
        api.ScoreRequest(project_path=str(tmp_path), auto_load_sentinel=False)
    )
    assert failed["success"] is False and str(tmp_path) not in failed["error"]


# -- coverage ----------------------------------------------------------------------------


def _coverage(tmp_path: Path, text: str) -> Path:
    path = tmp_path / "coverage.xml"
    path.write_text(text, encoding="utf-8")
    return path


@pytest.mark.parametrize(
    "text",
    [
        "<coverage",
        "<coverage/>",
        '<coverage><package line-rate="x"/><package/></coverage>',
        '<coverage line-rate="lots"/>',
        '<coverage line-rate="nan"/>',
    ],
)
def test_coverage_that_does_not_read_is_refused(tmp_path: Path, text):
    with pytest.raises(CoverageParseError):
        parse_coverage_xml(_coverage(tmp_path, text))


def test_a_coverage_path_that_does_not_hold_is_refused():
    with pytest.raises(CoverageParseError):
        parse_coverage_xml("-coverage.xml")


def test_package_rates_are_averaged_when_the_root_has_none(tmp_path: Path):
    text = '<coverage><package line-rate="0.2"/><package line-rate="0.6"/></coverage>'
    assert parse_coverage_xml(_coverage(tmp_path, text)) == pytest.approx(0.4)


# -- the sentinel snapshot ------------------------------------------------------------------


@pytest.mark.parametrize("content", ["{broken", '["a list"]'])
def test_a_snapshot_that_does_not_parse_is_no_signal(tmp_path: Path, content):
    snapshot = tmp_path / SENTINEL_LATEST_SCAN_REL
    snapshot.parent.mkdir(parents=True)
    snapshot.write_text(content, encoding="utf-8")
    assert sentinel_snapshot_is_current(tmp_path) is False
    if content.startswith("{"):
        assert load_sentinel_vulnerabilities(tmp_path) == []


def test_a_snapshot_whose_vulnerabilities_are_not_a_list_is_empty(tmp_path: Path):
    snapshot = tmp_path / SENTINEL_LATEST_SCAN_REL
    snapshot.parent.mkdir(parents=True)
    snapshot.write_text(json.dumps({"vulnerabilities": "many"}), encoding="utf-8")
    assert load_sentinel_vulnerabilities(tmp_path) == []


# -- the scorer -------------------------------------------------------------------------------


def test_a_projection_rounds_what_it_reports():
    projection = LongevityProjection(
        4, 81.234, 70.0, HealthGrade.C, "degrading", -0.4567
    )
    assert projection.to_dict()["weekly_delta"] == -0.457
    assert projection.to_dict()["projected_grade_in_6_months"] == "C"


def _report(path: Path) -> DebtReport:
    return DebtReport(
        project_path=str(path), scanned_at=0.0, items=[], trend=[], summary={}
    )


def test_lines_are_counted_in_readable_files_only(tmp_path: Path, monkeypatch):
    scorer = LongevityScorer()
    assert scorer._estimate_loc(_report(tmp_path / "gone")) == 1
    (tmp_path / "a.py").write_text("a = 1\nb = 2\n", encoding="utf-8")
    (tmp_path / "b.py").write_text("c = 3\n", encoding="utf-8")
    read_bytes = Path.read_bytes

    def locked(self):
        if self.name == "b.py":
            raise OSError("locked")
        return read_bytes(self)

    monkeypatch.setattr(Path, "read_bytes", locked)
    assert scorer._estimate_loc(_report(tmp_path)) == 2
