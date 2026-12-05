"""rtk in the cases `test_rtk_rewrite.py` does not play.

A version line that holds odd tokens, a binary that cannot be started, the
doctor's report in each state, the hook's quiet answers, the unwrap of rtk's
own flags, the settings file's comments, the savings ledger read through a
stand-in `rtk gain`, and the status route.
"""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

import pytest
import rtk
from rtk import api as rtk_api
from rtk import hook as rtk_hook
from rtk import rewrite as rtk_rewrite
from rtk import runtime as rtk_runtime
from rtk import settings as rtk_settings
from rtk import stats as rtk_stats

from tests.rtk_fake import IDENTITY, write_fake_rtk


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    for key in (
        "RTK_ENABLED",
        "RTK_MODEL_FACING",
        "RTK_DISABLED",
        "WORKPILOT_RTK_PATH",
    ):
        monkeypatch.delenv(key, raising=False)
    rtk_runtime.reset_cache()
    yield
    rtk_runtime.reset_cache()


@pytest.fixture
def installed(tmp_path, monkeypatch):
    def _install(**kwargs) -> Path:
        script = write_fake_rtk(tmp_path, **kwargs)
        monkeypatch.setenv("WORKPILOT_RTK_PATH", str(script))
        rtk_runtime.reset_cache()
        return script

    return _install


def _no_rtk(monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("WORKPILOT_RTK_PATH", str(tmp_path / "nowhere" / "rtk"))
    rtk_runtime.reset_cache()


def _refuse(*_args, **_kwargs):
    raise OSError("cannot start")


# ── runtime ──────────────────────────────────────────────────────────────────


def test_no_binary_has_no_version(monkeypatch, tmp_path) -> None:
    _no_rtk(monkeypatch, tmp_path)
    assert rtk_runtime.rtk_version() is None


def test_a_binary_that_cannot_start_has_no_version(installed, monkeypatch) -> None:
    installed()
    monkeypatch.setattr(rtk_runtime.subprocess, "run", _refuse)
    assert rtk_runtime.rtk_version() is None


def test_a_version_line_skips_odd_tokens_and_pads_a_short_version(installed):
    installed(version="rtk a.b 0.48")
    assert rtk_runtime.rtk_version() == (0, 48, 0)


def test_the_doctor_of_a_machine_without_rtk(monkeypatch, tmp_path) -> None:
    _no_rtk(monkeypatch, tmp_path)
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path))
    report = rtk.doctor()
    assert report.state == "absent"
    answer = report.to_dict()
    assert answer["installed"] is False and answer["version"] == ""
    install = next(check for check in answer["checks"] if check["name"] == "install")
    assert install == {
        "name": "install",
        "ok": False,
        "detail": "rtk is not on PATH",
        "remedy": "brew install rtk  ·  https://github.com/rtk-ai/rtk#installation",
    }


def test_the_doctor_of_rtk_turned_off(installed, monkeypatch, tmp_path) -> None:
    installed()
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path))
    report = rtk.doctor({"RTK_ENABLED": "false"})
    assert report.state == "disabled"
    enabled = next(check for check in report.checks if check.name == "enabled")
    assert enabled.detail == "RTK_ENABLED=false"


def test_the_doctor_says_whether_the_terminal_hook_is_installed(
    installed, monkeypatch, tmp_path
) -> None:
    installed()
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path))
    assert rtk.doctor({}).state == "degraded"  # no settings file: no hook

    settings = tmp_path / ".claude" / "settings.json"
    settings.parent.mkdir()
    settings.write_text('{"hooks": {"PreToolUse": "rtk hook"}}', encoding="utf-8")
    report = rtk.doctor({})
    assert report.state == "active"
    assert report.to_dict()["version"] == "0.48.0"


# ── hook ─────────────────────────────────────────────────────────────────────


async def test_the_hook_leaves_an_empty_or_unchanged_command_alone(installed):
    installed(rewrite=IDENTITY)
    for command in ("   ", "git status"):
        answer = await rtk_hook.rtk_rewrite_hook(
            {"tool_name": "Bash", "tool_input": {"command": command}}
        )
        assert answer == {}


async def test_a_hook_that_fails_has_no_opinion(installed, monkeypatch) -> None:
    installed()

    def broken(_command):
        raise RuntimeError("rewrite crashed")

    monkeypatch.setattr(rtk_hook, "rewrite_command", broken)
    answer = await rtk_hook.rtk_rewrite_hook(
        {"tool_name": "Bash", "tool_input": {"command": "git status"}}
    )
    assert answer == {}


# ── rewrite ──────────────────────────────────────────────────────────────────


def test_a_rewrite_is_ok_when_it_changed() -> None:
    assert rtk.Rewrite(command="rtk ls", changed=True).ok is True
    assert rtk.Rewrite(command="ls", changed=False).ok is False


def test_a_rewrite_that_times_out_or_cannot_start_runs_the_command(
    installed, monkeypatch
) -> None:
    installed()

    def slow(*_args, **kwargs):
        raise subprocess.TimeoutExpired("rtk", kwargs.get("timeout", 1))

    monkeypatch.setattr(rtk_rewrite.subprocess, "run", slow)
    timed_out = rtk_rewrite.rewrite_command("git status")
    assert (timed_out.command, timed_out.reason) == ("git status", "timeout")

    monkeypatch.setattr(rtk_rewrite.subprocess, "run", _refuse)
    refused = rtk_rewrite.rewrite_command("git status")
    assert (refused.changed, refused.reason) == (False, "rtk rewrite failed")


@pytest.mark.parametrize(
    ("command", "unwrapped"),
    [
        ("", ""),
        ("   ", "   "),
        ("rtk -v", "rtk"),
        ("rtk -u git status", "git status"),
    ],
)
def test_unwrapping_skips_rtks_own_flags(command, unwrapped) -> None:
    assert rtk.unwrap_rtk(command) == unwrapped


# ── settings ─────────────────────────────────────────────────────────────────


def test_a_word_that_is_neither_yes_nor_no_keeps_the_default() -> None:
    assert rtk_settings.is_enabled({"RTK_ENABLED": "maybe"}) is True


def test_the_project_file_skips_comments_and_fills_what_is_not_exported(
    tmp_path, monkeypatch
) -> None:
    assert rtk_settings.project_env(tmp_path) == {}  # no file: nothing
    folder = tmp_path / ".workpilot"
    folder.mkdir()
    (folder / ".env").write_text(
        "# rtk\n\nnot a setting\nRTK_ENABLED=false\nRTK_MODEL_FACING='no'\n",
        encoding="utf-8",
    )
    monkeypatch.setenv("RTK_ENABLED", "true")
    # Recorded first, so the value the call exports is undone after the test.
    monkeypatch.setenv("RTK_MODEL_FACING", "unset")
    monkeypatch.delenv("RTK_MODEL_FACING")
    applied = rtk_settings.apply_project_env(tmp_path)
    assert applied == {"RTK_MODEL_FACING": "no"}
    assert os.environ["RTK_MODEL_FACING"] == "no"
    assert os.environ["RTK_ENABLED"] == "true"


# ── savings ──────────────────────────────────────────────────────────────────


class _Gain:
    """A stand-in `rtk gain --format json`, answering as told."""

    def __init__(self, stdout: str = "", returncode: int = 0, raises=None):
        self.stdout, self.returncode, self.raises = stdout, returncode, raises
        self.calls: list[tuple[list[str], str | None]] = []

    def __call__(self, argv, **kwargs):
        self.calls.append((argv, kwargs.get("cwd")))
        if self.raises is not None:
            raise self.raises
        return subprocess.CompletedProcess(argv, self.returncode, self.stdout, "")


@pytest.fixture
def gain(monkeypatch):
    monkeypatch.setattr(rtk_stats, "is_usable", lambda: True)
    monkeypatch.setattr(rtk_stats, "rtk_binary", lambda: "rtk")

    def _install(**kwargs) -> _Gain:
        fake = _Gain(**kwargs)
        monkeypatch.setattr(rtk_stats.subprocess, "run", fake)
        return fake

    return _install


def test_savings_are_read_for_the_project(gain, tmp_path) -> None:
    summary = {
        "total_commands": 12,
        "total_input": 4000,
        "total_output": 1000,
        "total_saved": 3000,
        "avg_savings_pct": 74.96,
    }
    fake = gain(stdout=json.dumps({"summary": summary}))
    savings = rtk.read_savings(tmp_path)
    assert fake.calls == [
        (["rtk", "gain", "--format", "json", "--project"], str(tmp_path))
    ]
    assert savings.saved_tokens == 750
    assert savings.to_dict() == {
        "available": True,
        "commands": 12,
        "inputBytes": 4000,
        "outputBytes": 1000,
        "savedBytes": 3000,
        "savedTokens": 750,
        "averagePct": 75.0,
        "reason": "",
    }


def test_savings_for_everything_and_an_empty_ledger(gain) -> None:
    fake = gain(stdout="")
    savings = rtk.read_savings()
    assert fake.calls == [(["rtk", "gain", "--format", "json"], None)]
    assert savings.available and savings.commands == 0


@pytest.mark.parametrize(
    ("answer", "reason"),
    [
        ({"raises": OSError("gone")}, "rtk gain could not be read"),
        ({"returncode": 2}, "rtk gain returned no data"),
        ({"stdout": "not json"}, "rtk gain output was not readable"),
        ({"stdout": "[1, 2]"}, "rtk gain output was not readable"),
    ],
)
def test_savings_that_cannot_be_read_say_why(gain, answer, reason) -> None:
    gain(**answer)
    savings = rtk.read_savings()
    assert (savings.available, savings.reason) == (False, reason)


def test_no_usable_rtk_has_no_savings(monkeypatch) -> None:
    monkeypatch.setattr(rtk_stats, "is_usable", lambda: False)
    assert rtk.read_savings().reason == "rtk is not available here"


# ── the status route ─────────────────────────────────────────────────────────


@pytest.fixture
def local(monkeypatch):
    monkeypatch.setattr(rtk_api, "server_mode_roots", lambda: None)


def test_the_status_reports_readiness_and_savings(local, monkeypatch, tmp_path):
    seen: list[dict] = []

    def doctor(env):
        seen.append(env)
        return rtk.Report(installed=False, enabled=True)

    monkeypatch.setattr(rtk_api, "doctor", doctor)
    monkeypatch.setattr(
        rtk_api, "read_savings", lambda *a: rtk.Savings(available=False, reason="x")
    )
    folder = tmp_path / ".workpilot"
    folder.mkdir()
    (folder / ".env").write_text("RTK_MODEL_FACING=false\n", encoding="utf-8")
    monkeypatch.delenv("RTK_MODEL_FACING", raising=False)

    answer = rtk_api.rtk_status(str(tmp_path))
    assert answer["success"] is True
    assert answer["status"]["readiness"]["installed"] is False
    assert answer["status"]["savings"]["reason"] == "x"
    assert seen[0]["RTK_MODEL_FACING"] == "false"

    assert rtk_api.rtk_status()["success"] is True


def test_the_status_refuses_a_path_it_may_not_open(local, tmp_path) -> None:
    answer = rtk_api.rtk_status(str(tmp_path / ".." / "elsewhere"))
    assert answer["success"] is False and "elsewhere" not in answer["error"]


def test_the_status_is_desktop_only(monkeypatch, tmp_path) -> None:
    monkeypatch.setattr(rtk_api, "server_mode_roots", lambda: [tmp_path])
    assert rtk_api.rtk_status() == rtk_api._DESKTOP_ONLY


def test_a_status_that_fails_is_an_answer(local, monkeypatch) -> None:
    def broken(_env):
        raise RuntimeError("/secret/path")

    monkeypatch.setattr(rtk_api, "doctor", broken)
    answer = rtk_api.rtk_status()
    assert answer == {"success": False, "error": "An internal error has occurred."}
