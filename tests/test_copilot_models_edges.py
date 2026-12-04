"""Copilot models edges: odd entries, an exchange that answers nothing, the GitHub CLI's token."""

from __future__ import annotations

import subprocess

import copilot_models
import httpx
import pytest

CHAT = {"capabilities": {"type": "chat"}}


def _get(monkeypatch, exchange_status: int, models: list | None = None) -> None:
    def get(url, headers, timeout):
        request = httpx.Request("GET", url)
        if url == copilot_models.TOKEN_EXCHANGE_URL:
            return httpx.Response(
                exchange_status, json={"token": "bearer"}, request=request
            )
        return httpx.Response(200, json={"data": models or []}, request=request)

    monkeypatch.setattr(copilot_models.httpx, "get", get)


def test_entries_that_are_not_records_are_dropped():
    assert copilot_models.usable_chat_models(
        ["gpt", {"id": 3, **CHAT}, {"id": "a", **CHAT}]
    ) == [{"id": "a", **CHAT}]


def test_an_exchange_without_a_token_or_with_an_error_is_refused(monkeypatch):
    _get(monkeypatch, 204)
    with pytest.raises(ValueError, match="answered 204"):
        copilot_models._bearer("gh-token", {})
    _get(monkeypatch, 500)
    with pytest.raises(httpx.HTTPStatusError):
        copilot_models._bearer("gh-token", {})


def test_a_model_listed_twice_is_offered_once(monkeypatch):
    monkeypatch.setenv("GITHUB_TOKEN", "gh-token")
    _get(
        monkeypatch,
        200,
        [{"id": "gpt-4.1", **CHAT}, {"id": "gpt-4.1", "name": "again", **CHAT}],
    )
    assert [entry["value"] for entry in copilot_models.fetch_catalog()] == ["gpt-4.1"]


class TestGithubToken:
    @pytest.fixture(autouse=True)
    def _cli(self, monkeypatch):
        monkeypatch.delenv("GITHUB_TOKEN", raising=False)
        monkeypatch.setenv("GITHUB_CLI_PATH", "/opt/gh")

    def _run(self, monkeypatch, answer) -> list:
        calls = []

        def run(cmd, **kwargs):
            calls.append(cmd)
            if isinstance(answer, BaseException):
                raise answer
            return answer

        monkeypatch.setattr(subprocess, "run", run)
        return calls

    def test_the_cli_token_is_read_when_it_is_signed_in(self, monkeypatch):
        calls = self._run(
            monkeypatch, subprocess.CompletedProcess([], 0, "gho_abc\n", "")
        )
        assert copilot_models._github_token() == "gho_abc"
        assert calls == [["/opt/gh", "auth", "token", "--hostname", "github.com"]]

    def test_a_signed_out_or_broken_cli_gives_no_token(self, monkeypatch):
        self._run(monkeypatch, subprocess.CompletedProcess([], 1, "", "not logged in"))
        assert copilot_models._github_token() == ""
        self._run(monkeypatch, subprocess.TimeoutExpired("gh", 10))
        assert copilot_models._github_token() == ""

    def test_no_cli_gives_no_token(self, monkeypatch):
        monkeypatch.delenv("GITHUB_CLI_PATH")
        monkeypatch.setattr("shutil.which", lambda name: None)
        assert copilot_models._github_token() == ""
