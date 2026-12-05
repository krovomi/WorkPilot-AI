"""Edges of the small foundation helpers that no caller's test reaches."""

from __future__ import annotations

import io
import json
import os
import sys

import pytest
from foundation import file_utils, model_config, phase_event, plan_forecast

# ---------------------------------------------------------------------------
# model_config: UTILITY_THINKING_BUDGET
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("raw", "budget"),
    [("", None), ("0", None), ("2048", 2048), ("-5", 1024), ("lots", 1024)],
)
def test_the_utility_thinking_budget(monkeypatch, raw, budget):
    monkeypatch.setenv("UTILITY_MODEL_ID", "utility-model")
    monkeypatch.setenv("UTILITY_THINKING_BUDGET", raw)
    assert model_config.get_utility_model_config() == ("utility-model", budget)


def test_the_default_utility_model(monkeypatch):
    monkeypatch.delenv("UTILITY_MODEL_ID", raising=False)
    monkeypatch.delenv("UTILITY_THINKING_BUDGET", raising=False)
    assert model_config.get_utility_model_config("m") == ("m", None)


# ---------------------------------------------------------------------------
# file_utils.atomic_write: nothing half-written is left behind
# ---------------------------------------------------------------------------


def test_a_temp_file_that_cannot_be_opened_is_removed(tmp_path, monkeypatch):
    target = tmp_path / "plan.json"

    def fdopen(*_args, **_kwargs):
        raise LookupError("unknown encoding")

    monkeypatch.setattr(file_utils.os, "fdopen", fdopen)
    with pytest.raises(LookupError):
        with file_utils.atomic_write(target):
            pass  # pragma: no cover - never entered
    assert list(tmp_path.iterdir()) == []


def test_a_failed_write_whose_cleanup_fails_still_raises_the_write_error(
    tmp_path, monkeypatch, caplog
):
    target = tmp_path / "plan.json"
    real_unlink = os.unlink

    def unlink(path, *args, **kwargs):
        if ".plan.json.tmp." in str(path):
            raise PermissionError("locked")
        return real_unlink(path, *args, **kwargs)

    monkeypatch.setattr(file_utils.os, "unlink", unlink)
    with pytest.raises(RuntimeError, match="disk full"):
        with file_utils.atomic_write(target) as handle:
            handle.write("{")
            raise RuntimeError("disk full")
    assert not target.exists()
    assert "Failed to cleanup temp file" in caplog.text


# ---------------------------------------------------------------------------
# plan_forecast
# ---------------------------------------------------------------------------


def test_the_files_one_subtask_declares():
    subtask = {
        "files_to_modify": "a.py",
        "files_to_create": [{"path": "b.py"}, {"file": "c.py"}, " a.py ", {}, 3],
    }
    assert plan_forecast.subtask_files(subtask) == ["a.py", "b.py", "c.py"]
    assert plan_forecast.subtask_files("not a subtask") == []


@pytest.mark.parametrize("plan", [[], {"phases": "none"}])
def test_a_plan_that_is_not_a_plan_forecasts_nothing(tmp_path, plan):
    (tmp_path / plan_forecast.PLAN_FILE).write_text(json.dumps(plan), encoding="utf-8")
    assert plan_forecast.planned_files(tmp_path) is None


def test_no_spec_dir_no_forecast():
    assert plan_forecast.planned_files(None) is None
    assert plan_forecast.planned_files("") is None


# ---------------------------------------------------------------------------
# phase_event.emit_phase
# ---------------------------------------------------------------------------


def _payload(capsys) -> dict:
    line = capsys.readouterr().out.strip()
    return json.loads(line.removeprefix(phase_event.PHASE_MARKER_PREFIX))


@pytest.mark.parametrize(("given", "sent"), [(-4, 0), (250, 100)])
def test_progress_is_kept_within_bounds(capsys, given, sent):
    phase_event.emit_phase("coding", progress=given)
    assert _payload(capsys)["progress"] == sent


def test_a_rate_limit_pause_says_when_and_which_profile(capsys):
    phase_event.emit_phase(
        phase_event.ExecutionPhase.RATE_LIMIT_PAUSED,
        reset_timestamp=1_800_000_000,
        profile_id="p2",
    )
    payload = _payload(capsys)
    assert payload["reset_timestamp"] == 1_800_000_000
    assert payload["profile_id"] == "p2"


class _DeadStream(io.StringIO):
    def write(self, _text):
        raise OSError("closed")


def test_a_failed_emit_is_reported_on_stderr_in_debug(monkeypatch):
    def broken_print(*_args, **_kwargs):
        raise OSError("pipe")

    stderr = io.StringIO()
    monkeypatch.setattr(phase_event, "_DEBUG", True)
    monkeypatch.setattr("builtins.print", broken_print)
    monkeypatch.setattr(sys, "stderr", stderr)
    phase_event.emit_phase("coding")
    assert "[phase_event] emit failed: pipe" in stderr.getvalue()

    monkeypatch.setattr(sys, "stderr", _DeadStream())
    phase_event.emit_phase("coding")  # nothing left to tell: silent
