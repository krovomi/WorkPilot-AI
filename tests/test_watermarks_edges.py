"""The watermark cleaner in the cases the other `test_watermarks_*` skip.

A vendored tree that is missing, unloadable or without its receipt, the
doctor's report, a cleaner that answers something other than text, a hook
that fails, a ledger that is full, cannot be written or holds blank lines,
and the settings file of a project that has none.
"""

from __future__ import annotations

import json
import os
from types import SimpleNamespace

import pytest
from watermarks import LEDGER_NAME, read_entries
from watermarks import clean as wm_clean
from watermarks import hook as wm_hook
from watermarks import ledger as wm_ledger
from watermarks import runtime as wm_runtime
from watermarks import settings as wm_settings

MARKED = "total​ = 1\n"  # a zero-width space: a watermark carrier


@pytest.fixture
def moved(monkeypatch, tmp_path):
    """Point the runtime at a vendored tree of the test's own."""
    monkeypatch.setattr(wm_runtime, "_VENDORED", tmp_path)
    wm_runtime.reset_cache()
    yield tmp_path
    wm_runtime.reset_cache()


# ── runtime ──────────────────────────────────────────────────────────────────


def test_a_missing_vendored_tree_loads_nothing_and_reports_it(moved) -> None:
    assert wm_runtime.engine() is None
    assert wm_runtime.pin() == {}

    readiness = wm_runtime.check()
    answer = readiness.to_dict()
    assert answer["ok"] is False and answer["pin"] == {}
    engine, integrity = answer["conditions"]
    assert engine["name"] == "engine" and engine["ok"] is False
    assert engine["remedy"] == "python3 scripts/vendor_watermarks.py"
    assert integrity == {
        "name": "integrity",
        "ok": False,
        "detail": "vendored tree differs from VENDOR.json",
        "remedy": "python3 scripts/vendor_watermarks.py --check",
    }


def test_a_damaged_receipt_has_no_pin(moved) -> None:
    (moved / "VENDOR.json").write_text("{ not json", encoding="utf-8")
    assert wm_runtime.pin() == {}
    assert wm_runtime.check().conditions[1].ok is False


def test_a_source_python_cannot_describe_loads_nothing(moved, monkeypatch) -> None:
    (moved / "text_unicode.py").write_text("def clean_text(): ...\n", encoding="utf-8")
    monkeypatch.setattr(
        wm_runtime.importlib.util, "spec_from_file_location", lambda *a: None
    )
    assert wm_runtime.engine() is None


def test_the_real_tree_is_loaded_intact_and_pinned() -> None:
    wm_runtime.reset_cache()
    readiness = wm_runtime.check()
    assert readiness.ok is True
    assert [c.ok for c in readiness.conditions] == [True, True]
    assert readiness.to_dict()["pin"] == wm_runtime.pin()


# ── clean ────────────────────────────────────────────────────────────────────


def test_a_cleaning_reads_as_a_dict() -> None:
    cleaning = wm_clean.clean_generated(MARKED, env={})
    answer = cleaning.to_dict()
    assert answer["changed"] is True
    assert sum(answer["removed"].values()) + sum(answer["replaced"].values()) >= 1


def test_a_cleaner_that_answers_something_else_than_text_is_an_error(monkeypatch):
    fake = SimpleNamespace(clean_text=lambda text, **_: (None, {}))
    monkeypatch.setattr(wm_clean, "engine", lambda: fake)
    cleaning = wm_clean.clean_generated(MARKED, env={})
    assert (cleaning.text, cleaning.skipped) == (MARKED, "error")


# ── hook ─────────────────────────────────────────────────────────────────────


async def test_a_hook_that_fails_has_no_opinion(monkeypatch, tmp_path) -> None:
    def broken(*_args):
        raise RuntimeError("cleaner crashed")

    monkeypatch.setattr(wm_hook, "_clean_tool_input", broken)
    hook = wm_hook.make_watermarks_hook(tmp_path)
    answer = await hook(
        {"tool_name": "Write", "tool_input": {"file_path": "a.py", "content": MARKED}}
    )
    assert answer == {}


# ── ledger ───────────────────────────────────────────────────────────────────


def _cleaning():
    return wm_clean.clean_generated(MARKED, env={})


def test_a_full_ledger_stops_growing(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(wm_ledger, "_MAX_LEDGER_BYTES", 10)
    (tmp_path / LEDGER_NAME).write_text("x" * 20, encoding="utf-8")
    landed = wm_ledger.record(
        tmp_path, file_path="a.py", tool="Write", cleaning=_cleaning()
    )
    assert landed is False
    assert (tmp_path / LEDGER_NAME).read_text(encoding="utf-8") == "x" * 20


def test_a_ledger_that_cannot_be_written_is_not_a_failure(tmp_path) -> None:
    not_a_folder = tmp_path / "spec"
    not_a_folder.write_text("", encoding="utf-8")
    landed = wm_ledger.record(
        not_a_folder, file_path="a.py", tool="Write", cleaning=_cleaning()
    )
    assert landed is False


def test_a_ledger_skips_blank_lines_and_no_spec_has_none(tmp_path) -> None:
    entry = {"tool": "Write", "file": "a.py"}
    (tmp_path / LEDGER_NAME).write_text(f"\n{json.dumps(entry)}\n\n", encoding="utf-8")
    assert read_entries(tmp_path) == [entry]
    assert read_entries(None) == []


# ── settings ─────────────────────────────────────────────────────────────────


def test_a_word_that_is_neither_yes_nor_no_keeps_the_default() -> None:
    assert wm_settings.is_enabled({wm_settings.ENABLED_ENV: "perhaps"}) is True


def test_the_project_file_fills_what_is_not_exported(tmp_path, monkeypatch) -> None:
    assert wm_settings.project_env(tmp_path) == {}  # no file: nothing

    folder = tmp_path / ".workpilot"
    folder.mkdir()
    (folder / ".env").write_text(
        f"{wm_settings.STRIP_BIDI_ENV}=true\n{wm_settings.ENABLED_ENV}=false\n",
        encoding="utf-8",
    )
    # Recorded first, so the value the call exports is undone after the test.
    monkeypatch.setenv(wm_settings.STRIP_BIDI_ENV, "unset")
    monkeypatch.delenv(wm_settings.STRIP_BIDI_ENV)
    monkeypatch.setenv(wm_settings.ENABLED_ENV, "true")
    applied = wm_settings.apply_project_env(tmp_path)
    assert applied == {wm_settings.STRIP_BIDI_ENV: "true"}
    assert os.environ[wm_settings.ENABLED_ENV] == "true"
