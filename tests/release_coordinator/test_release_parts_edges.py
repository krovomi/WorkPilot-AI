"""Release Train parts at their edges: the train file's refusals, the gates
(service folder, program, command that cannot start or stop, health URL), the
run store (damaged files, held locks, history) and the calendar and graph."""

from __future__ import annotations

import http.server
import json
import os
import subprocess
import sys
import threading
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[2] / "apps" / "backend"
sys.path.insert(0, str(BACKEND))

from release_coordinator import gates, runs  # noqa: E402
from release_coordinator.gates import (  # noqa: E402
    GateError,
    check_url,
    http_status,
    resolve_program,
    run_command,
    run_step,
    service_folder,
)
from release_coordinator.graph import plan_order  # noqa: E402
from release_coordinator.schedule import conflicts  # noqa: E402
from release_coordinator.train_file import (  # noqa: E402
    Slot,
    Step,
    TrainFileError,
    load,
    parse,
)

# --- the train file ------------------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "message"),
    [
        ("services: [{name: a, depends_on: b}]", "a.depends_on must be a list"),
        (
            "services: [{name: a, deploy: {command: [x], timeout: 0}}]",
            "whole number from 1 to 7200",
        ),
        (
            "services: [{name: a, deploy: {command: [x], retries: true}}]",
            "whole number from 1 to 30",
        ),
        ("services: [{name: a, deploy: {command: [x, {k: v}]}}]", "not text"),
        ("services: [{name: a, smoke: {url: 'ftp://x.test'}}]", "http\\(s\\) address"),
        ("services: [{name: a, deploy: [x]}]", "a.deploy must be a mapping"),
        ("services: [{name: 'A B'}]", "services\\[0\\] needs a name"),
        ("services: [x]", "services\\[0\\] needs a name"),
        ("services: [{name: a, criticality: urgent}]", "high, normal or low"),
        (
            "services: [{name: a, pass_env: ["
            + ", ".join(f"V{i}" for i in range(31))
            + "]}]",
            "more than 30 variables",
        ),
        ("flags: [{provider: manual}]", "flags\\[0\\] needs a key"),
        ("flags: [{key: f, project: 'a b'}]", "project is not a name"),
        ("calendar: [x]", "calendar\\[0\\] must be a mapping"),
        ("calendar: [{environment: prod, at: x}]", "needs a service"),
        ("calendar: [{service: a, at: x}]", "needs an environment"),
        (
            "calendar: [{service: a, environment: prod, at: 'tomorrow'}]",
            "not a date and time",
        ),
        ("calendar: [{service: a, environment: prod}]", "needs at"),
        ("[1, 2]", "must be a mapping"),
        ("environments: [staging]", "environments must be a mapping"),
        ("environments: {'a b': {}}", "is not a name"),
        ("services: {a: 1}", "services must be a list"),
        ("flags: {a: 1}", "must be lists"),
    ],
)
def test_more_train_files_that_do_not_hold(text: str, message: str) -> None:
    with pytest.raises(TrainFileError, match=message):
        parse(text.encode())


def test_numbers_in_a_command_become_text_and_yaml_dates_are_taken() -> None:
    train = parse(
        b"services: [{name: a, deploy: {command: [./d.sh, 3, 1.5]}}]\n"
        b"calendar: [{service: a, environment: production, at: 2026-11-12T14:00:00Z}]\n"
    )
    assert train.services["a"].deploy.command == ["./d.sh", "3", "1.5"]
    assert train.calendar[0].at == datetime(2026, 11, 12, 14, tzinfo=UTC)


def test_an_oversized_train_file_on_disk_is_refused(tmp_path: Path) -> None:
    (tmp_path / "release-train.yaml").write_bytes(b"#" * (64 * 1024 + 1))
    with pytest.raises(TrainFileError, match="64 KB"):
        load(tmp_path)


# --- gates -----------------------------------------------------------------------------


def test_the_service_folder_stays_in_the_project(tmp_path: Path) -> None:
    (tmp_path / "project").mkdir()
    (tmp_path / "sibling").mkdir()
    with pytest.raises(GateError, match="outside the project"):
        service_folder(tmp_path / "project", "../sibling")


def test_a_program_without_suffix_is_found_with_a_windows_one(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(gates, "is_windows", lambda: True)
    (tmp_path / "deploy.cmd").write_text("@echo off\n", encoding="utf-8")
    found = resolve_program("./deploy", tmp_path, tmp_path, {})
    assert Path(found) == (tmp_path / "deploy.cmd").resolve()


def _script(root: Path) -> Step:
    script = root / "deploy.sh"
    script.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    script.chmod(0o755)
    return Step(command=["./deploy.sh"], timeout=5)


def test_a_command_that_cannot_start_says_so(tmp_path: Path) -> None:
    def refuse(*args: object, **kwargs: object) -> subprocess.Popen:
        raise OSError("exec format error")

    result = run_command(
        _script(tmp_path),
        root=tmp_path,
        folder="",
        values={},
        pass_env=[],
        source_env={},
        popen=refuse,
    )
    assert result.status == "error"
    assert result.detail == "the command could not start: OSError"


class _Stuck:
    """A process that never answers, then cannot be read once stopped."""

    pid = 4242
    returncode = None

    def __init__(self, waits: list[bool]) -> None:
        self.waits = waits

    def communicate(self, timeout: float | None = None) -> tuple[bytes, bytes]:
        raise subprocess.TimeoutExpired("deploy", timeout or 0)

    def wait(self, timeout: float | None = None) -> int:
        if self.waits.pop(0):
            return 0
        raise subprocess.TimeoutExpired("deploy", timeout or 0)


def _posix(monkeypatch: pytest.MonkeyPatch) -> None:
    """The POSIX leg on any OS: Windows has neither killpg nor SIGKILL."""
    monkeypatch.setattr(gates, "is_windows", lambda: False)
    monkeypatch.setattr(gates.signal, "SIGKILL", 9, raising=False)


def test_a_stuck_command_is_stopped_even_when_it_ignores_sigterm(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    sent: list[int] = []
    _posix(monkeypatch)
    monkeypatch.setattr(
        gates.os, "killpg", lambda pid, sig: sent.append(sig), raising=False
    )
    # SIGTERM is ignored (wait times out), SIGKILL ends it.
    process = _Stuck([False, True])
    result = run_command(
        _script(tmp_path),
        root=tmp_path,
        folder="",
        values={},
        pass_env=[],
        source_env={},
        popen=lambda *a, **k: process,
    )
    assert result.status == "timeout" and result.output == ""
    assert sent == [gates.signal.SIGTERM, gates.signal.SIGKILL]


def test_a_process_already_gone_is_not_waited_for(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def gone(pid: int, sig: int) -> None:
        raise ProcessLookupError(pid)

    _posix(monkeypatch)
    monkeypatch.setattr(gates.os, "killpg", gone, raising=False)
    process = _Stuck([])
    gates._stop(process)  # type: ignore[arg-type]
    assert process.waits == []


def test_a_url_with_a_placeholder_without_value_is_an_error() -> None:
    step = Step(url="https://{environment}.example.test/health")
    result = check_url(step, {}, fetch=lambda url: 200, sleep=lambda s: None)
    assert result.status == "error" and "no value for {environment}" in result.detail


def _runnable_script(root: Path) -> Step:
    """A deploy script this OS runs: ``./deploy`` finds ``deploy.cmd`` on Windows."""
    if gates.is_windows():
        (root / "deploy.cmd").write_text("@exit /b 0\r\n", encoding="utf-8")
    else:
        script = root / "deploy"
        script.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        script.chmod(0o755)
    return Step(command=["./deploy"], timeout=5)


class _Done:
    pid = 4243
    returncode = 0

    def communicate(self, timeout: float | None = None) -> tuple[bytes, bytes]:
        return b"", b""


def test_a_windows_deploy_script_reaches_cmd_with_its_quotes_intact(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import foundation.platform as fp

    monkeypatch.setattr(gates, "is_windows", lambda: True)
    monkeypatch.setattr(fp, "is_windows", lambda: True)
    monkeypatch.setenv("ComSpec", "cmd.exe")
    monkeypatch.setattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x200, raising=False)
    (tmp_path / "deploy.cmd").write_text("@exit /b 0\n", encoding="utf-8")
    started: list[object] = []
    result = run_command(
        Step(command=["./deploy", "prod"], timeout=5),
        root=tmp_path,
        folder="",
        values={},
        pass_env=[],
        source_env={},
        popen=lambda command, **kwargs: started.append(command) or _Done(),
    )
    script = (tmp_path / "deploy.cmd").resolve()
    # One line, as cmd.exe /s /c needs it: a list would reach it as \"...\".
    assert started == [f'cmd.exe /d /s /c ""{script}" prod"']
    assert result.status == "passed"


def test_a_smoke_step_runs_its_command_then_calls_its_url(tmp_path: Path) -> None:
    step = _runnable_script(tmp_path)
    step.url = "https://smoke.example.test/"
    fetched: list[str] = []
    # The system's own variables only: Windows starts no process without SYSTEMROOT.
    system = {k: os.environ[k] for k in ("PATH", "SYSTEMROOT") if k in os.environ}
    result = run_step(
        step,
        root=tmp_path,
        folder="",
        values={},
        pass_env=[],
        source_env=system,
        fetch=lambda url: fetched.append(url) or 200,
        sleep=lambda s: None,
    )
    assert result.status == "passed" and fetched == ["https://smoke.example.test/"]


class _Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self) -> None:  # noqa: N802 - http.server's name
        codes = {"/ok": 200, "/missing": 404, "/moved": 302}
        self.send_response(codes.get(self.path, 500))
        if self.path == "/moved":
            self.send_header("Location", "/ok")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def log_message(self, *args: object) -> None:
        pass


@pytest.fixture
def server() -> Iterator[str]:
    httpd = http.server.HTTPServer(("127.0.0.1", 0), _Handler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{httpd.server_address[1]}"
    finally:
        httpd.shutdown()
        httpd.server_close()


def test_the_status_a_url_answers_without_following_a_redirect(server: str) -> None:
    assert http_status(f"{server}/ok") == 200
    assert http_status(f"{server}/missing") == 404
    assert http_status(f"{server}/moved") == 302
    port = server.rsplit(":", 1)[1]
    assert http_status(server.replace(port, "1")) == 0


# --- the run store -----------------------------------------------------------------------

RUN_ID = "rt-20261112-140000-abcdef"


def _runs_folder(root: Path) -> Path:
    folder = root / ".workpilot" / "release-train" / "runs"
    folder.mkdir(parents=True)
    return folder


def test_a_linked_store_folder_holds_no_run(tmp_path: Path) -> None:
    real = tmp_path / "elsewhere"
    real.mkdir()
    (tmp_path / ".workpilot").mkdir()
    (tmp_path / ".workpilot" / "release-train").symlink_to(real)
    with pytest.raises(runs.RunError, match="no such run"):
        runs.load(tmp_path, RUN_ID)
    runs.record(tmp_path, {"id": RUN_ID})
    assert list(real.iterdir()) == []


def test_a_linked_run_or_history_file_is_not_read(tmp_path: Path) -> None:
    folder = _runs_folder(tmp_path)
    target = tmp_path / "planted.json"
    target.write_text(json.dumps({"id": RUN_ID}), encoding="utf-8")
    (folder / f"{RUN_ID}.json").symlink_to(target)
    with pytest.raises(runs.RunError, match="no such run"):
        runs.load(tmp_path, RUN_ID)
    history = folder.parent / "history.jsonl"
    history.symlink_to(tmp_path / "planted.jsonl")
    runs.record(tmp_path, {"id": RUN_ID})
    assert not (tmp_path / "planted.jsonl").exists()


@pytest.mark.parametrize(
    "content", ["{broken", json.dumps({"id": "rt-20261112-140000-000000"})]
)
def test_a_damaged_run_file_is_refused_and_left_out_of_the_list(
    tmp_path: Path, content: str
) -> None:
    folder = _runs_folder(tmp_path)
    (folder / f"{RUN_ID}.json").write_text(content, encoding="utf-8")
    with pytest.raises(runs.RunError, match="damaged"):
        runs.load(tmp_path, RUN_ID)
    assert runs.list_runs(tmp_path) == []


def test_a_missing_run_is_no_such_run(tmp_path: Path) -> None:
    _runs_folder(tmp_path)
    with pytest.raises(runs.RunError, match="no such run"):
        runs.load(tmp_path, RUN_ID)


def test_a_lock_held_by_a_live_process_refuses_a_second_driver(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    folder = _runs_folder(tmp_path)
    (folder / f"{RUN_ID}.lock").write_text("4242", encoding="utf-8")
    monkeypatch.setattr(runs, "pid_is_running", lambda pid: True)
    with pytest.raises(runs.RunError, match="already being driven"):
        with runs.RunLock(tmp_path, RUN_ID):
            pass


def test_a_lock_that_comes_back_at_once_refuses_the_driver(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    folder = _runs_folder(tmp_path)
    lock = folder / f"{RUN_ID}.lock"

    def taken(path: object, *args: object) -> int:
        # Another driver takes the lock again each time this one frees it.
        lock.write_text("not a pid", encoding="utf-8")
        raise FileExistsError(path)

    monkeypatch.setattr(runs.os, "open", taken)
    with pytest.raises(runs.RunError, match="already being driven"):
        with runs.RunLock(tmp_path, RUN_ID):
            pass


def test_history_skips_broken_lines_and_other_environments(tmp_path: Path) -> None:
    folder = _runs_folder(tmp_path).parent
    rows = [
        {"environment": "staging", "shipped": {"api": "1.0.0"}, "endedAt": "bad"},
        {
            "environment": "production",
            "shipped": {"api": "2.0.0"},
            "status": "done",
            "minutes": 12.5,
            "endedAt": "2026-11-12T15:00:00+00:00",
        },
    ]
    (folder / "history.jsonl").write_text(
        "{broken\n" + "\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8"
    )
    assert runs.last_shipped(tmp_path, "production") == {"api": "2.0.0"}
    (month,) = runs.metrics(tmp_path)
    assert month["month"] == "2026-11" and month["trains"] == 1


# --- the calendar and the graph ----------------------------------------------------------


def test_slots_far_apart_never_collide() -> None:
    at = datetime(2026, 11, 12, 9, tzinfo=UTC)
    later = datetime(2026, 11, 12, 18, tzinfo=UTC)
    slots = [Slot("api", "production", at, 30), Slot("web", "production", later, 30)]
    assert conflicts(slots) == []


def test_the_order_lists_the_waves_flat() -> None:
    order = plan_order({"api": {"db"}, "db": set()}, {"api": "normal", "db": "high"})
    assert order.order == ["db", "api"]
