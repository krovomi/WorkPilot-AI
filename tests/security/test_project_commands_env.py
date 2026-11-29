"""A command that runs the project's own code starts from a built environment.

`security.child_env.env_without_credentials` is the one recipe: the
backend's identifiers stay out, the rest of the environment is kept. Each
caller below runs something the project defines (its test suite, its build,
its app, a package install), so each one is pinned here with a fake process
launcher that records the environment it was handed.
"""

from __future__ import annotations

import asyncio
import contextlib
import subprocess
from types import SimpleNamespace

import pytest

SECRET_NAMES = ("ANTHROPIC_API_KEY", "GITHUB_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN")


@pytest.fixture(autouse=True)
def _backend_env(monkeypatch):
    for name in SECRET_NAMES:
        monkeypatch.setenv(name, "sk-test-0000")  # pragma: allowlist secret
    monkeypatch.setenv("WORKPILOT_SAMPLE_SETTING", "kept")


def _assert_built(env: dict[str, str] | None) -> None:
    assert env is not None, "the environment was inherited, not built"
    for name in SECRET_NAMES:
        assert name not in env
    assert env["WORKPILOT_SAMPLE_SETTING"] == "kept"


class _Recorder:
    """Stands for a process launcher: records ``env``, then fails to start."""

    def __init__(self, error: type[BaseException] = FileNotFoundError):
        self.envs: list[dict[str, str] | None] = []
        self.error = error

    def __call__(self, *args, **kwargs):
        self.envs.append(kwargs.get("env"))
        raise self.error("not started in this test")


def test_bounty_board_suite(tmp_path, monkeypatch):
    import bounty_board.signals as signals

    recorder = _Recorder(OSError)

    async def fake_shell(*args, **kwargs):
        return recorder(*args, **kwargs)

    monkeypatch.setattr(signals.asyncio, "create_subprocess_shell", fake_shell)
    monkeypatch.setenv("SELECTED_LLM_PROVIDER", "claude")

    evidence = asyncio.run(signals.run_tests(tmp_path, "pytest -q"))

    assert evidence.status == "error"
    [env] = recorder.envs
    _assert_built(env)
    assert "SELECTED_LLM_PROVIDER" not in env


def test_auto_fix_loop_suite(tmp_path, monkeypatch):
    import qa.auto_fix_loop as auto_fix

    recorder = _Recorder(OSError)

    async def fake_shell(*args, **kwargs):
        return recorder(*args, **kwargs)

    monkeypatch.setattr(auto_fix.asyncio, "create_subprocess_shell", fake_shell)
    loop = object.__new__(auto_fix.AutoFixLoop)
    loop.project_dir = tmp_path
    loop.test_info = SimpleNamespace(test_command="pytest -q")

    result = asyncio.run(loop._run_tests())

    assert result.executed is False
    [env] = recorder.envs
    _assert_built(env)


def test_qa_dotnet_suite(tmp_path, monkeypatch):
    import qa.loop as qa_loop

    (tmp_path / "App.Tests.csproj").write_text(
        '<Project><PackageReference Include="xunit" /></Project>', encoding="utf-8"
    )
    recorder = _Recorder(FileNotFoundError)

    async def fake_exec(*args, **kwargs):
        return recorder(*args, **kwargs)

    monkeypatch.setattr(qa_loop.asyncio, "create_subprocess_exec", fake_exec)

    asyncio.run(qa_loop._run_dotnet_tests(tmp_path))

    [env] = recorder.envs
    _assert_built(env)


def test_browser_agent_suites(tmp_path, monkeypatch):
    import browser_agent.e2e_stacks as e2e_stacks
    import browser_agent.test_executor as test_executor
    from browser_agent.models import TestInfo

    recorder = _Recorder(FileNotFoundError)
    monkeypatch.setattr(e2e_stacks.subprocess, "run", recorder)
    monkeypatch.setattr(test_executor.subprocess, "run", recorder)
    monkeypatch.setattr(e2e_stacks.shutil, "which", lambda name: f"/bin/{name}")
    test = TestInfo(name="checkout", path="e2e/checkout_test.go", type="go")
    executor = test_executor.TestExecutor(tmp_path)

    # Each runner reports a launcher that cannot start its own way.
    for run in (
        lambda: e2e_stacks.run_kind(tmp_path, "go", [test]),
        lambda: executor._run_playwright_tests([test]),
        lambda: executor._run_pytest_tests([test]),
    ):
        with contextlib.suppress(FileNotFoundError):
            run()

    assert len(recorder.envs) == 3
    for env in recorder.envs:
        _assert_built(env)


def test_benchmark_suite(tmp_path, monkeypatch):
    import performance.benchmark_runner as benchmark_runner

    recorder = _Recorder()
    recorder.error = lambda message: subprocess.TimeoutExpired("pytest", 1)
    monkeypatch.setattr(benchmark_runner.subprocess, "run", recorder)
    monkeypatch.setattr(benchmark_runner.shutil, "which", lambda name: name)

    benchmark_runner.BenchmarkRunner(str(tmp_path))._run_tests("pytest", 5)

    [env] = recorder.envs
    _assert_built(env)


def test_package_install(tmp_path, monkeypatch):
    import test_generation.package_install as package_install

    recorder = _Recorder(FileNotFoundError)
    monkeypatch.setattr(package_install.subprocess, "run", recorder)

    step = package_install._run(["npm", "install", "--save-dev", "vitest"], tmp_path)

    assert not step.ok
    [env] = recorder.envs
    _assert_built(env)


def test_workflow_gate_command(tmp_path, monkeypatch):
    import workflows.gates as gates

    recorder = _Recorder(FileNotFoundError)
    monkeypatch.setattr(gates.subprocess, "run", recorder)

    gates._execute("lint", "python", ["ruff", "check", "."], tmp_path, 5)

    [env] = recorder.envs
    _assert_built(env)


def test_verify_launch(tmp_path, monkeypatch):
    import verify.launch as launch_module
    from verify.detect import Target
    from verify.state import work_dir

    seen: list[dict[str, str]] = []

    def fake_popen(command, cwd, env, log):
        seen.append(env)
        raise OSError("not started in this test")

    monkeypatch.setattr(launch_module, "_popen", fake_popen)
    root = tmp_path / "shop"
    root.mkdir()
    target = Target(
        kind="backend-api",
        name="api",
        command="serve --port {port}",
        env={"APP_MODE": "test"},
    )

    result = launch_module.launch(target, root, work_dir(root, None))

    assert result.detail.startswith("could not start:")
    [env] = seen
    _assert_built(env)
    assert env["APP_MODE"] == "test"  # what the target declares is still given
