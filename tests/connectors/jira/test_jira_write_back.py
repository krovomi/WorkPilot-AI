"""What WorkPilot writes back to Jira (lot 4): the PR linked and commented
on the issue, the issue moved to the status the project chose, and the
statuses offered for that choice.

Jira is a local HTTP server answering like Jira Cloud (v3) or Data Center
(v2), so each request it would see is real.
"""

from __future__ import annotations

from typing import Any

import pytest
from runners.jira.connector_call import CallError, call

PR = "https://github.com/acme/shop/pull/42"


def _status(
    status_id: str, name: str, category: str = "indeterminate"
) -> dict[str, Any]:
    return {"id": status_id, "name": name, "statusCategory": {"key": category}}


@pytest.fixture(params=["cloud", "datacenter"])
def jira(request, fake_api, monkeypatch):
    """A connected Jira of each deployment, and its API root."""
    api = "/rest/api/3" if request.param == "cloud" else "/rest/api/2"
    fake_api.answer("GET", f"{api}/myself", {"accountId": "me", "name": "ada"})
    monkeypatch.setenv("JIRA_URL", fake_api.url)
    monkeypatch.setenv("JIRA_EMAIL", "ada@example.com")
    monkeypatch.setenv("JIRA_API_TOKEN", "jira-token")
    monkeypatch.setenv("JIRA_PROJECT_KEY", "WP")
    # The fake Jira is a local address: name the deployment it answers as.
    monkeypatch.setenv("JIRA_DEPLOYMENT", request.param)
    fake_api.api = api
    fake_api.deployment = request.param
    return fake_api


class TestListStatuses:
    def test_each_status_once_in_jira_order(self, jira):
        jira.answer(
            "GET",
            f"{jira.api}/project/WP/statuses",
            [
                {
                    "name": "Story",
                    "statuses": [
                        _status("1", "To Do", "new"),
                        _status("3", "In Review"),
                    ],
                },
                {
                    "name": "Bug",
                    "statuses": [
                        _status("1", "To Do", "new"),
                        _status("10001", "Done", "done"),
                    ],
                },
            ],
        )

        assert call("list_statuses", {}) == [
            {"id": "1", "name": "To Do", "category": "new"},
            {"id": "3", "name": "In Review", "category": "indeterminate"},
            {"id": "10001", "name": "Done", "category": "done"},
        ]

    def test_a_project_key_given_wins(self, jira):
        jira.answer("GET", f"{jira.api}/project/SHOP/statuses", [])

        assert call("list_statuses", {"project_key": "shop"}) == []

    def test_an_answer_that_is_not_a_list_gives_none(self, jira):
        jira.answer("GET", f"{jira.api}/project/WP/statuses", {"oops": True})

        assert call("list_statuses", {}) == []

    def test_no_project_key_is_named(self, jira, monkeypatch):
        monkeypatch.delenv("JIRA_PROJECT_KEY")

        with pytest.raises(CallError) as error:
            call("list_statuses", {})
        assert error.value.code == "JIRA_PROJECT_KEY_REQUIRED"


class TestLinkPullRequest:
    def test_links_and_comments_once(self, jira):
        jira.answer("POST", f"{jira.api}/issue/WP-7/remotelink", {"id": 1})
        jira.answer("POST", f"{jira.api}/issue/WP-7/comment", {"id": "9"})

        answer = call(
            "link_pull_request",
            {
                "issue_key": "wp-7",
                "pr_url": PR,
                "title": "  Fix\nthe  cart ",
                "comment": True,
            },
        )

        assert answer == {"linked": True, "commented": True}
        link = jira.last("POST", f"{jira.api}/issue/WP-7/remotelink")["json"]
        assert link["globalId"] == f"workpilot-pr={PR}"
        assert link["object"] == {"url": PR, "title": "Fix the cart"}
        body = jira.last("POST", f"{jira.api}/issue/WP-7/comment")["json"]["body"]
        if jira.deployment == "datacenter":
            assert body == f"Pull request opened by WorkPilot AI: [{PR}]"
        else:
            parts = body["content"][0]["content"]
            assert parts[0]["text"] == "Pull request opened by WorkPilot AI: "
            assert parts[1]["marks"] == [{"type": "link", "attrs": {"href": PR}}]

    def test_the_comment_follows_the_app_language(self, jira):
        jira.answer("POST", f"{jira.api}/issue/WP-7/remotelink", {"id": 1})
        jira.answer("POST", f"{jira.api}/issue/WP-7/comment", {"id": "9"})

        call(
            "link_pull_request",
            {"issue_key": "WP-7", "pr_url": PR, "comment": True, "language": "fr"},
        )

        body = jira.last("POST", f"{jira.api}/issue/WP-7/comment")["json"]["body"]
        text = (
            body if isinstance(body, str) else body["content"][0]["content"][0]["text"]
        )
        assert text.startswith("Pull request ouverte par WorkPilot AI :")

    def test_without_comment_only_the_link_is_written(self, jira):
        jira.answer("POST", f"{jira.api}/issue/WP-7/remotelink", {"id": 1})

        answer = call(
            "link_pull_request", {"issue_key": "WP-7", "pr_url": PR, "comment": "yes"}
        )

        assert answer == {"linked": True, "commented": False}
        assert (
            jira.last("POST", f"{jira.api}/issue/WP-7/remotelink")["json"]["object"][
                "title"
            ]
            == PR
        )
        assert not [s for s in jira.seen if s["path"].endswith("/comment")]

    @pytest.mark.parametrize(
        "url",
        [
            "",
            "ftp://x/y",
            "https://a b",
            "https://x/[y]",
            "https://x/y|z",
            "javascript:alert(1)",
        ],
    )
    def test_an_address_that_is_not_a_plain_web_address_is_refused_before_jira(
        self, jira, url
    ):
        with pytest.raises(CallError):
            call("link_pull_request", {"issue_key": "WP-7", "pr_url": url})
        assert not [s for s in jira.seen if s["method"] == "POST"]

    def test_a_malformed_issue_key_is_refused(self, jira):
        with pytest.raises(CallError) as error:
            call("link_pull_request", {"issue_key": "../x", "pr_url": PR})
        assert error.value.code == "JIRA_INVALID_ISSUE_KEY"


class TestMoveIssue:
    def _at(self, jira, status: dict[str, Any]) -> None:
        jira.answer(
            "GET",
            f"{jira.api}/issue/WP-7",
            {"key": "WP-7", "fields": {"status": status}},
        )

    def test_runs_the_transition_that_leads_to_the_status(self, jira):
        self._at(jira, _status("1", "To Do", "new"))
        jira.answer(
            "GET",
            f"{jira.api}/issue/WP-7/transitions",
            {
                "transitions": [
                    {"id": "11", "name": "Start", "to": _status("3", "In Progress")},
                    {
                        "id": "31",
                        "name": "Finish",
                        "to": _status("10001", "Done", "done"),
                    },
                ]
            },
        )
        jira.answer("POST", f"{jira.api}/issue/WP-7/transitions", {})

        assert call("move_issue", {"issue_key": "WP-7", "status_id": "10001"}) == {
            "moved": True,
            "status": "Done",
        }
        assert jira.last("POST", f"{jira.api}/issue/WP-7/transitions")["json"] == {
            "transition": {"id": "31"}
        }
        assert jira.last("GET", f"{jira.api}/issue/WP-7")["query"]["fields"] == "status"

    def test_an_issue_already_there_is_left_alone(self, jira):
        self._at(jira, _status("10001", "Done", "done"))

        assert call("move_issue", {"issue_key": "WP-7", "status_id": "10001"}) == {
            "moved": False,
            "status": "Done",
            "reason": "already",
        }
        assert not [s for s in jira.seen if s["path"].endswith("/transitions")]

    def test_no_transition_to_the_status_changes_nothing(self, jira):
        self._at(jira, _status("1", "To Do", "new"))
        jira.answer("GET", f"{jira.api}/issue/WP-7/transitions", {"transitions": []})

        assert call("move_issue", {"issue_key": "WP-7", "status_id": "10001"}) == {
            "moved": False,
            "status": "To Do",
            "reason": "no_transition",
        }
        assert not [s for s in jira.seen if s["method"] == "POST"]

    @pytest.mark.parametrize("status_id", ["", "Done", "1; x", None])
    def test_a_status_that_is_not_an_id_is_refused_before_jira(self, jira, status_id):
        with pytest.raises(CallError):
            call("move_issue", {"issue_key": "WP-7", "status_id": status_id})
        assert not [s for s in jira.seen if "/issue/" in s["path"]]
