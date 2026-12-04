"""Small helpers of the agent layer when what they lean on is missing: the
audit trail, git, the bench, the brain, the SDK's MCP server, a plan that
cannot be saved. Each one degrades to "nothing" and never stops a session."""

from __future__ import annotations

import json
import logging

import agents.agent_audit as agent_audit
import agents.feature_wiring as feature_wiring
import agents.loop_detection as loop_detection
import agents.manual_verification as manual_verification
import pytest
from agents.base import sanitize_error_message
from agents.tool_display import (
    MAX_TOOL_INPUT_DISPLAY,
    extract_streaming_file_change,
    format_tool_input_display,
)
from agents.tools_pkg import permissions, registry

# -- the audit trail ---------------------------------------------------------------------


def test_a_trail_that_cannot_be_opened_records_nothing(tmp_path, monkeypatch):
    def broken(**kwargs):
        raise OSError("read-only file system")

    monkeypatch.setattr(agent_audit, "AuditTrail", broken)

    assert agent_audit._open_trail(tmp_path) is None
    agent_audit.audit_decision(
        tmp_path,
        actor="model_router",
        spec_dir=tmp_path,
        decision_id="d-1",
        title="Cheaper model",
        chosen="small",
        rationale="cheaper",
    )


def test_a_decision_that_cannot_be_appended_is_only_logged(
    tmp_path, monkeypatch, caplog
):
    class Trail:
        def append_decision(self, **kwargs):
            raise ValueError("decision id already used")

    monkeypatch.setattr(agent_audit, "_open_trail", lambda project_dir: Trail())

    with caplog.at_level(logging.DEBUG, logger=agent_audit.logger.name):
        agent_audit.audit_decision(
            tmp_path,
            actor="model_router",
            spec_dir=tmp_path,
            decision_id="d-1",
            title="Cheaper model",
            chosen="small",
            rationale="cheaper",
        )

    assert "Audit decision append failed: decision id already used" in caplog.text


# -- error messages and tool lines -------------------------------------------------------


def test_an_empty_error_stays_empty_and_a_long_one_is_cut() -> None:
    assert sanitize_error_message("") == ""
    assert sanitize_error_message("e" * 30, max_length=10) == "e" * 10 + "..."


@pytest.mark.parametrize(
    ("tool_input", "shown"),
    [
        (None, None),
        ({"pattern": "TODO"}, "pattern: TODO"),
        ({"path": "src"}, "src"),
        ({"query": "x"}, None),
    ],
)
def test_a_tool_input_reads_as_one_line(tool_input, shown) -> None:
    assert format_tool_input_display(tool_input) == shown


def test_a_long_path_keeps_its_tail_and_a_long_command_its_head() -> None:
    path = "a/" * MAX_TOOL_INPUT_DISPLAY + "file.py"
    command = "echo " + "x" * MAX_TOOL_INPUT_DISPLAY

    shown_path = format_tool_input_display({"file_path": path})
    shown_command = format_tool_input_display({"command": command})

    assert shown_path.startswith("...") and shown_path.endswith("file.py")
    assert len(shown_path) == MAX_TOOL_INPUT_DISPLAY
    assert shown_command.startswith("echo ") and shown_command.endswith("...")
    assert len(shown_command) == MAX_TOOL_INPUT_DISPLAY


def test_a_write_without_a_path_is_no_file_change() -> None:
    assert extract_streaming_file_change("Write", {"content": "x"}) is None


# -- loop detection ----------------------------------------------------------------------


def test_git_that_cannot_run_gives_no_fingerprint(tmp_path, monkeypatch) -> None:
    def cannot_start(*a, **k):
        raise OSError("git not found")

    monkeypatch.setattr(loop_detection.subprocess, "run", cannot_start)
    assert loop_detection.LoopDetector("001").hash_diff(tmp_path) == ""


def test_a_folder_outside_git_gives_no_fingerprint(tmp_path) -> None:
    assert loop_detection.LoopDetector("001").hash_diff(tmp_path) == ""


def test_a_change_gives_a_stable_fingerprint(temp_git_repo) -> None:
    detector = loop_detection.LoopDetector("001")
    assert detector.hash_diff(temp_git_repo) == ""
    tracked = next(p for p in temp_git_repo.iterdir() if p.is_file())
    tracked.write_text("changed\n", encoding="utf-8")

    first = detector.hash_diff(temp_git_repo)

    assert len(first) == 64 and detector.hash_diff(temp_git_repo) == first


def test_a_finished_spec_releases_its_detector(tmp_path) -> None:
    spec = tmp_path / "007-done"
    loop_detection.get_detector(spec)

    assert loop_detection.release_detector(spec) is True
    assert loop_detection.release_detector(spec) is False


# -- feature wiring ----------------------------------------------------------------------


def test_bench_scores_need_a_project_and_a_readable_bench(tmp_path, monkeypatch):
    import bench

    assert feature_wiring._bench_scores(None) == {}

    def broken(project_dir, kind):
        raise OSError("bench ledger unreadable")

    monkeypatch.setattr(bench, "scores", broken)
    assert feature_wiring._bench_scores(tmp_path, "bug_fix") == {}


# -- manual verification -----------------------------------------------------------------


def test_a_plan_that_cannot_be_saved_is_said(tmp_path, monkeypatch, caplog) -> None:
    import qa.criteria as criteria

    monkeypatch.setattr(criteria, "save_implementation_plan", lambda spec, plan: False)

    assert manual_verification._save(tmp_path, {"phases": []}) is False
    assert "Could not save the implementation plan" in caplog.text


def test_a_subtask_missing_from_the_plan_is_not_unblocked(tmp_path) -> None:
    (tmp_path / "implementation_plan.json").write_text(
        json.dumps({"phases": [{"id": "1", "subtasks": []}]}), encoding="utf-8"
    )
    assert manual_verification.take_human_unblock(tmp_path, "9.9", object()) is False


# -- tool permissions and the MCP registry -----------------------------------------------


def test_each_named_server_brings_its_tools() -> None:
    for server, tools in (
        ("puppeteer", permissions.PUPPETEER_TOOLS),
        ("chrome-devtools", permissions.CHROME_DEVTOOLS_TOOLS),
        ("verify", permissions.VERIFY_TOOLS),
    ):
        assert permissions.mcp_tools_for_servers([server]) == list(tools)


def test_the_design_system_server_brings_its_tools() -> None:
    from uiux.integration import MCP_TOOL_NAMES

    assert permissions.mcp_tools_for_servers(["uiux"]) == list(MCP_TOOL_NAMES)


def test_an_unknown_agent_type_has_no_hooked_grant() -> None:
    assert permissions.hooked_grants("no-such-agent") == []


def test_without_the_sdk_there_is_no_tool_and_no_server(tmp_path, monkeypatch):
    monkeypatch.setattr(registry, "SDK_TOOLS_AVAILABLE", False)

    assert registry.create_all_tools(tmp_path, tmp_path) == []
    assert registry.create_auto_claude_mcp_server(tmp_path, tmp_path) is None


def test_a_brain_that_cannot_be_checked_is_not_offered(tmp_path, monkeypatch) -> None:
    import brain.runtime as runtime
    from agents.tools_pkg.models import get_required_mcp_servers

    def broken():
        raise OSError("vault unreadable")

    monkeypatch.setattr(runtime, "active", broken)

    assert "brain" not in get_required_mcp_servers("coder")
