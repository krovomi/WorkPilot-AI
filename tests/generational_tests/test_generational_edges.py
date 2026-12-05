"""Generational tests on the runs, reports and stored generations that go wrong."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from generational_tests import GenerationalArchive, parse_junit_xml
from generational_tests.api import router
from generational_tests.reports import (
    ReportError,
    _first_json_line,
    parse_report,
    parse_report_file,
)
from runners import generational_tests_runner as gtr
from suite_runner.runs import RunOutcome, TestCommand

BACKEND = Path(__file__).resolve().parents[2] / "apps" / "backend"
RUNNER = BACKEND / "runners" / "generational_tests_runner.py"
GO = TestCommand("go", "Go", "go test ./...")
CARGO = TestCommand("cargo", "Rust", "cargo test --no-fail-fast")
JUNIT = (
    '<testsuite name="s"><testcase classname="pkg.T" name="ok" time="0.1"/></testsuite>'
)


def _run_returning(monkeypatch, outcome: RunOutcome) -> None:
    monkeypatch.setattr(gtr, "detect_test_commands", lambda _p: [GO, CARGO])

    def run_once(command, project, out_dir, **kwargs):
        out_dir.mkdir(parents=True, exist_ok=True)
        return outcome

    monkeypatch.setattr(gtr, "run_once", run_once)


def test_a_named_command_is_picked_among_the_detected_ones(tmp_path, monkeypatch):
    monkeypatch.setattr(gtr, "detect_test_commands", lambda _p: [GO, CARGO])

    assert gtr.pick_command(tmp_path, "cargo") is CARGO


def test_a_suite_that_could_not_start_says_so(tmp_path, monkeypatch):
    _run_returning(monkeypatch, RunOutcome(None, error="go: not found"))

    with pytest.raises(gtr.RunError, match="^start_failed: go: not found"):
        gtr.run_suite(tmp_path, "go", 60)


def test_a_suite_that_ran_out_of_time_says_so(tmp_path, monkeypatch):
    _run_returning(monkeypatch, RunOutcome(None, timed_out=True))

    with pytest.raises(gtr.RunError, match=r"^timed_out: go test \./\.\.\."):
        gtr.run_suite(tmp_path, "auto", 60)


def test_a_report_without_tests_does_not_hide_the_others(tmp_path, monkeypatch):
    empty = tmp_path / "empty.xml"
    empty.write_text("<testsuite name='none'/>", encoding="utf-8")
    full = tmp_path / "full.xml"
    full.write_text(JUNIT, encoding="utf-8")
    _run_returning(monkeypatch, RunOutcome(0, reports=[empty, full]))

    command, outcomes = gtr.run_suite(tmp_path, "go", 60)

    assert command is GO
    assert [o.test_id for o in outcomes] == ["pkg.T::ok"]


def test_the_command_line_reports_a_missing_project(tmp_path):
    done = subprocess.run(
        [
            sys.executable,
            str(RUNNER),
            "--project-path",
            str(tmp_path / "gone"),
            "--mode",
            "detect",
        ],
        cwd=BACKEND,
        env={**os.environ, "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8"},
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=120,
        check=False,
    )

    assert done.returncode == 1
    assert (
        done.stdout.strip()
        == 'GEN_ERROR:"not_a_directory: the project folder does not exist"'
    )


def test_a_trx_test_without_a_class_keeps_its_whole_name():
    trx = (
        '<TestRun xmlns="http://microsoft.com/schemas/VisualStudio/TeamTest/2010">'
        '<Results><UnitTestResult testName="Adds(2)" outcome="Passed"/></Results>'
        "</TestRun>"
    )

    _, [outcome] = parse_report(trx)

    assert (outcome.classname, outcome.name) == ("", "Adds(2)")


def test_the_first_json_line_skips_blank_lines_and_needs_one():
    assert _first_json_line('\n  \n{"Action": "run"}\n') == {"Action": "run"}
    assert _first_json_line("\n \n") is None


def test_a_report_file_that_is_gone_is_unreadable(tmp_path: Path):
    with pytest.raises(ReportError) as caught:
        parse_report_file(tmp_path / "gone.trx")

    assert caught.value.code == "unreadable"


def test_an_unreadable_junit_time_counts_as_zero():
    [outcome] = parse_junit_xml(
        '<testsuite><testcase classname="a" name="b" time="n/a"/></testsuite>'
    )

    assert outcome.duration_seconds == 0.0


def test_a_generation_that_cannot_be_read_is_left_out_of_the_list(tmp_path: Path):
    archive = GenerationalArchive(project_dir=tmp_path)
    archive.capture("good", junit_xml=JUNIT)
    broken = tmp_path / GenerationalArchive.DEFAULT_SUBDIR / "broken.json"
    broken.write_text("{not json", encoding="utf-8")

    assert [g["label"] for g in archive.summaries()] == ["good"]


def test_a_compare_with_a_bad_report_gives_its_code(tmp_path: Path):
    GenerationalArchive(project_dir=tmp_path).capture("v1", junit_xml=JUNIT)
    app = FastAPI()
    app.include_router(router)

    res = (
        TestClient(app)
        .post(
            "/api/generational-tests/compare",
            json={"project_path": str(tmp_path), "baseline_label": "v1", "report": " "},
        )
        .json()
    )

    assert res == {"success": False, "error": "report.empty"}
