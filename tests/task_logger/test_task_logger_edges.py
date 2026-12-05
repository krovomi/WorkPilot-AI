"""Edges of the task logger: debug routing, long tool output, broken files
and the per-LLM re-import's skipped inputs."""

from __future__ import annotations

import importlib
import json
from pathlib import Path

import pytest
from task_logger import LogEntryType, LogPhase, TaskLogger
from task_logger.reimport import (
    _entry_to_log_entries,
    _read_jsonl,
    rebuild_task_logs_from_conversations,
)
from task_logger.storage import LogStorage, load_task_logs
from task_logger.streaming import emit_marker


def _entries(logger: TaskLogger, phase: LogPhase) -> list[dict]:
    return logger.get_logs()["phases"][phase.value]["entries"]


# --------------------------------------------------------------------------
# Debug output (DEBUG=true) goes to the function that matches the entry type
# --------------------------------------------------------------------------


@pytest.fixture
def debug_calls(monkeypatch: pytest.MonkeyPatch) -> list[tuple]:
    logger_module = importlib.import_module("task_logger.logger")
    calls: list[tuple] = []
    monkeypatch.setattr(logger_module, "is_debug_enabled", lambda: True)
    for name in ("debug", "debug_error", "debug_info", "debug_success"):
        monkeypatch.setattr(
            logger_module,
            name,
            lambda module, message, _n=name, **kw: calls.append((_n, message, kw)),
        )
    return calls


def test_debug_routes_each_entry_type(tmp_path: Path, debug_calls: list) -> None:
    logger = TaskLogger(tmp_path, emit_markers=False)
    logger._debug_log("boom", LogEntryType.ERROR, "coding")
    logger._debug_log("yay", LogEntryType.SUCCESS, None)
    logger._debug_log("go", LogEntryType.PHASE_START, "planning")
    logger._debug_log("ran", LogEntryType.TOOL_END, "coding", tool_name="Bash")
    logger._debug_log("plain", LogEntryType.TEXT, "coding", extra=1)

    assert debug_calls == [
        ("debug_error", "[coding] boom", {}),
        ("debug_success", "yay", {}),
        ("debug_info", "[planning] go", {}),
        ("debug", "[coding][Bash] ran", {"level": 2}),
        ("debug", "[coding] plain", {"extra": 1}),
    ]


def test_debug_without_phase_keeps_the_tool_prefix(
    tmp_path: Path, debug_calls: list
) -> None:
    TaskLogger(tmp_path, emit_markers=False)._debug_log(
        "x", LogEntryType.TOOL_START, None, tool_name="Read"
    )
    assert debug_calls == [("debug", "[Read] x", {"level": 2})]


# --------------------------------------------------------------------------
# Logger entry points
# --------------------------------------------------------------------------


def test_log_success_and_subphase_print(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    logger = TaskLogger(tmp_path, emit_markers=False)
    logger.log_success("all good", LogPhase.CODING)
    logger.start_subphase("\x1b[1mDISCOVERY\x1b[0m", LogPhase.PLANNING)

    out = capsys.readouterr().out
    assert "--- DISCOVERY ---" in out
    coding = _entries(logger, LogPhase.CODING)
    assert coding[-1]["type"] == LogEntryType.SUCCESS.value
    planning = _entries(logger, LogPhase.PLANNING)
    assert planning[-1]["subphase"] == "DISCOVERY"


def test_tool_end_trims_long_result_and_detail(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    logger = TaskLogger(tmp_path, emit_markers=False)
    logger.tool_end(
        "Bash",
        success=False,
        result="r" * 400,
        detail="d" * 20000,
        print_to_console=True,
    )
    entry = _entries(logger, LogPhase.CODING)[-1]
    assert entry["content"].startswith("[Bash] Error")
    assert entry["detail"].startswith("d" * 10240)
    assert "[truncated - full output was 20000 chars]" in entry["detail"]
    out = capsys.readouterr().out
    assert "   [Error] " + "r" * 297 + "..." in out


def test_tool_end_prints_status_alone_without_result(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    TaskLogger(tmp_path, emit_markers=False).tool_end("Read", print_to_console=True)
    assert "   [Done]\n" in capsys.readouterr().out


def test_clear_starts_a_fresh_storage(tmp_path: Path) -> None:
    logger = TaskLogger(tmp_path, emit_markers=False)
    logger.log("kept on disk", print_to_console=False)
    before = logger.storage
    logger.clear()
    assert logger.storage is not before
    # A new storage reads back what the old one saved.
    assert _entries(logger, LogPhase.CODING)[-1]["content"] == "kept on disk"


# --------------------------------------------------------------------------
# Storage
# --------------------------------------------------------------------------


def test_unreadable_log_file_starts_empty(tmp_path: Path) -> None:
    (tmp_path / "task_logs.json").write_text("{not json", encoding="utf-8")
    storage = LogStorage(tmp_path)
    assert storage.get_data()["spec_id"] == tmp_path.name
    assert load_task_logs(tmp_path) is None


def test_save_failure_is_reported_and_leaves_no_temp_file(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    storage_module = importlib.import_module("task_logger.storage")
    storage = LogStorage(tmp_path)

    def refuse(src: str, dst: object) -> None:
        raise PermissionError("busy")

    monkeypatch.setattr(storage_module.os, "replace", refuse)
    storage.save()

    assert "Warning: Failed to save task logs: busy" in capsys.readouterr().err
    assert list(tmp_path.glob(".task_logs_*.tmp")) == []


def test_save_failure_when_temp_file_already_gone(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    storage_module = importlib.import_module("task_logger.storage")
    storage = LogStorage(tmp_path)

    def vanish_then_fail(src: str, dst: object) -> None:
        Path(src).unlink()
        raise OSError("gone")

    monkeypatch.setattr(storage_module.os, "replace", vanish_then_fail)
    storage.save()
    assert "gone" in capsys.readouterr().err


def test_entries_for_an_unknown_phase_create_it(tmp_path: Path) -> None:
    logger = TaskLogger(tmp_path, emit_markers=False)
    entry = importlib.import_module("task_logger.models").LogEntry(
        timestamp="t", type="text", content="hello", phase="review"
    )
    logger.storage.add_entry(entry)
    logger.storage.add_entries([entry])
    phase = logger.get_logs()["phases"]["review"]
    assert phase["status"] == "active"
    assert [e["content"] for e in phase["entries"]] == ["hello", "hello"]


def test_bulk_entries_create_a_completed_phase(tmp_path: Path) -> None:
    storage = LogStorage(tmp_path)
    entry = importlib.import_module("task_logger.models").LogEntry(
        timestamp="t", type="text", content="old run", phase="review"
    )
    storage.add_entries([entry])
    assert storage.get_data()["phases"]["review"]["status"] == "completed"


def test_marker_that_cannot_be_serialised_is_dropped(
    capsys: pytest.CaptureFixture[str],
) -> None:
    emit_marker("TOOL_START", {"bad": object()})
    assert capsys.readouterr().out == ""


def test_path_update_without_a_logger_does_nothing() -> None:
    utils = importlib.import_module("task_logger.utils")
    utils.clear_task_logger()
    utils.update_task_logger_path(Path("anywhere"))
    assert utils.get_task_logger() is None


# --------------------------------------------------------------------------
# Re-import from conversation transcripts: what is skipped
# --------------------------------------------------------------------------


def test_read_jsonl_skips_blank_corrupt_and_non_object_lines(tmp_path: Path) -> None:
    path = tmp_path / "conversation.x.jsonl"
    path.write_text('\n{"a": 1}\n{oops\n[1, 2]\n', encoding="utf-8")
    assert _read_jsonl(path) == [{"a": 1}]
    assert _read_jsonl(tmp_path / "missing.jsonl") == []


def test_entry_conversion_skips_odd_blocks_and_keeps_tool_results() -> None:
    entries = _entry_to_log_entries(
        {
            "role": "assistant",
            "phase": "qa",
            "provider": "ollama",
            "model": "m",
            "content": [
                "not a block",
                {"type": "text", "text": "   "},
                {"type": "tool_result", "tool_name": "Read", "content": "body"},
                {"type": "tool_result", "content": [{"type": "text", "text": "j"}]},
            ],
        }
    )
    assert [(e.type, e.content, e.detail, e.phase) for e in entries] == [
        (LogEntryType.TOOL_END.value, "Read", "body", "validation"),
        (
            LogEntryType.TOOL_END.value,
            "tool",
            json.dumps([{"type": "text", "text": "j"}]),
            "validation",
        ),
    ]


def test_rebuild_skips_files_that_give_nothing(tmp_path: Path) -> None:
    def write(name: str, rows: list[dict]) -> None:
        (tmp_path / name).write_text(
            "".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8"
        )

    # Legacy single transcript and its archive are not per-model logs.
    write("conversation.jsonl.migrated", [{"provider": "p", "model": "m"}])
    (tmp_path / "conversation.empty.jsonl").write_text("", encoding="utf-8")
    write("conversation.anon.jsonl", [{"role": "assistant", "content": []}])
    write(
        "conversation.user-only.jsonl",
        [
            {
                "provider": "p",
                "model": "m",
                "role": "user",
                "content": [{"type": "text", "text": "prompt"}],
            }
        ],
    )
    assert rebuild_task_logs_from_conversations(tmp_path, update_combined=False) == []
    assert not (tmp_path / "task_logs.json").exists()
