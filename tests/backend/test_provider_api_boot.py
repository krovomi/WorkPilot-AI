"""How the local provider API starts: what it tolerates, what it refuses.

The import-time paths run in a child interpreter (the app is built when the
module is imported), started the way the desktop app starts the backend.
"""

from __future__ import annotations

import ast
import importlib
import json
import subprocess
import sys
from pathlib import Path

import pytest

from tests.backend.provider_api_world import World, world  # noqa: F401  (fixture)

_REPO = Path(__file__).resolve().parents[2]
_BACKEND = _REPO / "apps" / "backend"
_SOURCE = (_BACKEND / "provider_api.py").read_text(encoding="utf-8")


def _guarded_router_modules() -> list[str]:
    """Every module whose router provider_api mounts only if it imports."""
    modules: list[str] = []
    for node in ast.parse(_SOURCE).body:
        if isinstance(node, ast.Try) and any(
            isinstance(h.type, ast.Name) and h.type.id == "ImportError"
            for h in node.handlers
        ):
            modules += [
                n.module
                for n in node.body
                if isinstance(n, ast.ImportFrom) and n.module
            ]
        if isinstance(node, ast.For) and isinstance(node.iter, ast.Tuple):
            modules += [
                pair.elts[0].value
                for pair in node.iter.elts
                if isinstance(pair, ast.Tuple)
                and isinstance(pair.elts[0], ast.Constant)
            ]
    return modules


def _child(code: str, **env: str) -> subprocess.CompletedProcess[str]:
    import os

    child_env = {
        **os.environ,
        "PYTHONPATH": os.pathsep.join([str(_BACKEND), str(_REPO)]),
    }
    child_env.pop("WORKPILOT_SERVER_MODE", None)
    child_env.update(env)
    return subprocess.run(
        [sys.executable, "-c", code],
        cwd=_BACKEND,
        env=child_env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=180,
    )


def test_the_guarded_routers_are_found():
    modules = _guarded_router_modules()
    assert "mission_control.api" in modules
    assert "verify.api" in modules
    assert len(modules) > 30


def test_the_api_starts_without_any_optional_router_or_boot_helper():
    blocked = [
        *_guarded_router_modules(),
        "foundation.log_redaction",
        "core.sentry",
        "server.integration",
    ]
    code = f"""
import json, sys
for name in {blocked!r}:
    sys.modules[name] = None
import provider_api
paths = sorted(provider_api.app.openapi()["paths"])
print(json.dumps({{"paths": paths, "origins": provider_api._ALLOWED_ORIGINS}}))
"""
    done = _child(
        code, WORKPILOT_EXTRA_CORS_ORIGINS=" https://a.example , ,http://b.example"
    )

    assert done.returncode == 0, done.stderr
    result = json.loads(done.stdout.strip().splitlines()[-1])
    assert "/providers" in result["paths"]
    assert "/health" in result["paths"]
    assert not any(p.startswith("/api/mission-control") for p in result["paths"])
    assert result["origins"][-2:] == ["https://a.example", "http://b.example"]
    assert "Could not import mission control router" in done.stdout
    assert "Could not install log redaction" in done.stdout
    assert "Could not initialise Sentry" in done.stdout
    assert "Could not initialize server mode" in done.stdout
    assert "Extra CORS origins enabled" in done.stdout


def test_requested_server_mode_that_cannot_start_refuses_to_boot():
    code = """
import sys
sys.modules["server.integration"] = None
import provider_api
"""
    done = _child(code, WORKPILOT_SERVER_MODE="yes")

    assert done.returncode != 0
    assert "refusing to start an unauthenticated server" in done.stderr


def test_run_as_a_script_it_serves_itself_on_loopback():
    code = """
import json, runpy, sys, types
calls = []
sys.modules["uvicorn"] = types.SimpleNamespace(run=lambda *a, **k: calls.append([a, k]))
loaded = []
sys.modules["dotenv"] = types.SimpleNamespace(load_dotenv=lambda: loaded.append(True))
runpy.run_path("provider_api.py", run_name="__main__")
print(json.dumps([calls, loaded]))
"""
    done = _child(code, BACKEND_PORT="9123")

    assert done.returncode == 0, done.stderr
    [[[args, kwargs]], loaded] = json.loads(done.stdout.strip().splitlines()[-1])
    assert loaded == [True]
    assert args == ["provider_api:app"]
    assert kwargs["host"] == "127.0.0.1"
    assert kwargs["port"] == 9123


# ---------------------------------------------------------------------------
# In-process corners of the same start
# ---------------------------------------------------------------------------


def test_server_mode_is_off_when_its_settings_cannot_be_read(world: World, monkeypatch):
    config = importlib.import_module("server.config")

    def broken():
        raise RuntimeError("no secret")

    monkeypatch.setattr(config, "get_settings", broken)
    assert world.module._server_mode_active() is False


def test_in_server_mode_a_router_is_mounted_behind_its_permission(
    world: World, monkeypatch
):
    mounting = importlib.import_module("server.authz.mounting")
    mounted: list[tuple] = []
    monkeypatch.setattr(
        mounting,
        "mount_served",
        lambda app, router, feature: mounted.append((app, router, feature)),
    )
    monkeypatch.setattr(world.module, "_SERVER_MODE_ACTIVE", True)
    router = object()

    world.module._mount(router, "brain")

    assert mounted == [(world.module.app, router, "brain")]


def test_force_claude_goes_through_the_provider_config_store(world: World, monkeypatch):
    llm_config = importlib.import_module("src.connectors.llm_config")
    forced: list[bool] = []
    monkeypatch.setattr(
        llm_config, "force_claude_provider_config", lambda: forced.append(True)
    )

    world.module.force_claude_provider_config()

    assert forced == [True]


async def test_the_api_starts_its_helpers(world: World, monkeypatch, caplog):
    analytics = importlib.import_module("analytics")
    scheduler = importlib.import_module("services.hooks.scheduler")
    events: list[str] = []

    async def stop():
        events.append("stop")

    monkeypatch.setattr(analytics, "init_database", lambda: events.append("db"))
    monkeypatch.setattr(
        scheduler, "start_hook_scheduler", lambda: events.append("start")
    )
    monkeypatch.setattr(scheduler, "stop_hook_scheduler", stop)

    async with world.module.lifespan(world.module.app):
        assert events == ["db", "start"]

    assert events == ["db", "start", "stop"]


def test_the_effort_plan_route(world: World):
    answer = world.client().get(
        "/providers/effort?provider=anthropic&model=claude-opus-4-7"
    )
    assert answer.status_code == 200
    assert answer.json()["provider"] == "claude"


@pytest.mark.parametrize("module", ["foundation.log_redaction", "core.sentry"])
def test_the_boot_helpers_exist(module):
    # The child test above blocks these by name: a rename would make it vacuous.
    assert importlib.import_module(module)


@pytest.mark.parametrize(("windows", "expected"), [(True, ["proactor"]), (False, [])])
def test_windows_gets_the_loop_that_can_start_children(
    world: World, monkeypatch, windows, expected
):
    import asyncio

    chosen: list[str] = []
    monkeypatch.setattr(world.module, "_is_windows", lambda: windows)
    monkeypatch.setattr(
        asyncio, "WindowsProactorEventLoopPolicy", lambda: "proactor", raising=False
    )
    monkeypatch.setattr(asyncio, "set_event_loop_policy", chosen.append)

    world.module._use_the_proactor_loop_on_windows()

    assert chosen == expected
