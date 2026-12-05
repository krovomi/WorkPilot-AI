"""Finding and running the GitHub (gh) and GitLab (glab) command-line tools."""

from __future__ import annotations

import importlib
import os
import subprocess

import pytest

TOOLS = {
    "gh": ("core.gh_executable", "GITHUB_CLI_PATH"),
    "glab": ("core.glab_executable", "GITLAB_CLI_PATH"),
}

WINDOWS_USER_INSTALL = {
    "gh": r"%LOCALAPPDATA%\Programs\GitHub CLI\gh.exe",
    "glab": r"%LOCALAPPDATA%\Programs\glab\glab.exe",
}


@pytest.fixture(params=sorted(TOOLS))
def cli(request, monkeypatch, tmp_path):
    """One of the two finders, on a machine with no CLI at all."""
    name = request.param
    module = importlib.import_module(TOOLS[name][0])
    env = TOOLS[name][1]
    monkeypatch.delenv(env, raising=False)
    monkeypatch.setattr(module.shutil, "which", lambda _name: None)
    monkeypatch.setattr(module, "is_windows", lambda: False)
    getattr(module, f"invalidate_{name}_cache")()
    runs: list[list[str]] = []
    state = {"valid": set(), "files": set(), "runs": runs, "raise": None}

    real_isfile = os.path.isfile

    def isfile(path):
        return path in state["files"] or (
            str(path).startswith(str(tmp_path)) and real_isfile(path)
        )

    def run(args, **_kwargs):
        runs.append(args)
        if state["raise"] is not None:
            raise state["raise"]
        ok = args[0] in state["valid"]
        return subprocess.CompletedProcess(
            args, 0 if ok else 1, stdout="out", stderr=""
        )

    monkeypatch.setattr(module.os.path, "isfile", isfile)
    monkeypatch.setattr(module.subprocess, "run", run)
    yield name, module, env, state
    getattr(module, f"invalidate_{name}_cache")()


def _find(name, module):
    return getattr(module, f"get_{name}_executable")()


def _install(state, path: str) -> str:
    state["files"].add(path)
    state["valid"].add(path)
    return path


def test_the_path_the_app_names_comes_first(cli, monkeypatch):
    name, module, env, state = cli
    named = _install(state, f"/opt/tools/{name}")
    monkeypatch.setenv(env, named)
    monkeypatch.setattr(
        module.shutil, "which", lambda _n: _install(state, "/usr/bin/x")
    )

    assert _find(name, module) == named
    assert state["runs"][0] == [named, "--version"]


def test_a_named_path_that_is_not_the_tool_is_passed_over(cli, monkeypatch):
    name, module, env, state = cli
    state["files"].add("/opt/fake")
    monkeypatch.setenv(env, "/opt/fake")
    monkeypatch.setattr(
        module.shutil, "which", lambda _n: _install(state, "/usr/bin/t")
    )

    assert _find(name, module) == "/usr/bin/t"


def test_homebrew_paths_on_macos_and_linux(cli):
    name, module, _env, state = cli
    brew = _install(state, f"/home/linuxbrew/.linuxbrew/bin/{name}")
    assert _find(name, module) == brew


def test_program_files_on_windows(cli, monkeypatch):
    name, module, _env, state = cli
    monkeypatch.setattr(module, "is_windows", lambda: True)
    candidate = WINDOWS_USER_INSTALL[name]
    _install(state, os.path.expandvars(candidate))

    assert _find(name, module) == os.path.expandvars(candidate)


def test_nothing_installed(cli):
    name, module, _env, _state = cli
    assert _find(name, module) is None


def test_a_found_tool_is_remembered_while_it_exists(cli, monkeypatch):
    name, module, _env, state = cli
    path = _install(state, f"/usr/local/bin/{name}")
    assert _find(name, module) == path
    runs = len(state["runs"])
    assert _find(name, module) == path
    assert len(state["runs"]) == runs

    state["files"].discard(path)
    assert _find(name, module) is None


@pytest.mark.parametrize("error", [subprocess.TimeoutExpired("x", 5), OSError("exec")])
def test_a_tool_that_cannot_answer_its_version_is_not_the_tool(cli, error):
    name, module, _env, state = cli
    state["raise"] = error
    assert getattr(module, f"_verify_{name}_executable")("/usr/bin/x") is False


def test_running_without_the_tool_says_where_to_get_it(cli):
    name, module, _env, _state = cli
    done = getattr(module, f"run_{name}")(["auth", "status"])
    assert done.returncode == -1
    assert done.args == [name, "auth", "status"]
    assert "not found" in done.stderr


def test_running_the_tool(cli):
    name, module, _env, state = cli
    path = _install(state, f"/usr/local/bin/{name}")
    done = getattr(module, f"run_{name}")(["auth", "status"], input_data="")
    assert done.args == [path, "auth", "status"]
    assert done.stdout == "out"


@pytest.mark.parametrize(
    ("error", "says"),
    [
        (subprocess.TimeoutExpired("x", 7), "timed out after 7 seconds"),
        (FileNotFoundError("gone"), "executable not found"),
    ],
)
def test_a_run_that_fails_to_start_or_finish(cli, monkeypatch, error, says):
    name, module, _env, state = cli
    path = _install(state, f"/usr/local/bin/{name}")
    monkeypatch.setattr(module, f"get_{name}_executable", lambda: path)
    state["raise"] = error

    done = getattr(module, f"run_{name}")(["api", "user"], timeout=7)

    assert done.returncode == -1
    assert says in done.stderr
