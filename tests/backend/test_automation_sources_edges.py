"""Server automations: what each source makes of a forge that answers oddly.

`test_server_automations.py` drives the sources through the routes; here
each source meets the answers a forge may give besides the expected one: a
dict instead of a list, rows that are not objects, numbers missing, dates
that do not parse, GitLab's own field names, runs that are neither green nor
red, more failed jobs than a card lists, and a Sentry feed that fails.
"""

from __future__ import annotations

import asyncio
from typing import Any

import pytest
from shared_features.automations import sources
from shared_features.automations.sources import (
    SourceError,
    ci_failed_events,
    issue_labeled_events,
    pr_opened_events,
    prod_incident_events,
)

RULE = {"createdAt": "2026-11-01T00:00:00Z", "trigger": {"label": "bug"}}


class Forge:
    """A forge whose answers are given per path; every request is recorded."""

    def __init__(self, forge: str, answers: dict[str, Any], login: str = "me") -> None:
        self.forge = forge
        self.slug = "acme/shop"
        self.answers = answers
        self.login = login
        self.asked: list[tuple[str, dict[str, str] | None]] = []

    async def get(self, path: str, params: dict[str, str] | None = None) -> Any:
        self.asked.append((path, params))
        answer = self.answers[path]
        return answer(params) if callable(answer) else answer

    async def me(self) -> str:
        return self.login


def _run(coro):
    return asyncio.run(coro)


def test_text_and_dates_that_say_nothing() -> None:
    assert sources.untrusted_body("  ", "src") == "No description provided."
    assert sources._when(None) is None
    assert sources._when("yesterday") is None


# --- issues ---------------------------------------------------------------------------


def test_an_issue_list_that_is_not_a_list_fails_the_source() -> None:
    forge = Forge("github", {"/issues": {"message": "Bad credentials"}})
    with pytest.raises(SourceError) as error:
        _run(issue_labeled_events(RULE, forge, lambda key: False))
    assert error.value.reason == "source_failed"


def test_issues_without_a_number_or_a_readable_history_are_not_cards() -> None:
    labeled = {"event": "labeled", "label": {"name": "BUG"}}
    forge = Forge(
        "github",
        {
            "/issues": [{"title": "no number"}, {"number": 7}, {"number": 8}],
            # #7: the events answer is not a list.
            "/issues/7/events": {"message": "Not Found"},
            # #8: full pages of other events, then the label put before the rule.
            "/issues/8/events": lambda params: (
                ["noise", *[{"event": "commented"}] * 99]
                if params["page"] != str(sources.EVENT_PAGES)
                else [*[{"event": "commented"}] * 99, labeled]
            ),
        },
    )
    result = _run(issue_labeled_events(RULE, forge, lambda key: False))
    assert result.events == []
    assert [reason for _, _, reason in result.ignored] == [
        "label_predates_rule",
        "label_predates_rule",
    ]
    pages = [p["page"] for path, p in forge.asked if path == "/issues/8/events"]
    assert pages == [str(n) for n in range(1, sources.EVENT_PAGES + 1)]


# --- pull and merge requests ------------------------------------------------------------


def test_github_pulls_are_asked_on_the_rules_base_branch() -> None:
    forge = Forge("github", {"/pulls": []})
    rule = {**RULE, "trigger": {"base": "develop"}}
    assert _run(pr_opened_events(rule, forge, lambda key: False)).events == []
    assert forge.asked[0][1]["base"] == "develop"


def test_gitlab_merge_requests_by_people_and_bots() -> None:
    def mr(iid: int, username: str, **extra) -> dict:
        return {
            "iid": iid,
            "created_at": "2026-11-02T10:00:00Z",
            "author": {"username": username, **extra},
            "web_url": f"https://gitlab.test/acme/shop/-/merge_requests/{iid}",
        }

    forge = Forge(
        "gitlab",
        {
            "/merge_requests": [
                "noise",
                mr(1, "project_42_bot_ab12"),
                mr(2, "renovate", bot=True),
                mr(3, "alice"),
                mr(4, "ME"),
            ]
        },
        login="me",
    )
    rule = {**RULE, "trigger": {"base": "main"}}
    result = _run(pr_opened_events(rule, forge, lambda key: False))
    assert forge.asked[0][1]["target_branch"] == "main"
    assert [e.subject for e in result.events] == ["MR #3"]
    assert result.events[0].key == "gitlab-mr:acme/shop#3"
    assert sorted((s, r) for _, s, r in result.ignored) == [
        ("MR #1", "bot_author"),
        ("MR #2", "bot_author"),
        ("MR #4", "own_pr"),
    ]


def test_a_request_list_that_is_not_a_list_fails_the_source() -> None:
    forge = Forge("gitlab", {"/merge_requests": {"message": "403 Forbidden"}})
    with pytest.raises(SourceError, match="request list"):
        _run(pr_opened_events(RULE, forge, lambda key: False))


# --- CI runs ------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "answer",
    [{"workflow_runs": []}, {"workflow_runs": ["noise"]}, {"workflow_runs": [{}]}],
)
def test_no_github_run_is_no_event(answer) -> None:
    forge = Forge("github", {"/actions/runs": answer})
    result = _run(ci_failed_events(RULE, forge, "main"))
    assert (result.events, result.green) == ([], False)


def test_a_github_run_that_is_neither_green_nor_red_is_no_event() -> None:
    run = {"id": 5, "status": "completed", "conclusion": "cancelled"}
    forge = Forge("github", {"/actions/runs": {"workflow_runs": [run]}})
    result = _run(ci_failed_events(RULE, forge, "main"))
    assert (result.events, result.green) == ([], False)


def test_a_github_run_list_that_is_not_one_fails_the_source() -> None:
    forge = Forge("github", {"/actions/runs": {"message": "Not Found"}})
    with pytest.raises(SourceError, match="run list"):
        _run(ci_failed_events(RULE, forge, "main"))


def test_a_red_github_run_lists_only_the_failed_jobs_up_to_the_limit(
    monkeypatch,
) -> None:
    monkeypatch.setattr(sources, "MAX_FAILED_STEPS", 2)
    run = {
        "id": 9,
        "run_number": 41,
        "name": "CI",
        "status": "completed",
        "conclusion": "failure",
        "html_url": "https://github.com/acme/shop/actions/runs/9",
    }
    jobs = [
        "noise",
        {"name": "lint", "conclusion": "success"},
        {
            "name": "test",
            "conclusion": "failure",
            "steps": [{"name": "pytest", "conclusion": "failure"}],
        },
        {"name": "build", "conclusion": "failure"},
        {"name": "e2e", "conclusion": "failure"},
    ]
    forge = Forge(
        "github",
        {
            "/actions/runs": {"workflow_runs": [run]},
            "/actions/runs/9/jobs": {"jobs": jobs},
        },
    )
    (event,) = _run(ci_failed_events(RULE, forge, "main")).events
    assert "- test (pytest)\n- build\n" in event.description
    assert "e2e" not in event.description and "lint" not in event.description


@pytest.mark.parametrize(
    ("status", "green", "events"),
    [("success", True, 0), ("running", False, 0), ("canceled", False, 0)],
)
def test_gitlab_pipelines_by_status(status: str, green: bool, events: int) -> None:
    forge = Forge("gitlab", {"/pipelines": [{"id": 3, "iid": 2, "status": status}]})
    result = _run(ci_failed_events(RULE, forge, "main"))
    assert (result.green, len(result.events)) == (green, events)


def test_a_failed_gitlab_pipeline_names_its_stage_and_job() -> None:
    forge = Forge(
        "gitlab",
        {
            "/pipelines": [
                {
                    "id": 3,
                    "iid": 2,
                    "status": "failed",
                    "web_url": "https://gitlab.test/acme/shop/-/pipelines/3",
                    "updated_at": "2026-11-03T09:00:00Z",
                }
            ],
            "/pipelines/3/jobs": [{"name": "unit", "stage": "test"}],
        },
    )
    (event,) = _run(ci_failed_events(RULE, forge, "main")).events
    assert event.key == "ci:gitlab-ci:main:3"
    assert event.subject == "GitLab CI #2 on main"
    assert "- test: unit" in event.description
    assert forge.asked[1] == (
        "/pipelines/3/jobs",
        {"scope[]": "failed", "per_page": "50"},
    )


@pytest.mark.parametrize("answer", [[], ["noise"]])
def test_no_gitlab_pipeline_is_no_event(answer) -> None:
    forge = Forge("gitlab", {"/pipelines": answer})
    assert _run(ci_failed_events(RULE, forge, "main")).events == []


def test_a_gitlab_pipeline_list_that_is_not_one_fails_the_source() -> None:
    forge = Forge("gitlab", {"/pipelines": {"message": "404"}})
    with pytest.raises(SourceError, match="pipeline list"):
        _run(ci_failed_events(RULE, forge, "main"))


# --- production incidents -----------------------------------------------------------


def test_a_sentry_feed_that_fails_is_the_sources_failure(tmp_path) -> None:
    from regression_guardian.feed import FeedError

    async def sentry_get(url: str, params: dict | None):
        raise FeedError("source_failed", "Sentry answered 500")

    rule = {
        "createdAt": "2026-11-01T00:00:00Z",
        "trigger": {"type": "prod_incident", "org": "acme", "project": "shop-api"},
    }
    with pytest.raises(SourceError) as error:
        _run(prod_incident_events(rule, tmp_path, lambda key: False, sentry_get))
    assert (error.value.reason, str(error.value)) == (
        "source_failed",
        "Sentry answered 500",
    )
