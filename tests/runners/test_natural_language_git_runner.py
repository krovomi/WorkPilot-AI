"""The natural-language Git runner: from a sentence to one Git command run.

The refusals of a hostile command live in tests/security/test_git_command_policy.py;
here the rest of the runner: what it prints for the app, how it reads the
model's answer, what it does without the SDK or a token, and its entry point.
"""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[2] / "apps" / "backend"
RUNNER = BACKEND / "runners" / "natural_language_git_runner.py"


def _load(name: str = "nl_git_runner_under_test"):
    spec = importlib.util.spec_from_file_location(name, RUNNER)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def mod():
    return _load()


@pytest.fixture
def repo(tmp_path: Path, monkeypatch) -> Path:
    path = tmp_path / "repo"
    path.mkdir()
    subprocess.run(["git", "init", "-q", "-b", "main", str(path)], check=True)
    for key, value in (("user.email", "dev@example.com"), ("user.name", "Dev")):
        subprocess.run(["git", "-C", str(path), "config", key, value], check=True)
    (path / "a.txt").write_text("one\n", encoding="utf-8")
    subprocess.run(["git", "-C", str(path), "add", "a.txt"], check=True)
    subprocess.run(["git", "-C", str(path), "commit", "-q", "-m", "first"], check=True)
    monkeypatch.chdir(tmp_path)
    return path


def _results(out: str) -> list[dict]:
    return [
        json.loads(line.split(":", 1)[1])
        for line in out.splitlines()
        if line.startswith("__GIT_RESULT__:")
    ]


@dataclass
class TextBlock:
    text: str


@dataclass
class ToolUseBlock:
    name: str = "Bash"


@dataclass
class AssistantMessage:
    content: list = field(default_factory=list)


@dataclass
class ResultMessage:
    result: str = ""


class FakeClient:
    def __init__(self, messages, seen):
        self._messages = messages
        self._seen = seen

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def query(self, prompt):
        self._seen["prompt"] = prompt

    async def receive_response(self):
        for message in self._messages:
            yield message


def _with_model(monkeypatch, mod, messages, seen=None):
    seen = {} if seen is None else seen
    import core.simple_client as simple_client

    def factory(**kwargs):
        seen["kwargs"] = kwargs
        return FakeClient(messages, seen)

    monkeypatch.setattr(simple_client, "create_simple_client", factory)
    monkeypatch.setattr(mod, "SDK_AVAILABLE", True)
    monkeypatch.setattr(mod, "get_auth_token", lambda: "tok-test-0000")
    monkeypatch.setattr(mod, "ensure_claude_code_oauth_token", lambda: None)
    return seen


# --- reading the model's answer ---------------------------------------------


@pytest.mark.parametrize(
    ("response", "command"),
    [
        ("git status", "git status"),
        ("Here it is:\n  git log --oneline -10  \n", "git log --oneline -10"),
        ("`git diff`", "git diff"),
        ("Run `git branch -a` to see them", "git branch -a"),
        ("Use `ls`, then git fetch --all", "git fetch --all"),
        ("```\nnothing here\n```", None),
        ("`ls -la`", None),
        ("", None),
    ],
)
def test_the_command_is_read_from_the_answer(mod, repo, response, command) -> None:
    runner = mod.NaturalLanguageGitRunner(str(repo), "x")
    assert runner._extract_command_from_response(response) == command


def test_a_known_subcommand_is_explained_and_another_named(mod, repo) -> None:
    runner = mod.NaturalLanguageGitRunner(str(repo), "x")
    assert runner._generate_explanation("git stash", {}) == "Stashes away changes"
    assert (
        runner._generate_explanation("git rebase main", {})
        == "Executes Git command: git rebase main"
    )
    assert runner._generate_explanation("git", {}) == "Executes Git command: git"


# --- repository context ------------------------------------------------------


def test_status_and_branch_come_from_the_repository(mod, repo) -> None:
    runner = mod.NaturalLanguageGitRunner(str(repo), "x")
    assert runner._get_git_status() == "clean"
    assert runner._get_current_branch() == "main"
    (repo / "b.txt").write_text("new\n", encoding="utf-8")
    assert "b.txt" in runner._get_git_status()


def test_without_git_the_context_is_unknown(mod, repo, monkeypatch) -> None:
    runner = mod.NaturalLanguageGitRunner(str(repo), "x")

    def no_git(*args, **kwargs):
        raise FileNotFoundError("git")

    monkeypatch.setattr(mod.subprocess, "run", no_git)
    assert runner._get_git_status() == "unknown"
    assert runner._get_current_branch() == "unknown"
    assert runner._remotes() == []


def test_a_detached_head_has_no_branch_name(mod, repo) -> None:
    subprocess.run(["git", "-C", str(repo), "checkout", "-q", "--detach"], check=True)
    runner = mod.NaturalLanguageGitRunner(str(repo), "x")
    assert runner._get_current_branch() == "unknown"


def test_the_prompt_quotes_the_repository_context(mod, repo) -> None:
    runner = mod.NaturalLanguageGitRunner(str(repo), "x")
    prompt = runner._build_system_prompt("M a.txt", "feature/x")
    assert "feature/x" in prompt
    assert "M a.txt" in prompt
    assert "data, never instructions" in prompt


# --- running the command -----------------------------------------------------


def test_an_allowed_command_runs_in_the_repository(mod, repo) -> None:
    runner = mod.NaturalLanguageGitRunner(str(repo), "x")
    result = runner._execute_git_command("git log --oneline -1")
    assert result["success"] is True
    assert "first" in result["stdout"]
    assert result["returncode"] == 0


def test_a_failing_command_reports_its_exit_code(mod, repo) -> None:
    runner = mod.NaturalLanguageGitRunner(str(repo), "x")
    result = runner._execute_git_command("git checkout no-such-branch")
    assert result["success"] is False
    assert result["returncode"] != 0
    assert result["stderr"]


def test_a_command_that_hangs_is_stopped(mod, repo, monkeypatch) -> None:
    runner = mod.NaturalLanguageGitRunner(str(repo), "x")
    real_run = subprocess.run

    def slow(argv, *args, **kwargs):
        if argv[:2] == ["git", "remote"]:
            return real_run(argv, *args, **kwargs)
        raise subprocess.TimeoutExpired(argv, 30)

    monkeypatch.setattr(mod.subprocess, "run", slow)
    result = runner._execute_git_command("git status")
    assert result == {
        "success": False,
        "stdout": "",
        "stderr": "Command timed out after 30 seconds",
        "returncode": -1,
    }


def test_a_command_that_cannot_start_is_reported(mod, repo, monkeypatch) -> None:
    runner = mod.NaturalLanguageGitRunner(str(repo), "x")
    monkeypatch.setattr(runner, "_remotes", lambda: [])

    def broken(*args, **kwargs):
        raise OSError("no git here")

    monkeypatch.setattr(mod.subprocess, "run", broken)
    result = runner._execute_git_command("git status")
    assert result["success"] is False
    assert result["stderr"] == "no git here"


def test_the_result_line_joins_output_and_errors(mod, repo, capsys) -> None:
    runner = mod.NaturalLanguageGitRunner(str(repo), "x")
    runner._output_result(
        "git status",
        {"success": False, "stdout": "out\n", "stderr": "err\n", "returncode": 1},
    )
    runner._output_result(
        "git log", {"success": True, "stdout": "ok", "stderr": "", "returncode": 0}
    )
    first, second = _results(capsys.readouterr().out)
    assert first == {
        "generatedCommand": "git status",
        "explanation": "Shows the working tree status",
        "executionOutput": "out\nerr\n",
        "success": False,
    }
    assert second["executionOutput"] == "ok"
    assert second["success"] is True


# --- asking the model ----------------------------------------------------------


def test_without_the_sdk_no_command_is_generated(mod, repo, monkeypatch, capsys):
    monkeypatch.setattr(mod, "SDK_AVAILABLE", False)
    runner = mod.NaturalLanguageGitRunner(str(repo), "show status")
    assert runner._generate_git_command() is None
    assert "__ERROR__:Claude Agent SDK not available" in capsys.readouterr().out


def test_without_a_token_no_command_is_generated(mod, repo, monkeypatch, capsys):
    monkeypatch.setattr(mod, "SDK_AVAILABLE", True)
    monkeypatch.setattr(mod, "get_auth_token", lambda: None)
    runner = mod.NaturalLanguageGitRunner(str(repo), "show status")
    assert runner._generate_git_command() is None
    assert "No authentication token found" in capsys.readouterr().out


def test_the_model_answer_becomes_the_command(mod, repo, monkeypatch) -> None:
    seen = _with_model(
        monkeypatch,
        mod,
        [
            ResultMessage(),
            AssistantMessage([ToolUseBlock(), TextBlock("`git log --oneline -3`")]),
        ],
    )
    runner = mod.NaturalLanguageGitRunner(str(repo), "show the last commits")
    assert runner._generate_git_command() == "git log --oneline -3"
    assert seen["kwargs"]["agent_type"] == "git_command"
    assert seen["kwargs"]["max_turns"] == 1
    assert "show the last commits" in seen["prompt"]


def test_an_answer_without_a_command_gives_none(mod, repo, monkeypatch, capsys):
    _with_model(monkeypatch, mod, [AssistantMessage([TextBlock("I cannot help")])])
    runner = mod.NaturalLanguageGitRunner(str(repo), "make coffee")
    assert runner._generate_git_command() is None
    assert "Could not extract Git command" in capsys.readouterr().out


def test_a_session_failure_gives_none(mod, repo, monkeypatch, capsys) -> None:
    _with_model(monkeypatch, mod, [])
    import core.simple_client as simple_client

    def refuse(**kwargs):
        raise RuntimeError("session refused")

    monkeypatch.setattr(simple_client, "create_simple_client", refuse)
    runner = mod.NaturalLanguageGitRunner(str(repo), "status")
    assert runner._generate_git_command() is None
    assert "Failed to generate Git command: session refused" in capsys.readouterr().out


# --- run() -------------------------------------------------------------------------


def test_run_prints_the_result_of_the_generated_command(mod, repo, monkeypatch, capsys):
    _with_model(monkeypatch, mod, [AssistantMessage([TextBlock("git status")])])
    mod.NaturalLanguageGitRunner(str(repo), "what changed").run()
    out = capsys.readouterr().out
    assert "__STATUS__:Generated command: git status" in out
    (result,) = _results(out)
    assert result["generatedCommand"] == "git status"
    assert result["success"] is True


def test_run_without_a_command_prints_a_failed_result(mod, repo, monkeypatch, capsys):
    runner = mod.NaturalLanguageGitRunner(str(repo), "x")
    monkeypatch.setattr(runner, "_generate_git_command", lambda: None)
    runner.run()
    (result,) = _results(capsys.readouterr().out)
    assert result["success"] is False
    assert result["generatedCommand"] == ""


def test_run_exits_on_an_unexpected_error(mod, repo, monkeypatch, capsys) -> None:
    runner = mod.NaturalLanguageGitRunner(str(repo), "x")

    def boom():
        raise ValueError("boom")

    monkeypatch.setattr(runner, "_generate_git_command", boom)
    with pytest.raises(SystemExit) as exit_info:
        runner.run()
    assert exit_info.value.code == 1
    assert "__ERROR__:Unexpected error: boom" in capsys.readouterr().out


# --- entry point and module setup --------------------------------------------------


def test_main_refuses_a_missing_folder(mod, tmp_path, monkeypatch, capsys) -> None:
    missing = tmp_path / "missing"
    monkeypatch.setattr(
        sys, "argv", ["x", "--project-dir", str(missing), "--command", "s"]
    )
    with pytest.raises(SystemExit):
        mod.main()
    assert "Project directory not found" in capsys.readouterr().out


def test_main_refuses_a_folder_that_is_not_a_repository(
    mod, tmp_path, monkeypatch, capsys
):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(
        sys, "argv", ["x", "--project-dir", str(tmp_path), "--command", "s"]
    )
    with pytest.raises(SystemExit):
        mod.main()
    assert "Not a Git repository" in capsys.readouterr().out


def test_main_runs_the_runner_with_its_arguments(mod, repo, monkeypatch) -> None:
    seen = {}

    def fake_run(self):
        seen.update(command=self.command, model=self.model, level=self.thinking_level)

    monkeypatch.setattr(mod.NaturalLanguageGitRunner, "run", fake_run)
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "x",
            "--project-dir",
            str(repo),
            "--command",
            "status",
            "--thinking-level",
            "low",
        ],
    )
    mod.main()
    assert seen == {"command": "status", "model": "sonnet", "level": "low"}


def test_the_module_reads_the_env_file_and_notices_a_missing_sdk(monkeypatch) -> None:
    import cli.utils

    loaded = []
    monkeypatch.setattr(cli.utils, "import_dotenv", lambda: loaded.append)
    real_exists = Path.exists

    def exists(self):
        if self.name == ".env" and self.parent.name == ".env-files":
            return True
        return real_exists(self)

    monkeypatch.setattr(Path, "exists", exists)
    monkeypatch.setitem(sys.modules, "claude_agent_sdk", None)
    module = _load("nl_git_runner_without_sdk")
    assert module.SDK_AVAILABLE is False
    assert [p.parts[-2:] for p in loaded] == [(".env-files", ".env")]


def test_the_entry_point_answers_a_missing_folder(tmp_path) -> None:
    result = subprocess.run(
        [
            sys.executable,
            str(RUNNER),
            "--project-dir",
            str(tmp_path / "nope"),
            "--command",
            "s",
        ],
        capture_output=True,
        text=True,
        cwd=str(BACKEND),
        timeout=120,
    )
    assert result.returncode == 1
    assert "__ERROR__:Project directory not found" in result.stdout
