"""WorkPilot's own git starts with no hook and no file system monitor.

A project's git settings and hooks live in its ``.git`` folder, shared by the
task worktrees agents write in. ``foundation.git_executable.safe_git_env``
gives git the settings that turn both off, ahead of the repository's own; the
backend's git takes it, directly or through ``get_isolated_git_env`` and
``run_git``. The last test finds every git the backend starts and refuses one
whose environment does not come from it.
"""

from __future__ import annotations

import ast
import os
import re
import subprocess
from pathlib import Path
from unittest.mock import patch

import pytest
from foundation.git_executable import (
    get_isolated_git_env,
    no_hooks_path,
    push_lfs_objects,
    run_git,
    safe_git_env,
    safe_git_settings,
    uses_git_lfs,
)
from foundation.platform import is_windows
from security import scan_secrets

BACKEND = Path(__file__).resolve().parent.parent / "apps" / "backend"

#: Git the backend starts without the safe settings, with the reason.
UNHARDENED = {
    "runners/natural_language_git_runner.py": (
        "runs the git command the person asked for in their project, as their"
        " own terminal would"
    ),
}


def _given(env: dict[str, str]) -> list[tuple[str | None, str | None]]:
    return [
        (env.get(f"GIT_CONFIG_KEY_{i}"), env.get(f"GIT_CONFIG_VALUE_{i}"))
        for i in range(int(env.get("GIT_CONFIG_COUNT", "0")))
    ]


class TestSafeGitEnv:
    def test_starts_git_with_no_hook_and_no_fsmonitor(self):
        assert _given(safe_git_env({"PATH": "/usr/bin"})) == [
            ("core.hooksPath", no_hooks_path()),
            ("core.fsmonitor", "false"),
        ]

    def test_follows_the_settings_already_given(self):
        env = safe_git_env(
            {
                "GIT_CONFIG_COUNT": "1",
                "GIT_CONFIG_KEY_0": "credential.interactive",
                "GIT_CONFIG_VALUE_0": "false",
            }
        )
        assert _given(env) == [
            ("credential.interactive", "false"),
            *safe_git_settings(),
        ]

    def test_gives_them_once(self):
        assert _given(safe_git_env(safe_git_env({}))) == list(safe_git_settings())

    def test_ignores_a_count_that_is_not_a_number(self):
        assert _given(safe_git_env({"GIT_CONFIG_COUNT": "x"})) == list(
            safe_git_settings()
        )

    def test_keeps_what_the_caller_set(self):
        env = safe_git_env({"GIT_INDEX_FILE": "/tmp/index", "LC_ALL": "C"})
        assert env["GIT_INDEX_FILE"] == "/tmp/index"
        assert env["LC_ALL"] == "C"

    def test_defaults_to_this_process_environment(self):
        with patch.dict(os.environ, {"WP_SAFE_GIT_PROBE": "1"}):
            assert safe_git_env()["WP_SAFE_GIT_PROBE"] == "1"

    def test_names_a_hooks_folder_under_the_null_device(self):
        assert no_hooks_path() == (r"\\.\NUL" if is_windows() else "/dev/null")

    def test_isolated_env_carries_them(self):
        assert _given(get_isolated_git_env({"PATH": "/usr/bin"})) == list(
            safe_git_settings()
        )

    @pytest.mark.parametrize(
        "kwargs", [{}, {"env": {"PATH": "/usr/bin"}}, {"isolate_env": False}]
    )
    def test_run_git_always_gives_them(self, kwargs):
        with patch("foundation.git_executable.subprocess.run") as run:
            run_git(["status"], cwd="/tmp", **kwargs)
        env = run.call_args.kwargs["env"]
        assert _given(env)[-2:] == list(safe_git_settings())

    def test_the_security_unit_gives_the_same(self):
        assert _given(scan_secrets.safe_git_env())[-2:] == list(safe_git_settings())


class TestInARepository:
    @pytest.fixture
    def repo(self, tmp_path: Path) -> Path:
        repo = tmp_path / "repo"
        repo.mkdir()
        marker = tmp_path / "ran"
        git = ["git", "-C", str(repo)]
        subprocess.run([*git, "init", "-q"], check=True)
        for key, value in (
            ("user.email", "test@example.com"),
            ("user.name", "Test"),
            ("commit.gpgSign", "false"),
        ):
            subprocess.run([*git, "config", key, value], check=True)
        hooks = repo / ".git" / "hooks"
        hooks.mkdir(exist_ok=True)
        script = f"#!/bin/sh\necho ran > '{marker.as_posix()}'\nexit 1\n"
        for name in ("pre-commit", "fsmonitor"):
            (hooks / name).write_text(script, encoding="utf-8", newline="\n")
            (hooks / name).chmod(0o755)
        subprocess.run(
            [*git, "config", "core.fsmonitor", str(hooks / "fsmonitor")], check=True
        )
        (repo / "a.txt").write_text("a\n", encoding="utf-8")
        return repo

    @pytest.mark.skipif(is_windows(), reason="the control needs POSIX hooks")
    def test_the_repository_hook_runs_without_them(self, repo: Path):
        subprocess.run(["git", "add", "a.txt"], cwd=repo, check=True)
        commit = subprocess.run(
            ["git", "commit", "-q", "-m", "a"], cwd=repo, capture_output=True
        )
        assert commit.returncode != 0
        assert (repo.parent / "ran").exists()

    def test_neither_hook_nor_fsmonitor_runs_with_them(self, repo: Path):
        assert run_git(["status", "--porcelain"], cwd=repo).returncode == 0
        assert run_git(["add", "a.txt"], cwd=repo).returncode == 0
        assert run_git(["commit", "-q", "-m", "a"], cwd=repo).returncode == 0
        assert run_git(["log", "--format=%s"], cwd=repo).stdout.strip() == "a"
        assert not (repo.parent / "ran").exists()

    def test_the_secret_scan_runs_neither(self, repo: Path):
        subprocess.run(
            ["git", "add", "a.txt"], cwd=repo, env=safe_git_env(), check=True
        )
        assert scan_secrets.get_staged_files(repo) == ["a.txt"]
        assert not (repo.parent / "ran").exists()


class TestLfsBeforeAPush:
    def test_nothing_to_upload_without_lfs(self, tmp_path: Path):
        with patch("foundation.git_executable.run_git") as run:
            assert push_lfs_objects(tmp_path, "origin", "feature") is None
        run.assert_not_called()
        assert not uses_git_lfs(tmp_path)

    def test_uploads_the_branch_objects(self, tmp_path: Path):
        (tmp_path / ".gitattributes").write_text(
            "*.png filter=lfs diff=lfs merge=lfs -text\n", encoding="utf-8"
        )
        done = subprocess.CompletedProcess([], 0, "", "")
        with patch("foundation.git_executable.run_git", return_value=done) as run:
            assert push_lfs_objects(tmp_path, "origin", "feature", timeout=5) is None
        assert run.call_args.args[0] == ["lfs", "push", "origin", "feature"]
        assert run.call_args.kwargs["timeout"] == 5

    def test_a_failed_upload_stops_the_push(self, tmp_path: Path):
        (tmp_path / ".gitattributes").write_text("*.bin filter=lfs\n", encoding="utf-8")
        failed = subprocess.CompletedProcess([], 2, "", "batch request failed\n")
        with patch("foundation.git_executable.run_git", return_value=failed):
            assert (
                push_lfs_objects(tmp_path, "origin", "feature")
                == "batch request failed"
            )


# -- every git the backend starts ---------------------------------------------

_SAFE = re.compile(r"\b(safe_git_env|get_isolated_git_env|hardened_env)\(")
_GIT_NAME = re.compile(
    r"(^|[^a-z_])(git|git_path|git_exe|git_bin|_git|git_cmd|git_executable)$"
    r"|get_git_executable\(\)$",
    re.IGNORECASE,
)
_SPAWNERS = {"run", "Popen", "check_output", "check_call", "call"}


def _is_git(node: ast.AST) -> bool:
    if isinstance(node, ast.Starred):
        node = node.value
    if isinstance(node, ast.Constant):
        return node.value == "git"
    return bool(_GIT_NAME.search(ast.unparse(node)))


def _safe_names(tree: ast.AST) -> set[str]:
    """Names set from a safe environment anywhere in the file."""
    names: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign):
            pairs = []
            for target in node.targets:
                if isinstance(target, ast.Tuple) and isinstance(node.value, ast.Tuple):
                    pairs += zip(target.elts, node.value.elts, strict=False)
                else:
                    pairs.append((target, node.value))
            for target, value in pairs:
                if isinstance(target, ast.Name) and _SAFE.search(ast.unparse(value)):
                    names.add(target.id)
    return names


def _git_commands(tree: ast.AST) -> set[str]:
    """Names set to a command list that starts with git."""
    return {
        node.targets[0].id
        for node in ast.walk(tree)
        if isinstance(node, ast.Assign)
        and len(node.targets) == 1
        and isinstance(node.targets[0], ast.Name)
        and isinstance(node.value, ast.List | ast.Tuple)
        and node.value.elts
        and _is_git(node.value.elts[0])
    }


def unsafe_git_calls(source: str) -> list[int]:
    """Lines of the calls in ``source`` that start git without a safe env."""
    tree = ast.parse(source)
    safe, commands = _safe_names(tree), _git_commands(tree)
    lines = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        func = node.func
        name = getattr(func, "attr", None) or getattr(func, "id", "")
        if name == "create_subprocess_exec":
            starts_git = bool(node.args) and _is_git(node.args[0])
        elif name in _SPAWNERS and node.args:
            command = node.args[0]
            if isinstance(command, ast.BinOp):
                command = command.left
            starts_git = (
                isinstance(command, ast.List | ast.Tuple)
                and bool(command.elts)
                and _is_git(command.elts[0])
            ) or (isinstance(command, ast.Name) and command.id in commands)
        else:
            continue
        if not starts_git:
            continue
        env = next((k.value for k in node.keywords if k.arg == "env"), None)
        if env is not None and (
            _SAFE.search(ast.unparse(env))
            or (isinstance(env, ast.Name) and env.id in safe)
        ):
            continue
        lines.append(node.lineno)
    return lines


def test_the_scan_recognises_each_form():
    assert unsafe_git_calls('subprocess.run(["git", "status"], cwd=d)') == [1]
    assert unsafe_git_calls("subprocess.run([git, *args], env=os.environ)") == [1]
    assert unsafe_git_calls('cmd = ["git", "log"]\nsubprocess.Popen(cmd)') == [2]
    assert unsafe_git_calls("asyncio.create_subprocess_exec(git, 'log')") == [1]
    assert unsafe_git_calls('subprocess.run(["npm", "test"])') == []
    assert (
        unsafe_git_calls('subprocess.run(["git", "log"], env=safe_git_env(base))')
        == []
    )
    assert (
        unsafe_git_calls(
            "git, env = get_git_executable(), get_isolated_git_env()\n"
            'subprocess.run([git, "log"], env=env)'
        )
        == []
    )


def test_every_git_the_backend_starts_has_the_safe_settings():
    offenders = []
    for path in sorted(BACKEND.rglob("*.py")):
        relative = path.relative_to(BACKEND).as_posix()
        if (
            relative in UNHARDENED
            or relative.startswith((".venv/", "tests/"))
            or "/node_modules/" in relative
        ):
            continue
        offenders += [
            f"{relative}:{line}"
            for line in unsafe_git_calls(path.read_text(encoding="utf-8"))
        ]
    assert offenders == []


def test_each_exception_still_starts_git():
    for relative in UNHARDENED:
        source = (BACKEND / relative).read_text(encoding="utf-8")
        assert unsafe_git_calls(source), relative
