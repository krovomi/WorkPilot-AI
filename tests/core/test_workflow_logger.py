"""The workflow log: a line a person reads, a structured line, UTF-8 on disk."""

from __future__ import annotations

import logging

import pytest
from core.workflow_logger import (
    WorkflowEvent,
    WorkflowLogger,
    WorkflowStatus,
    WorkflowType,
)


@pytest.fixture
def workflow_log(tmp_path):
    log = WorkflowLogger(
        log_file=str(tmp_path / "logs" / "workflow.log"), enable_console=False
    )
    yield log
    shared = logging.getLogger("workflow_logger")
    for handler in list(shared.handlers):
        if getattr(handler, "baseFilename", "").startswith(str(tmp_path)):
            shared.removeHandler(handler)
            handler.close()


def test_an_agent_run_is_written_in_utf_8(workflow_log):
    trace = workflow_log.log_agent_start("planificateur-é", "plan")
    workflow_log.log_agent_end("planificateur-é", "plan", "success", trace_id=trace)
    text = workflow_log.log_file.read_text(encoding="utf-8")
    assert "planificateur-é" in text and "STRUCTURED:" in text
    assert not workflow_log.active_traces


@pytest.mark.parametrize(("duration", "shown"), [(250, "(250ms)"), (2500, "(2.50s)")])
def test_a_line_shows_what_a_person_needs(workflow_log, duration, shown):
    event = WorkflowEvent(
        timestamp="t",
        workflow_type=WorkflowType.HOOK,
        component_name="qa",
        action="review",
        status=WorkflowStatus.ERROR,
        duration_ms=duration,
        metadata={"files": 3, "ignored": "x", "tokens_used": 10},
        error="boom",
        trace_id="qa-1",
    )
    line = workflow_log._format_log_message(event)
    assert line.startswith("[HOOK] ERR qa - review")
    assert shown in line
    assert "[files=3, tokens_used=10]" in line and "ignored" not in line
    assert line.endswith(" - ERROR: boom (trace: qa-1)")


def test_metadata_without_highlights_adds_nothing(workflow_log):
    event = WorkflowEvent(
        timestamp="t",
        workflow_type=WorkflowType.AGENT,
        component_name="coder",
        action="",
        status=WorkflowStatus.END,
        metadata={"other": 1},
    )
    assert workflow_log._format_log_message(event) == "[AGENT] OK coder"


def test_a_console_logger_prints_its_lines(tmp_path, capsys):
    log = WorkflowLogger(log_file=str(tmp_path / "w.log"), enable_console=True)
    try:
        log.log_agent_end("coder", "build", "failed")
        assert "[AGENT] ERR coder - build" in capsys.readouterr().out
    finally:
        shared = logging.getLogger("workflow_logger")
        for handler in list(shared.handlers)[-2:]:
            shared.removeHandler(handler)
            handler.close()
