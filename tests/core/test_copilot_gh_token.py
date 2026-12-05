"""The Copilot client reads the GitHub token from the `gh` the app points it at."""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

from core.agent_clients.copilot import CopilotAgentClient

_spec = importlib.util.spec_from_file_location(
    "copilot_gh_token_gh_fake", Path(__file__).resolve().parents[1] / "gh_fake.py"
)
_gh_fake = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = _gh_fake
_spec.loader.exec_module(_gh_fake)


def test_the_token_comes_from_gh_and_a_missing_scope_is_said(
    tmp_path: Path, monkeypatch, capsys
):
    gh = _gh_fake.write_fake_gh(
        tmp_path / "gh",
        {
            "auth token": {"stdout": "gho_test0000\n"},
            "auth status": {"stdout": "Token scopes: 'gist', 'repo'\n"},
        },
    )
    monkeypatch.setenv("GITHUB_CLI_PATH", str(gh.path))

    assert CopilotAgentClient._get_github_token_from_cli() == "gho_test0000"

    assert [c[:2] for c in gh.calls()] == [["auth", "token"], ["auth", "status"]]
    assert "missing 'copilot' scope" in capsys.readouterr().out


def test_gh_without_a_token_gives_none(tmp_path: Path, monkeypatch):
    gh = _gh_fake.write_fake_gh(
        tmp_path / "gh", {"auth token": {"stderr": "not logged in", "code": 1}}
    )
    monkeypatch.setenv("GITHUB_CLI_PATH", str(gh.path))

    assert CopilotAgentClient._get_github_token_from_cli() == ""
