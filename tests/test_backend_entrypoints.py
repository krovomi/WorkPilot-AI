"""The scripts the app starts as processes: ``run.py`` (the CLI), and
``start_backend.py``, ``websocket_server.py`` and the two MCP servers. Each is
run here as a script, in this process, with what it would start (uvicorn, a
child process, a server loop) replaced by a recorder.
"""

from __future__ import annotations

import asyncio
import importlib.util
import io
import logging
import runpy
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

BACKEND = Path(__file__).resolve().parents[1] / "apps" / "backend"
ROOT = BACKEND.parent.parent


@pytest.fixture
def quiet_redaction(monkeypatch):
    import foundation.log_redaction as redaction

    installed = []
    monkeypatch.setattr(
        redaction, "install_global_redaction", lambda: installed.append(True)
    )
    return installed


@pytest.fixture
def own_path(monkeypatch):
    """A copy of sys.path the script may add to; the real one comes back."""
    monkeypatch.setattr(sys, "path", list(sys.path))


# -- run.py ------------------------------------------------------------------------------


class _Socket:
    answers = True

    def __init__(self, *args):
        self.timeout = None

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def settimeout(self, seconds):
        self.timeout = seconds

    def connect(self, address):
        if not _Socket.answers:
            raise ConnectionRefusedError(address)


@pytest.fixture
def run_py(monkeypatch, quiet_redaction):
    """What run.py touches at import: the .env file, the platform check, JEV,
    the port probe and the uvicorn it may start."""
    import socket

    import core.dependency_validator as validator
    import dotenv
    from integrations.jev.runtime import JevRun

    seen = SimpleNamespace(env_files=[], validated=0, popen=[], popen_error=None)

    def load_dotenv(path):
        seen.env_files.append(Path(path))

    def validate():
        seen.validated += 1

    def popen(argv, **kwargs):
        if seen.popen_error:
            raise seen.popen_error
        seen.popen.append((argv, kwargs["cwd"]))

    monkeypatch.setattr(dotenv, "load_dotenv", load_dotenv)
    monkeypatch.setattr(validator, "validate_platform_dependencies", validate)
    monkeypatch.setattr(JevRun, "from_env", staticmethod(lambda context: "jev-run"))
    monkeypatch.setattr(socket, "socket", _Socket)
    monkeypatch.setattr(subprocess, "Popen", popen)
    monkeypatch.setattr(_Socket, "answers", True)
    monkeypatch.setattr(
        sys,
        "path",
        [p for p in sys.path if Path(p or ".").resolve() not in {BACKEND, ROOT}],
    )
    return seen


def _run_py(run_name: str = "run_under_test") -> dict:
    return runpy.run_path(str(BACKEND / "run.py"), run_name=run_name)


def test_run_reads_the_env_file_and_finds_the_api_running(run_py, capsys) -> None:
    namespace = _run_py()

    assert run_py.env_files == [ROOT / ".env-files" / ".env"]
    assert run_py.validated == 1
    assert namespace["_jev_run"] == "jev-run"
    assert sys.path[:2] == [str(ROOT), str(BACKEND)]
    assert run_py.popen == []
    assert capsys.readouterr().out == ""


def test_run_starts_the_api_when_nothing_answers(run_py, monkeypatch, capsys):
    monkeypatch.setattr(_Socket, "answers", False)
    monkeypatch.setattr(sys, "path", [str(BACKEND), str(ROOT), *sys.path])

    _run_py()

    ((argv, cwd),) = run_py.popen
    assert argv[1:4] == ["-m", "uvicorn", "provider_api:app"]
    assert Path(cwd) == BACKEND
    assert "Lancement automatique du backend FastAPI" in capsys.readouterr().out


def test_run_says_when_the_api_cannot_be_started(run_py, monkeypatch, capsys):
    monkeypatch.setattr(_Socket, "answers", False)
    run_py.popen_error = OSError("no such interpreter")

    _run_py()

    assert "Impossible de lancer uvicorn automatiquement: no such interpreter" in (
        capsys.readouterr().out
    )


def test_run_says_when_uvicorn_is_not_installed(run_py, monkeypatch, capsys):
    real = importlib.util.find_spec
    monkeypatch.setattr(_Socket, "answers", False)
    monkeypatch.setattr(
        importlib.util,
        "find_spec",
        lambda name, *a: None if name == "uvicorn" else real(name, *a),
    )

    _run_py()

    assert run_py.popen == []
    assert "uvicorn n'est pas installé" in capsys.readouterr().out


def test_run_as_a_script_masks_secrets_then_starts_the_cli(
    run_py, monkeypatch, quiet_redaction
) -> None:
    import cli

    started = []
    monkeypatch.setattr(cli, "main", lambda **kwargs: started.append(kwargs))

    _run_py("__main__")

    assert quiet_redaction == [True]
    assert started == [{"jev_run": "jev-run"}]


def test_run_refuses_a_python_older_than_3_12(run_py, monkeypatch) -> None:
    class Old(tuple):
        major, minor, micro = 3, 11, 9

    monkeypatch.setattr(sys, "version_info", Old((3, 11, 9)))

    with pytest.raises(SystemExit) as refused:
        _run_py()

    assert "requires Python 3.12 or higher" in str(refused.value.code)
    assert "Python 3.11.9" in str(refused.value.code)
    assert run_py.validated == 0


class _Reconfigurable:
    def __init__(self):
        self.reconfigured = None

    def reconfigure(self, **kwargs):
        self.reconfigured = kwargs


class _Piped:
    """A pipe from Electron: no reconfigure, a byte buffer underneath."""

    def __init__(self):
        self.buffer = io.BytesIO()

    def reconfigure(self, **kwargs):
        raise io.UnsupportedOperation("not a terminal")


class _NoBuffer:
    @property
    def buffer(self):
        raise OSError("detached")


def test_on_windows_run_makes_its_output_utf8(run_py, monkeypatch) -> None:
    import foundation.platform as platform

    terminal, pipe = _Reconfigurable(), _Piped()
    monkeypatch.setattr(platform, "is_windows", lambda: True)
    monkeypatch.setattr(sys, "stdout", terminal)
    monkeypatch.setattr(sys, "stderr", pipe)

    namespace = _run_py()

    assert terminal.reconfigured == {"encoding": "utf-8", "errors": "replace"}
    assert isinstance(sys.stderr, io.TextIOWrapper)
    assert sys.stderr.encoding == "utf-8" and sys.stderr.buffer is pipe.buffer
    assert "_new_stream" not in namespace and "_stream" not in namespace


def test_on_windows_a_stream_that_cannot_be_wrapped_is_kept(run_py, monkeypatch):
    """No reconfigure and no buffer, or a buffer that cannot be reached."""
    import foundation.platform as platform

    bare, detached = object(), _NoBuffer()
    monkeypatch.setattr(platform, "is_windows", lambda: True)
    monkeypatch.setattr(sys, "stdout", bare)
    monkeypatch.setattr(sys, "stderr", detached)

    _run_py()

    assert sys.stdout is bare and sys.stderr is detached


# -- start_backend.py --------------------------------------------------------------------


@pytest.fixture
def start_backend(monkeypatch, own_path):
    """The module, loaded with a root handler of its own to colour."""
    handler = logging.StreamHandler(io.StringIO())
    engine_logger = logging.getLogger("sqlalchemy.engine")
    monkeypatch.setattr(logging.root, "handlers", [handler])
    monkeypatch.setattr(engine_logger, "level", engine_logger.level)
    namespace = runpy.run_path(
        str(BACKEND / "start_backend.py"), run_name="start_backend_under_test"
    )
    namespace["handler"] = handler
    return namespace


def _record(level: str) -> logging.LogRecord:
    record = logging.LogRecord("api", logging.INFO, __file__, 1, "ready", None, None)
    record.levelname = level
    return record


def test_start_backend_colours_its_log_levels(start_backend) -> None:
    colors = start_backend["Colors"]
    formatter = start_backend["handler"].formatter

    assert isinstance(formatter, start_backend["ColoredFormatter"])
    assert f"{colors.yellow}WARNING{colors.reset}" in formatter.format(
        _record("WARNING")
    )
    assert " - NOTICE - ready" in formatter.format(_record("NOTICE"))
    assert logging.getLogger("sqlalchemy.engine").level == logging.WARNING


def test_start_backend_prints_in_colour(start_backend, capsys) -> None:
    colors = start_backend["Colors"]

    start_backend["log"]("up", "green")
    start_backend["log"]("plain", "no-such-colour")

    assert capsys.readouterr().out.splitlines() == [
        f"{colors.green}up{colors.reset}",
        f"{colors.reset}plain{colors.reset}",
    ]


def test_the_websocket_child_output_is_coloured_by_what_it_says(
    start_backend, monkeypatch, capsys
) -> None:
    import os

    started = []
    output = "boom ERROR\nslow WARNING\n\nServer started on 8765\nclient joined\n"

    def popen(argv, **kwargs):
        started.append((argv, kwargs["cwd"]))
        return SimpleNamespace(stdout=io.StringIO(output))

    real_exists = os.path.exists
    monkeypatch.setattr(
        os.path,
        "exists",
        lambda p: str(p).endswith("python.exe") or real_exists(p),
    )
    monkeypatch.setattr(subprocess, "Popen", popen)

    start_backend["start_websocket_server"]()

    ((argv, cwd),) = started
    assert argv == [
        str(BACKEND / ".venv" / "Scripts" / "python.exe"),
        str(BACKEND / "websocket_server.py"),
    ]
    assert Path(cwd) == BACKEND
    out = capsys.readouterr().out
    assert "🔴 WebSocket: boom ERROR" in out
    assert "🟡 WebSocket: slow WARNING" in out
    assert "✅ WebSocket: Server started on 8765" in out
    assert "🔌 WebSocket: client joined" in out


def test_a_websocket_child_that_cannot_start_is_said(
    start_backend, monkeypatch, capsys
) -> None:
    def popen(argv, **kwargs):
        raise OSError("no interpreter")

    monkeypatch.setattr(subprocess, "Popen", popen)

    start_backend["start_websocket_server"]()

    out = capsys.readouterr().out
    assert f"Using Python: {sys.executable}" in out
    assert "🔴 WebSocket Error: no interpreter" in out


class _Timer:
    started: list = []

    def __init__(self, delay, function):
        self.delay, self.function = delay, function

    def start(self):
        _Timer.started.append((self.delay, self.function))


@pytest.fixture
def uvicorn(monkeypatch):
    import threading

    runs = []
    monkeypatch.setattr(_Timer, "started", [])
    monkeypatch.setattr(threading, "Timer", _Timer)
    module = SimpleNamespace(run=lambda app, **kwargs: runs.append((app, kwargs)))
    monkeypatch.setitem(sys.modules, "uvicorn", module)
    return SimpleNamespace(module=module, runs=runs)


def test_start_backend_serves_the_api_and_starts_the_websocket_later(
    start_backend, uvicorn
) -> None:
    start_backend["main"]()

    assert _Timer.started == [(3.0, start_backend["start_websocket_server"])]
    assert uvicorn.runs == [
        (
            "provider_api:app",
            {"host": "127.0.0.1", "port": 9000, "reload": True, "log_level": "info"},
        )
    ]
    assert sys.path[0] == str(BACKEND.parent)


def test_start_backend_without_uvicorn_says_what_to_install(
    start_backend, uvicorn, monkeypatch, capsys
) -> None:
    monkeypatch.setitem(sys.modules, "uvicorn", None)

    with pytest.raises(SystemExit) as stopped:
        start_backend["main"]()

    assert stopped.value.code == 1
    assert "pip install -r requirements.txt" in capsys.readouterr().out


def test_start_backend_stops_when_the_server_fails(
    start_backend, uvicorn, monkeypatch, capsys
) -> None:
    def broken(app, **kwargs):
        raise RuntimeError("port 9000 in use")

    monkeypatch.setattr(uvicorn.module, "run", broken)

    with pytest.raises(SystemExit) as stopped:
        start_backend["main"]()

    assert stopped.value.code == 1
    assert "Startup error: port 9000 in use" in capsys.readouterr().out


def test_start_backend_as_a_script_starts(monkeypatch, own_path, uvicorn) -> None:
    monkeypatch.setattr(logging.root, "handlers", [logging.NullHandler()])
    engine_logger = logging.getLogger("sqlalchemy.engine")
    monkeypatch.setattr(engine_logger, "level", engine_logger.level)

    runpy.run_path(str(BACKEND / "start_backend.py"), run_name="__main__")

    assert [app for app, _ in uvicorn.runs] == ["provider_api:app"]


# -- websocket_server.py -----------------------------------------------------------------


@pytest.fixture
def websocket(monkeypatch, tmp_path, own_path):
    """Loads the script in a folder of its own, where it writes its log."""
    import core.sentry as sentry
    import foundation.log_redaction as redaction

    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(logging.root, "level", logging.root.level)
    monkeypatch.setattr(redaction, "install_global_redaction", lambda: None)
    monkeypatch.setattr(sentry, "init_sentry", lambda **kwargs: None)
    opened: list[logging.Handler] = []

    def load(run_name: str = "websocket_under_test") -> dict:
        # Empty at load, so basicConfig installs the script's own handlers
        # (pytest adds its capture handler only once the test runs).
        monkeypatch.setattr(logging.root, "handlers", [])
        namespace = runpy.run_path(
            str(BACKEND / "websocket_server.py"), run_name=run_name
        )
        opened.extend(logging.root.handlers)
        return namespace

    yield SimpleNamespace(load=load, log=tmp_path / "websocket_server.log")
    for handler in opened:
        handler.close()


def test_the_websocket_script_logs_to_its_file(websocket) -> None:
    websocket.load()

    kinds = {type(h) for h in logging.root.handlers}
    assert logging.FileHandler in kinds and websocket.log.is_file()


def test_redaction_or_sentry_that_fails_does_not_stop_the_start(
    websocket, monkeypatch
) -> None:
    import core.sentry as sentry
    import foundation.log_redaction as redaction

    def broken(**kwargs):
        raise RuntimeError("unavailable")

    monkeypatch.setattr(redaction, "install_global_redaction", broken)
    monkeypatch.setattr(sentry, "init_sentry", broken)

    websocket.load()

    text = websocket.log.read_text(encoding="utf-8")
    assert "Could not install log redaction: unavailable" in text
    assert "Could not initialise Sentry: unavailable" in text


class _Server:
    def __init__(self, start_error=None, stop_error=None):
        self.start_error, self.stop_error = start_error, stop_error
        self.calls = []

    async def start(self):
        self.calls.append("start")
        if self.start_error:
            raise self.start_error

    async def stop(self):
        self.calls.append("stop")
        if self.stop_error:
            raise self.stop_error


@pytest.fixture
def components(monkeypatch):
    import streaming.session_recorder as recorder
    import streaming.streaming_manager as manager
    import streaming.websocket_server as server_module

    made = []
    holder = SimpleNamespace(server=_Server(), made=made)
    monkeypatch.setattr(server_module, "get_websocket_server", lambda: holder.server)
    monkeypatch.setattr(recorder, "SessionRecorder", lambda: made.append("recorder"))
    monkeypatch.setattr(
        manager, "get_streaming_manager", lambda: made.append("manager")
    )
    return holder


def test_the_websocket_server_runs_until_cancelled_then_stops(
    websocket, components, monkeypatch
) -> None:
    namespace = websocket.load()

    async def cancelled(seconds):
        raise asyncio.CancelledError

    monkeypatch.setattr(asyncio, "sleep", cancelled)
    asyncio.run(namespace["main"]())

    assert components.server.calls == ["start", "stop"]
    assert components.made == ["recorder", "manager"]
    text = websocket.log.read_text(encoding="utf-8")
    assert "WebSocket server started successfully" in text
    assert "Shutdown signal received" in text
    assert "WebSocket server stopped" in text


def test_a_start_cancelled_is_a_clean_shutdown(websocket, components) -> None:
    namespace = websocket.load()
    components.server = _Server(start_error=asyncio.CancelledError())

    asyncio.run(namespace["main"]())

    assert components.server.calls == ["start", "stop"]
    assert "WebSocket server shutdown requested" in websocket.log.read_text(
        encoding="utf-8"
    )


def test_a_server_that_fails_is_logged_and_raised(websocket, components) -> None:
    namespace = websocket.load()
    components.server = _Server(
        start_error=OSError("port 8765 in use"), stop_error=RuntimeError("not started")
    )

    with pytest.raises(OSError, match="port 8765 in use"):
        asyncio.run(namespace["main"]())

    text = websocket.log.read_text(encoding="utf-8")
    assert "WebSocket server error: port 8765 in use" in text
    assert "Error stopping WebSocket server: not started" in text


@pytest.mark.parametrize(
    ("ending", "said"),
    [
        (None, None),
        (KeyboardInterrupt(), "WebSocket server stopped by user"),
        (asyncio.CancelledError(), "WebSocket server cancelled"),
    ],
)
def test_the_websocket_script_ends_quietly(websocket, monkeypatch, ending, said):
    def run(coroutine):
        coroutine.close()
        if ending is not None:
            raise ending

    monkeypatch.setattr(asyncio, "run", run)

    websocket.load("__main__")

    if said:
        assert said in websocket.log.read_text(encoding="utf-8")


# -- the MCP servers ---------------------------------------------------------------------


@pytest.mark.parametrize(
    ("script", "module", "extra"),
    [
        ("verify_mcp.py", "verify.mcp_server", ["--spec-dir", "spec"]),
        ("verify_mcp.py", "verify.mcp_server", []),
        ("board_mcp.py", "board_mcp.server", []),
    ],
)
def test_an_mcp_server_serves_the_project_it_is_given(
    script, module, extra, tmp_path, monkeypatch, own_path, quiet_redaction
) -> None:
    import importlib

    server = importlib.import_module(module)
    served = []
    monkeypatch.setattr(server, "serve", lambda *args: served.append(args))
    monkeypatch.setattr(sys, "argv", [script, "--project-dir", str(tmp_path), *extra])

    runpy.run_path(str(BACKEND / "runners" / script), run_name="__main__")

    assert quiet_redaction == [True]
    ((root, *rest),) = served
    assert Path(root) == tmp_path.resolve()
    if script == "verify_mcp.py":
        assert rest == [Path("spec") if extra else None]


@pytest.mark.parametrize("script", ["verify_mcp.py", "board_mcp.py"])
def test_an_mcp_server_module_imported_serves_nothing(
    script, own_path, quiet_redaction
) -> None:
    namespace = runpy.run_path(str(BACKEND / "runners" / script), run_name="imported")

    assert callable(namespace["serve"])
    assert quiet_redaction == []
