"""The guardrails runner's refusals and its dry run over a diff.

The rules themselves are in tests/security/test_guardrails_policy.py.
"""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

BACKEND = Path(__file__).resolve().parents[2] / "apps" / "backend"


@pytest.fixture
def mod():
    path = BACKEND / "runners" / "guardrails_runner.py"
    spec = importlib.util.spec_from_file_location("guardrails_runner_cli_test", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    for key, value in (("user.email", "dev@example.com"), ("user.name", "Dev")):
        subprocess.run(["git", "-C", str(tmp_path), "config", key, value], check=True)
    (tmp_path / "a.txt").write_text("one\n", encoding="utf-8")
    subprocess.run(["git", "-C", str(tmp_path), "add", "a.txt"], check=True)
    subprocess.run(["git", "-C", str(tmp_path), "commit", "-q", "-m", "a"], check=True)
    return tmp_path


def _main(mod, monkeypatch, capsys, *argv) -> tuple[int, str, object]:
    monkeypatch.setattr(sys, "argv", ["guardrails_runner.py", *argv])
    code = 0
    try:
        mod.main()
    except SystemExit as exit_info:
        code = exit_info.code
    prefix, _, payload = capsys.readouterr().out.strip().splitlines()[-1].partition(":")
    return code, prefix, json.loads(payload)


def test_an_option_is_not_a_ref(mod, repo) -> None:
    with pytest.raises(RuntimeError, match="Not a git ref"):
        mod.check_diff(repo, "--output=/tmp/x")


def test_a_policy_with_errors_checks_no_file(mod, repo, monkeypatch) -> None:
    import security.guardrail_policy as policy_module

    broken = SimpleNamespace(
        errors=["bad rule"], to_dict=lambda: {"errors": ["bad rule"]}
    )
    monkeypatch.setattr(policy_module, "load_policy", lambda project: broken)
    assert mod.check_diff(repo, "HEAD") == {
        "policy": {"errors": ["bad rule"]},
        "files": [],
        "ref": "HEAD",
    }


def test_an_unknown_ref_is_the_git_error(mod, repo) -> None:
    with pytest.raises(RuntimeError, match="no-such-ref"):
        mod.check_diff(repo, "no-such-ref")


def test_a_file_that_cannot_be_read_is_skipped(mod, repo, monkeypatch) -> None:
    (repo / "a.txt").write_text("two\n", encoding="utf-8")
    (repo / "locked.txt").write_text("new\n", encoding="utf-8")
    real_read = Path.read_text

    def read_text(self, *args, **kwargs):
        if self.name == "locked.txt":
            raise PermissionError("locked")
        return real_read(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", read_text)
    result = mod.check_diff(repo, "HEAD")
    assert result["checked"] == 2
    assert result["files"] == []


def test_a_missing_project_is_refused(mod, tmp_path, monkeypatch, capsys) -> None:
    code, prefix, message = _main(
        mod, monkeypatch, capsys, "validate", "--project-path", str(tmp_path / "x")
    )
    assert (code, prefix) == (1, "GUARDRAILS_ERROR")
    assert message.startswith("Project path does not exist")


def test_a_tool_input_must_be_an_object(mod, repo, monkeypatch, capsys) -> None:
    code, prefix, message = _main(
        mod, monkeypatch, capsys, "test", "--project-path", str(repo), "--input", "[1]"
    )
    assert (code, prefix, message) == (
        1,
        "GUARDRAILS_ERROR",
        "--input must be a JSON object",
    )


def test_activity_reads_the_ledger(mod, repo, monkeypatch, capsys) -> None:
    import security.guardrail_ledger as ledger

    monkeypatch.setattr(ledger, "activity", lambda project: {"pending": [], "log": []})
    code, prefix, result = _main(
        mod, monkeypatch, capsys, "activity", "--project-path", str(repo)
    )
    assert (code, prefix, result) == (
        0,
        "GUARDRAILS_RESULT",
        {"pending": [], "log": []},
    )


def test_an_answer_needs_a_request_and_a_decision(mod, repo, monkeypatch, capsys):
    code, prefix, message = _main(
        mod, monkeypatch, capsys, "answer", "--project-path", str(repo), "--approve"
    )
    assert (code, prefix) == (1, "GUARDRAILS_ERROR")
    assert message == "answer needs --request and --approve or --refuse"
