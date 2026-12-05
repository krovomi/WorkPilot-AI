"""The server's copy of the desktop's tracker-link model
(``apps/frontend/src/shared/tracker-links.ts``): the same keys read, the same
fields written, the same comment in each language."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from shared_features.tracker_link_model import (
    COMMENT_BODY,
    Ticket,
    applied,
    card_links,
    comment_text,
    key_of,
    link_patch,
    normalize_key,
    unlink_patch,
)

_LOCALES = (
    Path(__file__).resolve().parents[2]
    / "apps"
    / "frontend"
    / "src"
    / "shared"
    / "i18n"
    / "locales"
)


@pytest.mark.parametrize(
    ("tracker", "raw", "key"),
    [
        ("jira", "wp-12", "WP-12"),
        ("jira", "https://acme.atlassian.net/browse/WP-12?focus=1", "WP-12"),
        ("jira", "WP 12", None),
        ("jira", 12, None),
        ("jira", "  ", None),
        ("jira", "W" * 3000, None),
        ("github", "#42", "42"),
        ("github", "https://github.com/a/b/issues/42#c", "42"),
        ("azure-devops", "ADO-7", "7"),
        ("azure-devops", "https://dev.azure.com/o/p/_workitems/edit/7", "7"),
        ("gitlab", "0", None),
        ("gitlab", "https://gitlab.com/a/b/-/merge_requests/3", None),
        ("bitbucket", "9" * 12, "9" * 12),
    ],
)
def test_a_key_is_read_as_the_desktop_reads_it(tracker, raw, key):
    assert normalize_key(tracker, raw) == key


def test_the_import_fields_name_the_ticket():
    metadata = {
        "jiraIdentifier": "wp-1",
        "azureDevOpsIdentifier": "ADO-5",
        "githubIssueNumber": 42,
        "gitlabIssueIid": True,
        "bitbucketIssueId": "x",
    }
    assert key_of(metadata, "jira") == "WP-1"
    assert key_of(metadata, "azure-devops") == "5"
    assert key_of(metadata, "github") == "42"
    assert key_of(metadata, "gitlab") is None
    assert key_of(metadata, "bitbucket") is None
    assert [link["label"] for link in card_links(metadata)] == ["WP-1", "#5", "#42"]
    assert card_links({"trackerLinks": "broken", "githubIssueNumber": 0}) == []


def test_each_tracker_keeps_its_ticket_in_its_import_fields():
    ado = Ticket("azure-devops", "7", "https://dev.azure.com/x/7", "T", "New", "Bug")
    patch = link_patch({}, ado, {"title": "T"})
    assert patch["azureDevOpsIdentifier"] == "ADO-7"
    assert (patch["azureDevOpsState"], patch["azureDevOpsType"]) == ("New", "Bug")
    issue = Ticket("github", "42", "https://github.com/a/b/issues/42", "Fix")
    metadata = applied({"githubIssueNumbers": [41]}, link_patch({}, issue, {}))
    assert metadata["githubIssueNumber"] == 42
    assert metadata["trackerLinks"] == {"github": {"title": "Fix"}}
    assert "githubIssueNumbers" not in applied(
        metadata, unlink_patch(metadata, "github")
    )


def test_a_long_title_is_cut():
    ticket = Ticket("jira", "WP-1", "https://x.test", "t" * 400)
    patch = link_patch({}, ticket, {})
    assert len(patch["trackerLinks"]["jira"]["title"]) == 300


@pytest.mark.parametrize("language", ["en", "fr"])
def test_the_comment_is_the_desktops(language):
    body = json.loads(
        (_LOCALES / language / "trackerLinks.json").read_text(encoding="utf-8")
    )["comment"]["body"]
    assert COMMENT_BODY[language] == body.replace("{{", "{").replace("}}", "}")


def test_an_unknown_language_reads_english():
    text = comment_text("de", title="A\nB", task_id="001-a", project="P", key="WP-1")
    assert text.startswith("This ticket is linked to the WorkPilot task “A B” (001-a)")
