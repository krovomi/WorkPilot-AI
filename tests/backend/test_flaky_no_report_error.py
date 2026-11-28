"""What the flaky detective says when the first run wrote no report."""

from __future__ import annotations

from pathlib import Path

from runners import flaky_tests_runner as ftr
from suite_runner.runs import OUTPUT_TAIL_CHARS, RunOutcome


def test_a_log_outside_the_project_is_named_in_full(tmp_path: Path):
    log = tmp_path / "logs" / "run.log"
    outcome = RunOutcome(1, log=log, output_tail="error: no test runner")

    message = str(ftr._no_report_error(outcome, tmp_path / "project"))

    assert message.startswith("no_results:")
    assert f"log: {log}" in message


def test_a_cut_output_starts_on_a_whole_line(tmp_path: Path):
    tail = "rtial line\n" + "x" * OUTPUT_TAIL_CHARS
    outcome = RunOutcome(0, log=tmp_path / "run.log", output_tail=tail)

    message = str(ftr._no_report_error(outcome, tmp_path))

    assert "log: run.log" in message
    assert message.endswith("…\n" + "x" * OUTPUT_TAIL_CHARS)
    assert "rtial line" not in message
