"""The Jira connector runner the desktop app calls (``runners/jira/connector_call.py``).

Every value reaches it as an argument and is checked before Jira is
contacted; the credentials come from the environment only. Jira is a local
HTTP server answering like Jira Cloud, so each request it would see is real.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
from runners.jira import connector_call
from runners.jira.connector_call import CallError, call, main

RUNNER = Path(connector_call.__file__)
REPO_ROOT = Path(__file__).resolve().parents[3]


def _issue(key: str, **fields: Any) -> dict[str, Any]:
    base = {
        "summary": f"Summary of {key}",
        "status": {"name": "À faire", "id": "1", "statusCategory": {"key": "new"}},
        "issuetype": {"name": "Bogue"},
        "priority": {"name": "Haute"},
        "labels": ["ui"],
        "project": {"key": key.split("-")[0]},
    }
    base.update(fields)
    return {"id": "100", "key": key, "fields": base}


@pytest.fixture
def jira(fake_api, monkeypatch):
    fake_api.answer("GET", "/rest/api/3/myself", {"accountId": "me"})
    fake_api.answer("GET", "/rest/api/3/field", [])
    monkeypatch.setenv("JIRA_URL", fake_api.url + "/")
    monkeypatch.setenv("JIRA_EMAIL", "ada@example.com")
    monkeypatch.setenv("JIRA_API_TOKEN", "jira-token")
    monkeypatch.setenv("JIRA_PROJECT_KEY", "wp")
    # The fake Jira is a local address: name the deployment it answers as.
    monkeypatch.setenv("JIRA_DEPLOYMENT", "cloud")
    return fake_api


def _answer(capsys, argv: list[str]) -> tuple[int, dict[str, Any]]:
    code = main(argv)
    return code, json.loads(capsys.readouterr().out.strip().splitlines()[-1])


class TestCall:
    def test_lists_the_default_project_newest_first(self, jira):
        jira.answer(
            "GET",
            "/rest/api/3/search/jql",
            {"issues": [_issue("WP-2"), _issue("WP-1")], "isLast": True},
        )

        items = call("list_issues", {"max_results": 5})

        assert [i["id"] for i in items] == ["WP-2", "WP-1"]
        assert items[0]["url"] == f"{jira.url}/browse/WP-2"
        assert items[0]["state"] == "À faire"
        assert items[0]["stateCategory"] == "new"
        assert items[0]["workItemType"] == "Bogue"
        query = jira.last("GET", "/rest/api/3/search/jql")["query"]
        assert query["jql"] == 'project = "WP" ORDER BY created DESC'
        assert query["maxResults"] == "5"

    def test_a_project_key_given_wins_and_the_size_is_bounded(self, jira):
        jira.answer("GET", "/rest/api/3/search/jql", {"issues": [], "isLast": True})

        assert call("list_issues", {"project_key": "Shop", "max_results": 10**6}) == []

        query = jira.last("GET", "/rest/api/3/search/jql")["query"]
        assert query["jql"].startswith('project = "SHOP"')
        assert query["maxResults"] == "100"

    def test_without_a_project_key_nothing_is_asked(self, jira, monkeypatch):
        monkeypatch.delenv("JIRA_PROJECT_KEY")

        with pytest.raises(CallError) as caught:
            call("list_issues", {"project_key": None})

        assert caught.value.code == "JIRA_PROJECT_KEY_REQUIRED"
        assert jira.seen == []

    @pytest.mark.parametrize(
        ("operation", "params", "code"),
        [
            ("get_issue", {"issue_key": "WP-1/comment"}, "JIRA_INVALID_ISSUE_KEY"),
            ("get_issue", {"issue_key": "../x"}, "JIRA_INVALID_ISSUE_KEY"),
            ("get_issue", {}, "JIRA_INVALID_ISSUE_KEY"),
            ("list_issues", {"project_key": 'WP" OR 1=1'}, "JIRA_INVALID_PROJECT_KEY"),
            ("list_issues", {"max_results": "many"}, "JIRA_API_ERROR"),
            ("delete_everything", {}, "JIRA_API_ERROR"),
        ],
    )
    def test_a_malformed_value_is_refused_before_jira(
        self, jira, operation, params, code
    ):
        with pytest.raises(CallError) as caught:
            call(operation, params)

        assert caught.value.code == code
        assert jira.seen == []

    def test_reads_one_issue(self, jira):
        jira.answer("GET", "/rest/api/3/issue/WP-7", _issue("WP-7"))

        item = call("get_issue", {"issue_key": "wp-7"})

        assert item["id"] == "WP-7"
        assert item["priority"] == "Haute"
        assert item["tags"] == ["ui"]

    def test_the_connection_test_checks_the_project(self, jira):
        jira.answer("GET", "/rest/api/3/project/WP", {"key": "WP", "name": "WorkPilot"})

        assert call("test_connection", {}) == {
            "instanceUrl": jira.url,
            "projectKey": "WP",
        }
        assert jira.last("GET", "/rest/api/3/project/WP")

    @pytest.mark.parametrize("missing", ["JIRA_URL", "JIRA_EMAIL", "JIRA_API_TOKEN"])
    def test_not_configured(self, jira, monkeypatch, missing):
        monkeypatch.delenv(missing)

        with pytest.raises(CallError) as caught:
            call("test_connection", {})

        assert caught.value.code == "JIRA_NOT_CONFIGURED"


class TestAnswers:
    def test_data_on_one_line(self, jira, capsys):
        jira.answer("GET", "/rest/api/3/project/WP", {"key": "WP"})

        code, answer = _answer(capsys, ["/nowhere", "test_connection", "{}"])

        assert code == 0
        assert answer == {"data": {"instanceUrl": jira.url, "projectKey": "WP"}}

    @pytest.mark.parametrize(
        ("path", "status", "body", "code"),
        [
            ("/rest/api/3/myself", 401, {}, "JIRA_AUTH_FAILED"),
            ("/rest/api/3/myself", 403, {}, "JIRA_AUTH_FAILED"),
            ("/rest/api/3/project/WP", 404, {}, "JIRA_PROJECT_NOT_FOUND"),
            (
                "/rest/api/3/project/WP",
                500,
                {"errorMessages": ["boom"]},
                "JIRA_API_ERROR",
            ),
        ],
    )
    def test_failures_carry_their_code(self, jira, capsys, path, status, body, code):
        jira.answer("GET", path, body, status=status)

        exit_code, answer = _answer(capsys, ["/nowhere", "test_connection", "{}"])

        assert exit_code == 1
        assert answer["code"] == code
        assert "jira-token" not in answer["error"]

    def test_an_unknown_project_in_a_search(self, jira, capsys):
        jira.answer(
            "GET",
            "/rest/api/3/search/jql",
            {
                "errorMessages": [
                    "The value 'ZZ' does not exist for the field 'project'."
                ]
            },
            status=400,
        )

        _, answer = _answer(
            capsys, ["/nowhere", "list_issues", '{"project_key": "ZZ"}']
        )

        assert answer["code"] == "JIRA_PROJECT_NOT_FOUND"

    def test_an_unreachable_instance(self, monkeypatch, capsys):
        monkeypatch.setenv("JIRA_URL", "http://127.0.0.1:9")
        monkeypatch.setenv("JIRA_EMAIL", "ada@example.com")
        monkeypatch.setenv("JIRA_API_TOKEN", "jira-token")
        monkeypatch.delenv("JIRA_PROJECT_KEY", raising=False)

        _, answer = _answer(capsys, ["/nowhere", "test_connection", "{}"])

        assert answer["code"] == "JIRA_UNREACHABLE"

    @pytest.mark.parametrize("params", ["[1]", "not json"])
    def test_params_must_be_a_json_object(self, jira, capsys, params):
        exit_code, answer = _answer(capsys, ["/nowhere", "list_issues", params])

        assert exit_code == 1
        assert answer["code"] == "JIRA_API_ERROR"

    def test_usage(self, capsys):
        exit_code, answer = _answer(capsys, ["only-one"])

        assert exit_code == 1
        assert answer["error"].startswith("usage:")


def test_the_script_runs_with_its_values_as_arguments(tmp_path):
    """Run as the app runs it: values that read like code stay values."""
    env = {
        # Neither the caller's Jira settings nor a coverage hook.
        **{
            k: v
            for k, v in os.environ.items()
            if not k.startswith(("JIRA_", "COV_CORE", "COVERAGE_"))
        },
        "PYTHONIOENCODING": "utf-8",
    }
    result = subprocess.run(  # noqa: S603 - the interpreter and our own runner
        [
            sys.executable,
            str(RUNNER),
            str(REPO_ROOT),
            "get_issue",
            '{"issue_key": "\'); import os #"}',
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        env=env,
        cwd=tmp_path,
        check=False,
    )

    assert result.returncode == 1
    assert (
        json.loads(result.stdout.strip().splitlines()[-1])["code"]
        == "JIRA_INVALID_ISSUE_KEY"
    )


def test_the_server_settings_replace_the_environment(monkeypatch):
    """A call the team server makes reads its own settings, never the
    environment, and only for that call."""
    from runners.jira import connector_call

    monkeypatch.setenv("JIRA_URL", "https://env.atlassian.net")
    monkeypatch.setenv("JIRA_PROJECT_KEY", "ENV")
    seen: list[tuple[str, str]] = []

    def fake(operation, params):
        seen.append(
            (
                connector_call._setting("JIRA_URL"),
                connector_call._setting("JIRA_PROJECT_KEY"),
            )
        )
        return operation

    monkeypatch.setattr(connector_call, "call", fake)
    settings = {"JIRA_URL": "https://team.atlassian.net"}
    assert (
        connector_call.call_with(settings, "test_connection", {}) == "test_connection"
    )
    assert seen == [("https://team.atlassian.net", "")]
    assert connector_call._setting("JIRA_URL") == "https://env.atlassian.net"
