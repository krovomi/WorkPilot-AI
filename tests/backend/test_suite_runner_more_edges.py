"""The suite runner in the cases `test_suite_runner_edges.py` does not play.

The interpreter of a project with no virtualenv, a filter for names nothing
can select or a stack with no filter, a TRX test that was not executed, a
command that cannot be parsed or is empty, a process tree already gone, the
cancel handler, and reports that cannot be read, copied or stat'ed.
"""

from __future__ import annotations

import signal
import subprocess
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

import pytest
from foundation.platform import is_windows
from suite_runner import runs as tr
from suite_runner import trx
from suite_runner.only import filter_args


def test_a_project_without_a_virtualenv_runs_the_system_python(tmp_path) -> None:
    assert tr._python(tmp_path) == ("python" if is_windows() else "python3")


def test_names_nothing_can_select_have_no_filter() -> None:
    assert filter_args("pytest", ["", "   "]) == []
    assert filter_args("custom", ["tests::adds_two"]) == []


def test_a_test_that_was_not_executed_is_skipped() -> None:
    root = ET.fromstring(
        '<TestRun xmlns="http://microsoft.com/schemas/VisualStudio/TeamTest/2010">'
        "<Results>"
        '<UnitTestResult testName="Ns.T.Later" outcome="NotExecuted" duration="00:00:00"/>'
        "</Results></TestRun>"
    )
    [result] = trx.results(root)
    assert (result.name, result.outcome) == ("Ns.T.Later", "skipped")


@pytest.mark.parametrize(
    ("command", "error"),
    [
        ("pytest 'unterminated", "the command cannot be parsed"),
        ("   ", "the command is empty"),
    ],
)
def test_a_command_that_cannot_run_is_an_outcome(tmp_path, command, error) -> None:
    outcome = tr.run_once(
        tr.TestCommand("custom", "Custom", command),
        tmp_path,
        tmp_path / "run",
        timeout_s=5,
    )
    assert outcome.exit_code is None
    assert outcome.error.startswith(error)


@pytest.mark.skipif(is_windows(), reason="the POSIX leg of the process tree")
def test_a_process_tree_already_gone_is_what_we_wanted() -> None:
    process = subprocess.Popen([sys.executable, "-c", "pass"])
    process.wait()
    tr._kill_tree(process)  # nothing left to stop: no error
    assert process.poll() == 0


@pytest.mark.skipif(is_windows(), reason="SIGTERM is POSIX")
def test_the_cancel_handler_stops_the_running_suite(monkeypatch) -> None:
    previous = signal.getsignal(signal.SIGTERM)
    process = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
    try:
        tr.install_cancel_handler()
        handler = signal.getsignal(signal.SIGTERM)
        monkeypatch.setattr(tr, "_current", process)
        with pytest.raises(SystemExit) as stopped:
            handler(signal.SIGTERM, None)
        assert stopped.value.code == 128 + signal.SIGTERM
        assert process.wait(timeout=10) != 0
    finally:
        signal.signal(signal.SIGTERM, previous)
        if process.poll() is None:  # pragma: no cover - only when the kill failed
            process.kill()


def test_reports_that_cannot_be_read_or_copied_are_left_out(tmp_path) -> None:
    assert tr._tail(tmp_path / "gone.log") == ""
    report = tmp_path / "junit.xml"
    report.write_text("<testsuite/>", encoding="utf-8")
    copied = tr._copy_changed({}, {report: 1.0}, tmp_path / "missing" / "folder")
    assert copied == []


def test_a_report_that_vanishes_while_it_is_listed_is_skipped(tmp_path, monkeypatch):
    report = tmp_path / "junit.xml"
    report.write_text("<testsuite/>", encoding="utf-8")
    real = Path.stat
    calls: list[int] = []

    def flaky(self, *args, **kwargs):
        if self.name == "junit.xml":
            calls.append(1)
            if len(calls) > 1:  # gone between is_file() and stat()
                raise FileNotFoundError(self)
        return real(self, *args, **kwargs)

    monkeypatch.setattr(Path, "stat", flaky)
    assert tr._report_snapshot(tmp_path, ["*.xml"]) == {}
