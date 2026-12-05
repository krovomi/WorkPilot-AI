"""The flaky detective at its edges: a report with odd attributes, a suite
command that cannot start, a malformed ``--only`` and the command line itself.
"""

from __future__ import annotations

import json
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

import pytest
from runners import flaky_tests_runner as ftr
from suite_runner.runs import RunOutcome


def _lines(out: str, prefix: str) -> list:
    return [
        json.loads(line.split(":", 1)[1])
        for line in out.splitlines()
        if line.startswith(f"{prefix}:")
    ]


def test_an_error_element_fails_the_case_and_an_odd_time_reads_as_zero() -> None:
    root = ET.fromstring(
        '<testsuite><testcase name="t_crash" time="n/a">'
        "<error>ImportError: no module named widgets</error>"
        "</testcase></testsuite>"
    )

    (run,) = ftr._parse_junit_root(root, "r", 0.0)

    assert run.test_name == "t_crash"
    assert run.passed is False
    assert run.error_message == "ImportError: no module named widgets"
    assert run.duration_ms == 0.0


def test_a_suite_that_cannot_start_stops_the_runs(tmp_path: Path, monkeypatch):
    (tmp_path / "pyproject.toml").write_text(
        "[tool.pytest.ini_options]\n", encoding="utf-8"
    )
    started: list[int] = []

    def run_once(command, project, run_dir, **_kw):
        started.append(1)
        return RunOutcome(None, error="could not start: python")

    monkeypatch.setattr(ftr, "run_once", run_once)
    monkeypatch.setattr(ftr, "install_cancel_handler", lambda: None)

    with pytest.raises(ftr.RunError, match="start_failed: could not start: python"):
        ftr.run_repeated(
            tmp_path,
            runs=3,
            command_id="auto",
            threshold=0.05,
            min_runs=2,
            timeout_s=60,
        )

    assert started == [1]


@pytest.mark.parametrize(
    ("raw", "why"),
    [
        ("not json", "bad_only: --only is not a JSON list"),
        ('{"name": "t"}', "bad_only: --only is not a list of test names"),
        ('["t", 3]', "bad_only: --only is not a list of test names"),
    ],
)
def test_only_refuses_anything_but_a_list_of_names(raw: str, why: str) -> None:
    with pytest.raises(ftr.RunError, match=why):
        ftr._only(raw)


def test_the_command_line_refuses_a_project_that_does_not_exist(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    missing = tmp_path / "gone"
    monkeypatch.setattr(sys, "argv", ["flaky", "--project-path", str(missing)])

    with pytest.raises(SystemExit) as ended:
        ftr.main()

    assert ended.value.code == 1
    (error,) = _lines(capsys.readouterr().out, "FLAKY_ERROR")
    assert error == f"Project path does not exist: {missing}"


def test_the_command_line_scans_the_reports_by_default(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    reports = tmp_path / "test-results"
    reports.mkdir()
    (reports / "junit.xml").write_text(
        '<testsuite><testcase classname="pkg" name="t_ok" time="0.1"/></testsuite>',
        encoding="utf-8",
    )
    monkeypatch.setattr(sys, "argv", ["flaky", "--project-path", str(tmp_path)])

    ftr.main()

    out = capsys.readouterr().out
    assert _lines(out, "FLAKY_ERROR") == []
    (result,) = _lines(out, "FLAKY_RESULT")
    assert result["totalTests"] == 1
    assert result["flakyCount"] == 0
