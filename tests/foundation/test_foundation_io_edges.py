"""Steering, traceability, CI log parsing and log redaction when inputs are odd."""

from __future__ import annotations

import logging
from pathlib import Path

import pytest
from foundation import ci_logs, log_redaction, steering, traceability

# ---------------------------------------------------------------------------
# Steering queue
# ---------------------------------------------------------------------------


def test_a_copy_whose_path_cannot_be_resolved_is_still_used(tmp_path, monkeypatch):
    def unresolvable(self, *args, **kwargs):
        raise RuntimeError("symlink loop")

    monkeypatch.setattr(steering.Path, "resolve", unresolvable)
    assert steering._copies((tmp_path, tmp_path)) == [tmp_path]


def test_a_queue_no_copy_can_take_is_an_error(tmp_path, monkeypatch):
    def refuse(*_args, **_kwargs):
        raise PermissionError("read-only")

    monkeypatch.setattr(steering.os, "open", refuse)
    with pytest.raises(OSError, match="not writable"):
        steering.add_message("use the cache", tmp_path, source="desktop")


def test_an_unreadable_queue_has_no_messages(tmp_path):
    (tmp_path / steering.STEERING_FILE).write_bytes(b"\xff\xfe\n")
    assert steering.load_messages(tmp_path) == []


# ---------------------------------------------------------------------------
# Traceability
# ---------------------------------------------------------------------------


def test_no_requirement_means_zero_percent():
    assert traceability.Coverage(applicable=False, reason="none").percent == 0.0


def test_a_plan_with_odd_entries_keeps_the_good_ones():
    plan = {
        "phases": [
            "not a phase",
            {"requirements": "FR-001", "subtasks": ["nope", {"id": "s1"}]},
            {"subtasks": [{"requirements": 42}]},
        ]
    }
    assert traceability.plan_requirement_refs(plan) == {"s1": ("FR-001",)}


def test_an_unwritable_spec_dir_still_returns_the_record(tmp_path, monkeypatch):
    (tmp_path / "spec.md").write_text("- FR-001: export\n", encoding="utf-8")

    def refuse(self, *_args, **_kwargs):
        raise PermissionError("read-only")

    monkeypatch.setattr(Path, "write_text", refuse)
    record = traceability.write_record(tmp_path)
    assert record["spec"] == tmp_path.name


def test_an_unreadable_spec_reads_as_empty(tmp_path):
    (tmp_path / "spec.md").write_bytes(b"\xff\xfe")
    assert traceability._read_text(tmp_path / "spec.md") == ""


# ---------------------------------------------------------------------------
# CI logs
# ---------------------------------------------------------------------------


def test_pnpm_and_maven_errors_are_read():
    log = "\n".join(
        [
            " ERR_PNPM_OUTDATED_LOCKFILE  Cannot install with frozen-lockfile",
            "[ERROR] src/main/java/App.java:[12,5] cannot find symbol",
        ]
    )
    errors = ci_logs.parse_build_errors(log)
    assert [(e.tool, e.code) for e in errors] == [
        ("pnpm", "ERR_PNPM_OUTDATED_LOCKFILE"),
        ("maven", ""),
    ]
    assert errors[1].file == "src/main/java/App.java"
    assert errors[1].line == 12


def test_an_unknown_code_has_no_tool():
    assert ci_logs._tool_for("ZZ9999") == ""


def test_a_long_error_list_says_how_many_are_left_out():
    errors = [ci_logs.BuildError("tsc", f"TS{n}", "bad") for n in range(30)]
    assert ci_logs.render_build_errors(errors, limit=25).endswith("- … 5 more")


# ---------------------------------------------------------------------------
# Log redaction
# ---------------------------------------------------------------------------


def _record(msg: object, args: object) -> logging.LogRecord:
    return logging.LogRecord("t", logging.INFO, __file__, 1, msg, args, None)


def test_a_record_that_cannot_be_rendered_is_let_through():
    record = _record("%d items", ("not a number",))
    assert log_redaction.RedactingFilter().filter(record) is True
    assert record.msg == "%d items"


def test_a_broken_pattern_never_drops_the_record():
    broken = log_redaction.RedactingFilter()
    broken._patterns = [(None, "x")]  # type: ignore[list-item]
    assert broken.filter(_record("hello", None)) is True


def test_redact_text_returns_the_text_when_masking_fails(monkeypatch):
    def broken(self, text):
        raise RuntimeError("bug")

    monkeypatch.setattr(log_redaction.RedactingFilter, "_redact", broken)
    assert log_redaction.redact_text("plain") == "plain"


def test_a_forced_reinstall_replaces_the_filter():
    root = logging.getLogger()
    before = list(root.filters)
    was_installed = any(isinstance(f, log_redaction.RedactingFilter) for f in before)
    try:
        first = log_redaction.install_global_redaction()
        second = log_redaction.install_global_redaction(force_reinstall=True)
        assert second is not first
        assert first not in root.filters
        assert log_redaction.is_installed()
    finally:
        log_redaction.reset_for_tests()
        if was_installed:
            log_redaction.install_global_redaction()
