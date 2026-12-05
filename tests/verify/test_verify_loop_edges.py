"""The verify loop when a step of it says no.

`test_verify_loop_paths.py` runs whole loops on a real page; here each step
meets what can stop it: a browser that cannot open, a launch that failed
without a word, a Windows app with no window, a run folder that cannot be
cleared, a git that cannot answer, a learning step that fails, and a loop
that crashes outright. The loop answers each with a record, never an
exception.
"""

from __future__ import annotations

import asyncio
from pathlib import Path

import pytest
from verify import loop
from verify.detect import Detection, Target
from verify.launch import LaunchResult
from verify.loop import EVENTS_FILE, LoopOptions, run_verify_loop
from verify.scenario import TRACE_FILE
from verify.settings import VerifySettings


@pytest.fixture(autouse=True)
def _no_brain(tmp_path, monkeypatch):
    monkeypatch.setenv("BRAIN_ENABLED", "false")
    monkeypatch.setenv("WORKPILOT_BRAIN_DIR", str(tmp_path / "brain"))


class _NoBrowser:
    available = False


class _Toolbox:
    """The verify tools as the loop sees them, with nothing launched."""

    def __init__(self, base: Path, *, running: bool = False, url: str = "") -> None:
        self.base = base
        self._running = running
        self._url = url
        self.calls: list[tuple[str, dict]] = []
        self._current_url = ""

    async def browser(self, _target=None):
        return _NoBrowser()

    def window_title(self) -> str:
        return ""

    def running(self, _target) -> bool:
        return self._running

    def url_of(self, _target) -> str:
        return self._url

    async def call(self, name: str, args: dict) -> str:
        self.calls.append((name, args))
        return "ok"


def test_a_browser_that_cannot_open_reports_no_page_error(monkeypatch, tmp_path):
    async def answers(_target, _url):
        return True

    monkeypatch.setattr(loop, "_page_answers", answers)
    web = Target(kind="web-frontend", name="web")
    errors = asyncio.run(
        loop._browser_errors(_Toolbox(tmp_path), web, "http://127.0.0.1:5173/")
    )
    assert errors == []


def test_a_launch_that_failed_without_a_word_is_an_error_and_ends_the_last_round(
    monkeypatch, tmp_path
):
    def silent(target, project, base, **_kwargs):
        return LaunchResult(target=target.name, status="exited")

    monkeypatch.setattr(loop, "launch", silent)
    api = Target(kind="backend-api", name="api")
    logs: list[str] = []
    result, errors, rounds = asyncio.run(
        loop._launch_and_fix(
            api,
            tmp_path,
            None,
            tmp_path,
            VerifySettings(max_rounds=1),
            _Toolbox(tmp_path),
            None,
            LoopOptions(log=logs.append),
        )
    )
    assert result.status == "exited"
    assert [(e.kind, e.message, e.source) for e in errors] == [
        ("launch", "launch exited", "launch")
    ]
    assert rounds == []
    assert logs == ["verify: launching api (round 1)"]


@pytest.mark.parametrize("running", [True, False])
def test_a_windows_app_is_captured_only_while_its_window_shows(running, tmp_path):
    toolbox = _Toolbox(tmp_path, running=running)
    app = Target(kind="windows-app", name="Orders")
    web = Target(kind="web-frontend", name="web")  # launched, but no URL
    record: dict = {}
    logs: list[str] = []
    asyncio.run(
        loop._deterministic_evidence(
            record, toolbox, [app, web], VerifySettings(), LoopOptions(log=logs.append)
        )
    )
    if running:
        assert toolbox.calls == [
            (
                "verify_screenshot",
                {"label": "Orders final state", "target": "Orders"},
            )
        ]
        assert logs == ["verify: capture of Orders's window"]
    else:
        assert toolbox.calls == [] and logs == []
    assert record == {}


def _project(tmp_path: Path) -> tuple[Path, Path]:
    root = tmp_path / "shop"
    spec = root / ".workpilot" / "specs" / "001-orders"
    spec.mkdir(parents=True)
    return root, spec


def test_a_run_folder_that_cannot_be_cleared_does_not_stop_the_run(tmp_path):
    root, spec = _project(tmp_path)
    # The event log is a folder: it cannot be unlinked.
    (spec / "verify" / EVENTS_FILE).mkdir(parents=True)
    logs: list[str] = []
    record = asyncio.run(
        run_verify_loop(root, spec, None, LoopOptions(log=logs.append))
    )
    assert f"verify: could not clear {EVENTS_FILE}" in logs
    assert record["status"] == "not-applicable"


class _Quiet:
    """A toolbox for a run whose targets are all phones."""

    _browser = None
    changed_files: list = []
    _detection = None

    def __init__(self, base: Path) -> None:
        self.base = base

    def running(self, _target) -> bool:
        return False

    async def save_trace(self) -> None:
        return None


@pytest.fixture
def phone_run(tmp_path, monkeypatch):
    """A run with one phone target that verifies, and no app to launch."""
    import verify.mobile as verify_mobile_module
    import verify.tools as verify_tools

    root, spec = _project(tmp_path)
    phone = Target(kind="mobile", name="app", platforms=["android"])
    monkeypatch.setattr(loop, "detect_targets", lambda *_a: Detection(targets=[phone]))
    monkeypatch.setattr(
        verify_tools, "toolbox_for", lambda project, spec_dir: _Quiet(spec / "verify")
    )

    async def nothing(*_args):
        return None

    monkeypatch.setattr(verify_tools, "close_toolboxes", nothing)

    def verify_mobile(project, spec_dir, base, platforms, *, build):
        # The phone run leaves its trace, as a browser run would.
        (base / TRACE_FILE).write_text("{}", encoding="utf-8")
        return [verify_mobile_module.PlatformVerification("android", "verified")]

    monkeypatch.setattr(verify_mobile_module, "verify_mobile", verify_mobile)
    return root, spec


def test_a_git_that_cannot_answer_and_a_failed_learning_keep_the_verdict(
    phone_run, monkeypatch
):
    import verify.git as verify_git
    import verify.learn as verify_learn

    def no_git(_project):
        raise RuntimeError("not a git repository")

    def no_recipe(_project, _record):
        raise OSError("read-only")

    monkeypatch.setattr(verify_git, "head_sha", no_git)
    monkeypatch.setattr(verify_learn, "save_recipe", no_recipe)
    root, spec = phone_run
    record = asyncio.run(
        run_verify_loop(root, spec, None, LoopOptions(changed_files=["lib/a.dart"]))
    )
    assert record["mobile"][0]["status"] == "verified"
    assert record["trace"] == str(spec / "verify" / TRACE_FILE)
    assert record["head"] == "" and "fingerprint" not in record
    assert record["learned"] == {}
    assert record["changed_files"] == ["lib/a.dart"]


def test_a_loop_that_crashes_reports_why_and_still_cleans_up(phone_run, monkeypatch):
    def broken(_record):
        raise ValueError("no summary")

    monkeypatch.setattr(loop, "_summarise", broken)
    root, spec = phone_run
    record = asyncio.run(run_verify_loop(root, spec, None, LoopOptions()))
    assert record["status"] == "unknown"
    assert record["reason"] == "the verification could not complete: no summary"
    assert record["finished_at"]
