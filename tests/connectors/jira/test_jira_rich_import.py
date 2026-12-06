"""The import panel's search and the agile fields of an issue (lot 3).

Jira is a local HTTP server answering like Jira Cloud (``/rest/api/3``) or
Data Center (``/rest/api/2``); the deployment is named, a local address is
never an Atlassian-hosted one.
"""

from __future__ import annotations

from typing import Any

import pytest
from runners.jira.connector_call import CallError, call

from src.connectors.jira.agile_fields import (
    EPIC_LINK_TYPE,
    SPRINT_TYPE,
    STORY_POINTS_TYPE,
    current_sprint,
    detect_field_ids,
    is_epic,
    read_parent,
    read_sprints,
    read_story_points,
)
from src.connectors.jira.client import JiraClient
from src.connectors.jira.connector import JiraConnector
from src.connectors.jira.jql import (
    InvalidSearch,
    Search,
    build_jql,
    names_project,
    quote,
    search_words,
)

TOKEN = "jira-token"

FIELDS = [
    {"id": "summary", "name": "Summary", "schema": {"type": "string"}},
    {
        "id": "customfield_10016",
        "name": "Story point estimate",
        "schema": {"type": "number", "custom": STORY_POINTS_TYPE},
    },
    {"id": "customfield_10026", "name": "Story Points", "schema": {"type": "number"}},
    {
        "id": "customfield_10020",
        "name": "Sprint",
        "schema": {"type": "array", "custom": SPRINT_TYPE},
    },
    {
        "id": "customfield_10014",
        "name": "Epic Link",
        "schema": {"custom": EPIC_LINK_TYPE},
    },
    {"id": "customfield_10042", "name": "Acceptance Criteria"},
]

SPRINT_DICT = {
    "id": 7,
    "name": "Sprint 7",
    "state": "active",
    "boardId": 1,
    "goal": "Ship  the\nimport",
    "startDate": "2026-12-01T09:00:00.000Z",
    "endDate": "2026-12-14T17:00:00.000Z",
}


def _issue(key: str, **fields: Any) -> dict[str, Any]:
    base = {
        "summary": f"Summary of {key}",
        "status": {"name": "To Do", "id": "1", "statusCategory": {"key": "new"}},
        "issuetype": {"name": "Story"},
        "project": {"key": key.split("-")[0]},
        "labels": ["front"],
        "components": [{"name": "Billing"}, {"name": "API"}, {"nope": 1}],
        "updated": "2026-12-04T10:00:00.000+0000",
    }
    base.update(fields)
    return {"id": "100", "key": key, "fields": base}


# ── agile_fields ─────────────────────────────────────────────────────


class TestFieldDetection:
    def test_types_first_then_names(self):
        ids = detect_field_ids(FIELDS)

        assert ids.story_points == ["customfield_10016", "customfield_10026"]
        assert ids.sprint == "customfield_10020"
        assert ids.epic_link == "customfield_10014"
        assert ids.acceptance_criteria == "customfield_10042"
        assert ids.requested() == [
            "customfield_10016",
            "customfield_10026",
            "customfield_10020",
            "customfield_10014",
            "customfield_10042",
        ]

    def test_names_alone_and_odd_entries(self):
        ids = detect_field_ids(
            [
                "not a field",
                {"name": "Sprint"},
                {"key": "cf_1", "name": "Points d'histoire"},
                {"id": "cf_2", "name": "Story Points", "schema": {"type": "string"}},
                {"id": "cf_3", "name": "Sprint", "schema": {"type": "array"}},
                {"id": "cf_4", "name": "Epic Link"},
            ]
        )

        assert ids.story_points == ["cf_1"]
        assert ids.sprint == "cf_3"
        assert ids.epic_link == "cf_4"
        assert ids.acceptance_criteria is None

    def test_a_list_that_is_not_one(self):
        assert detect_field_ids({"errorMessages": []}).requested() == []


class TestValues:
    def test_story_points(self):
        assert read_story_points([None, "5", True, -1, 3]) == 3.0
        assert read_story_points([2.5]) == 2.5
        assert read_story_points([5000, None]) is None
        assert read_story_points([]) is None

    def test_sprints_as_objects(self):
        sprints = read_sprints([SPRINT_DICT, {"id": "x", "name": "Bad"}, {"id": 2}])

        assert sprints == [
            {
                "id": 7,
                "name": "Sprint 7",
                "state": "active",
                "goal": "Ship the import",
                "startDate": "2026-12-01",
                "endDate": "2026-12-14",
            }
        ]

    def test_sprints_as_older_data_center_strings(self):
        legacy = (
            "com.atlassian.greenhopper.service.sprint.Sprint@1a2b[id=12,rapidViewId=3,"
            "state=CLOSED,name=Sprint 12, team A,goal=<null>,startDate=2026-11-01T09:00:00.000Z,"
            "endDate=<null>,completeDate=<null>,sequence=12]"
        )

        assert read_sprints([legacy, "garbage", 3]) == [
            {
                "id": 12,
                "name": "Sprint 12, team A",
                "state": "closed",
                "startDate": "2026-11-01",
            }
        ]
        assert read_sprints("not a list") == []

    def test_current_sprint(self):
        closed = {"id": 1, "name": "A", "state": "closed"}
        future = {"id": 2, "name": "B", "state": "future"}
        active = {"id": 3, "name": "C", "state": "active"}

        assert current_sprint([closed, future, active]) == active
        assert current_sprint([closed, future]) == future
        assert current_sprint([closed]) == closed
        assert current_sprint([]) is None

    def test_parent_and_epic(self):
        epic = read_parent(
            {
                "key": "WP-1",
                "fields": {
                    "summary": "Billing",
                    "issuetype": {"name": "Épopée", "hierarchyLevel": 1},
                },
            }
        )
        story = read_parent({"key": "WP-2", "fields": {"issuetype": {"name": "Story"}}})

        assert epic == {
            "key": "WP-1",
            "summary": "Billing",
            "type": "Épopée",
            "hierarchyLevel": 1,
        }
        assert is_epic(epic)
        assert not is_epic(story)
        assert is_epic({"key": "X-1", "type": "Epic"})
        assert not is_epic(None)
        assert read_parent({"fields": {}}) is None
        assert read_parent("WP-1") is None


# ── jql ──────────────────────────────────────────────────────────────


class TestJql:
    def test_an_empty_search_is_the_project_newest_first(self):
        assert build_jql("WP", Search()) == 'project = "WP" ORDER BY created DESC'

    def test_every_choice_together(self):
        jql = build_jql(
            "WP",
            Search(
                text='login "fails" (500)',
                mine=True,
                current_sprint=True,
                open_only=True,
                types=["Bug", "Bug", 'Sub "task"'],
                statuses=["In Progress"],
            ),
        )

        assert jql == (
            'project = "WP" AND text ~ "login fails 500" AND assignee = currentUser()'
            " AND sprint in openSprints() AND statusCategory != Done"
            ' AND issuetype in ("Bug", "Sub \\"task\\"") AND status in ("In Progress")'
            " ORDER BY created DESC"
        )

    def test_a_person_s_jql_keeps_its_order(self):
        jql = build_jql(
            "WP", Search(jql='labels = "order by" AND priority = High\n order  by rank')
        )

        assert jql == (
            'project = "WP" AND (labels = "order by" AND priority = High) order  by rank'
        )

    def test_a_jql_naming_projects_chooses_them(self):
        assert build_jql("WP", Search(jql="project in (A, B)")) == (
            "(project in (A, B)) ORDER BY created DESC"
        )
        assert names_project("Project = X")
        assert not names_project('summary ~ "project = X"')
        assert build_jql(None, Search(jql="ORDER BY updated")) == "ORDER BY updated"

    def test_quotes_and_words(self):
        assert quote('a"b\\c') == '"a\\"b\\\\c"'
        assert search_words("  a+b  c:d ") == "a b c d"
        assert (
            build_jql("WP", Search(text="***"))
            == 'project = "WP" ORDER BY created DESC'
        )

    @pytest.mark.parametrize(
        "search",
        [
            Search(text="x" * 201),
            Search(jql="x" * 2001),
            Search(jql="a\x00b"),
            Search(types=["t"] * 21),
            Search(statuses=[""]),
            Search(statuses=["s" * 256]),
        ],
    )
    def test_refused_searches(self, search):
        with pytest.raises(InvalidSearch):
            build_jql("WP", search)


# ── connector ────────────────────────────────────────────────────────


@pytest.fixture
def cloud(fake_api):
    fake_api.answer("GET", "/rest/api/3/myself", {"accountId": "me"})
    fake_api.answer("GET", "/rest/api/3/field", FIELDS)
    client = JiraClient(
        fake_api.url, email="ada@example.com", token=TOKEN, deployment="cloud"
    )
    client.connect()
    return fake_api, JiraConnector(client)


@pytest.fixture
def datacenter(fake_api):
    fake_api.answer("GET", "/rest/api/2/myself", {"name": "ada"})
    fake_api.answer("GET", "/rest/api/2/field", FIELDS)
    client = JiraClient(fake_api.url, token=TOKEN, deployment="datacenter")
    client.connect()
    return fake_api, JiraConnector(client)


class TestCloudSearch:
    def test_a_page_reads_the_agile_fields(self, cloud):
        jira, connector = cloud
        jira.answer(
            "GET",
            "/rest/api/3/search/jql",
            {
                "issues": [
                    _issue(
                        "WP-2",
                        customfield_10016=None,
                        customfield_10026=5,
                        customfield_10020=[SPRINT_DICT],
                        parent={
                            "key": "WP-1",
                            "fields": {
                                "summary": "Billing",
                                "issuetype": {"name": "Epic", "hierarchyLevel": 1},
                            },
                        },
                    )
                ],
                "nextPageToken": "tok-2",
                "isLast": False,
            },
        )

        issues, following = connector.search_page('project = "WP"', 500, "tok-1")

        assert following == "tok-2"
        issue = issues[0]
        assert issue.story_points == 5.0
        assert issue.sprints[0]["name"] == "Sprint 7"
        assert issue.parent == {
            "key": "WP-1",
            "summary": "Billing",
            "type": "Epic",
            "hierarchyLevel": 1,
        }
        assert issue.epic == {"key": "WP-1", "summary": "Billing"}
        assert issue.components == ["Billing", "API"]
        query = jira.last("GET", "/rest/api/3/search/jql")["query"]
        assert query["nextPageToken"] == "tok-1"
        assert query["maxResults"] == "100"
        assert query["fields"].endswith(
            "components,parent,timespent,customfield_10016,customfield_10026,"
            "customfield_10020,customfield_10014,customfield_10042"
        )

    def test_the_last_page_has_no_cursor(self, cloud):
        jira, connector = cloud
        jira.answer(
            "GET",
            "/rest/api/3/search/jql",
            {"issues": [_issue("WP-1")], "isLast": True},
        )

        issues, following = connector.search_page("x")

        assert following is None
        assert issues[0].epic is None
        assert (
            "nextPageToken" not in jira.last("GET", "/rest/api/3/search/jql")["query"]
        )

    def test_a_story_parent_is_not_an_epic(self, cloud):
        jira, connector = cloud
        jira.answer(
            "GET",
            "/rest/api/3/issue/WP-3",
            _issue(
                "WP-3",
                parent={"key": "WP-2", "fields": {"issuetype": {"name": "Story"}}},
            ),
        )

        issue = connector.get_issue("WP-3")

        assert issue.parent and issue.parent["key"] == "WP-2"
        assert issue.epic is None

    def test_issues_by_key_and_the_missing_ones(self, cloud):
        jira, connector = cloud
        jira.answer("GET", "/rest/api/3/issue/WP-1", _issue("WP-1"))

        found, missing = connector.get_issues(["WP-1", "WP-9"])

        assert [i.key for i in found] == ["WP-1"]
        assert missing == ["WP-9"]

    def test_project_meta(self, cloud):
        jira, connector = cloud
        todo = {"id": "1", "name": "To Do", "statusCategory": {"key": "new"}}
        jira.answer(
            "GET",
            "/rest/api/3/project/WP/statuses",
            [
                {
                    "id": "10",
                    "name": "Story",
                    "statuses": [todo, {"name": "Done"}, "x"],
                },
                {"id": "11", "name": "Bug", "statuses": [todo]},
                {"id": "12"},
                "odd",
            ],
        )

        assert connector.project_meta("WP") == {
            "issueTypes": [{"id": "10", "name": "Story"}, {"id": "11", "name": "Bug"}],
            "statuses": [
                {"id": "1", "name": "To Do", "category": "new"},
                {"id": "Done", "name": "Done", "category": ""},
            ],
        }

    def test_project_meta_of_an_unexpected_answer(self, cloud):
        jira, connector = cloud
        jira.answer("GET", "/rest/api/3/project/WP/statuses", {"odd": True})

        assert connector.project_meta("WP") == {"issueTypes": [], "statuses": []}


class TestDataCenterSearch:
    def test_pages_by_offset_and_names_the_epics(self, datacenter):
        jira, connector = datacenter
        jira.answer(
            "GET",
            "/rest/api/2/search",
            {
                "issues": [
                    _issue("WP-5", customfield_10014="WP-1"),
                    _issue("WP-1", summary="Billing"),
                ],
                "total": 5,
            },
        )

        issues, following = connector.search_page("x", 2, "2")

        assert following == "4"
        assert issues[0].epic == {"key": "WP-1", "summary": "Billing"}
        names = jira.last("GET", "/rest/api/2/search")["query"]
        assert names["jql"] == 'key in ("WP-1")'
        assert names["validateQuery"] == "warn"

    def test_the_last_page_and_epic_names_that_fail(self, datacenter):
        jira, connector = datacenter
        jira.answer(
            "GET",
            "/rest/api/2/search",
            {"issues": [_issue("WP-5", customfield_10014="WP-1")], "total": 1},
        )

        issues, following = connector.search_page("x", 10, "nope")

        assert following is None
        assert issues[0].epic == {"key": "WP-1", "summary": ""}

    def test_epic_names_that_cannot_be_read(self, datacenter, monkeypatch):
        jira, connector = datacenter
        jira.answer(
            "GET", "/rest/api/2/issue/WP-5", _issue("WP-5", customfield_10014="WP-1")
        )
        real_get = connector._client.get

        def get(endpoint, params=None, timeout=30):
            if endpoint.endswith("/search"):
                raise RuntimeError("down")
            return real_get(endpoint, params=params, timeout=timeout)

        monkeypatch.setattr(connector._client, "get", get)

        found, missing = connector.get_issues(["WP-5"])

        assert found[0].epic == {"key": "WP-1", "summary": ""}
        assert missing == []

    def test_search_issues_names_epics_too(self, datacenter):
        jira, connector = datacenter
        jira.answer("GET", "/rest/api/2/search", {"issues": [], "total": 0})

        assert connector.search_issues("WP", max_results=5) == []


# ── runner ───────────────────────────────────────────────────────────


@pytest.fixture
def runner(fake_api, monkeypatch):
    fake_api.answer("GET", "/rest/api/3/myself", {"accountId": "me"})
    fake_api.answer("GET", "/rest/api/3/field", FIELDS)
    monkeypatch.setenv("JIRA_URL", fake_api.url)
    monkeypatch.setenv("JIRA_EMAIL", "ada@example.com")
    monkeypatch.setenv("JIRA_API_TOKEN", TOKEN)
    monkeypatch.setenv("JIRA_PROJECT_KEY", "WP")
    monkeypatch.setenv("JIRA_DEPLOYMENT", "cloud")
    return fake_api


class TestRunner:
    def test_search_issues(self, runner):
        runner.answer(
            "GET",
            "/rest/api/3/search/jql",
            {
                "issues": [
                    _issue(
                        "WP-2",
                        customfield_10026=3,
                        customfield_10020=[SPRINT_DICT],
                        timespent=5400,
                        parent={
                            "key": "WP-1",
                            "fields": {"summary": "E", "issuetype": {"name": "Epic"}},
                        },
                    )
                ],
                "nextPageToken": "n",
            },
        )

        page = call(
            "search_issues",
            {"text": "login", "mine": True, "types": ["Story"], "max_results": 500},
        )

        assert page["next"] == "n"
        item = page["items"][0]
        assert item["storyPoints"] == 3.0
        assert item["timeSpentSeconds"] == 5400
        assert item["sprints"][0]["state"] == "active"
        assert item["parent"] == {"key": "WP-1", "summary": "E", "type": "Epic"}
        assert item["epic"] == {"key": "WP-1", "summary": "E"}
        assert item["components"] == ["Billing", "API"]
        assert item["updatedDate"].startswith("2026-12-04")
        query = runner.last("GET", "/rest/api/3/search/jql")["query"]
        assert query["jql"] == (
            'project = "WP" AND text ~ "login" AND assignee = currentUser()'
            ' AND issuetype in ("Story") ORDER BY created DESC'
        )
        assert query["maxResults"] == "100"

    @pytest.mark.parametrize(
        ("params", "code"),
        [
            ({"mine": "yes"}, "JIRA_INVALID_QUERY"),
            ({"types": "Bug"}, "JIRA_INVALID_QUERY"),
            ({"types": [1]}, "JIRA_INVALID_QUERY"),
            ({"text": 3}, "JIRA_INVALID_QUERY"),
            ({"cursor": "a b"}, "JIRA_INVALID_QUERY"),
            ({"cursor": 3}, "JIRA_INVALID_QUERY"),
            ({"jql": "x" * 2001}, "JIRA_INVALID_QUERY"),
            ({"project_key": "1x"}, "JIRA_INVALID_PROJECT_KEY"),
        ],
    )
    def test_refused_searches_never_reach_jira(self, runner, params, code):
        with pytest.raises(CallError) as refused:
            call("search_issues", params)

        assert refused.value.code == code
        assert not any(r["path"].endswith("/search/jql") for r in runner.seen)

    def test_search_needs_a_project(self, runner, monkeypatch):
        monkeypatch.delenv("JIRA_PROJECT_KEY")

        with pytest.raises(CallError) as refused:
            call("search_issues", {})

        assert refused.value.code == "JIRA_PROJECT_KEY_REQUIRED"

    def test_get_issues(self, runner):
        runner.answer("GET", "/rest/api/3/issue/WP-1", _issue("WP-1"))

        answer = call("get_issues", {"issue_keys": ["wp-1", "WP-1", "WP-2"]})

        assert [i["id"] for i in answer["items"]] == ["WP-1"]
        assert answer["missing"] == ["WP-2"]

    @pytest.mark.parametrize("keys", [None, [], ["WP-1"] * 101, ["nope"], "WP-1"])
    def test_get_issues_checks_its_keys(self, runner, keys):
        with pytest.raises(CallError) as refused:
            call("get_issues", {"issue_keys": keys})

        assert refused.value.code == "JIRA_INVALID_ISSUE_KEY"

    def test_project_meta(self, runner):
        runner.answer("GET", "/rest/api/3/project/WP/statuses", [])

        assert call("project_meta", {}) == {"issueTypes": [], "statuses": []}


# ── time spent ───────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("logged", "seconds"),
    [
        (3600, 3600),
        (90.7, 90),
        (None, None),
        (0, None),
        (-60, None),
        (True, None),
        ("3600", None),
        (float("nan"), None),
        (float("inf"), None),
    ],
)
def test_the_time_logged_on_an_issue(logged, seconds):
    from src.connectors.jira.models import JiraIssue

    issue = JiraIssue.from_api_response(_issue("WP-9", timespent=logged))

    assert issue.time_spent_seconds == seconds
