"""A card linked to a ticket, in the desktop's own model
(``apps/frontend/src/shared/tracker-links.ts``,
``docs/architecture/tracker-links.md``).

The ticket's identity stays in the fields each import writes
(``jiraIdentifier``, ``azureDevOpsIdentifier``, ``githubIssueNumber``,
``gitlabIssueIid``, ``bitbucketIssueId``, each with its address), so what
reads them on the server (the Jira write-back of a run, the import that skips
an issue the board has) works for a linked card as for an imported one. What
a link adds lives in ``trackerLinks[tracker]``: the ticket's title, when it
was linked, and the id of the comment written on the ticket.

A card has at most one ticket per tracker. Linking another ticket of the same
tracker, or unlinking, forgets what the write-back and the refresh wrote for
the old one. The functions here are pure: they answer the change to merge
into the card's metadata, ``None`` removing a key.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

TRACKER_KINDS: tuple[str, ...] = (
    "jira",
    "azure-devops",
    "github",
    "gitlab",
    "bitbucket",
)

#: Longest title a card keeps of its ticket, and longest key typed.
MAX_TICKET_TITLE = 300
MAX_KEY_INPUT = 2048

_JIRA_KEY = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,254}-\d{1,18}$")
_NUMBER = re.compile(r"^\d{1,12}$")
_NUMBER_IN_ADDRESS = re.compile(
    r"/(?:issues|_workitems/edit|workitems|edit)/(\d{1,12})(?:[/?#].*)?$", re.IGNORECASE
)
_JIRA_KEY_IN_ADDRESS = re.compile(
    r"/browse/([A-Za-z][A-Za-z0-9_]{0,254}-\d{1,18})(?:[/?#].*)?$"
)
_MAX_SAFE_INTEGER = 2**53 - 1


@dataclass(frozen=True)
class Fields:
    """The metadata keys a tracker's ticket is stored in."""

    id: str
    url: str
    state: str | None = None
    type: str | None = None


FIELDS: Mapping[str, Fields] = {
    "jira": Fields("jiraIdentifier", "jiraUrl", "jiraState", "jiraType"),
    "azure-devops": Fields(
        "azureDevOpsIdentifier", "azureDevOpsUrl", "azureDevOpsState", "azureDevOpsType"
    ),
    "github": Fields("githubIssueNumber", "githubUrl"),
    "gitlab": Fields("gitlabIssueIid", "gitlabUrl"),
    "bitbucket": Fields("bitbucketIssueId", "bitbucketUrl"),
}

#: What else a card knows of its ticket and forgets with it.
DERIVED: Mapping[str, tuple[str, ...]] = {
    "jira": (
        "jiraPrLinked",
        "jiraMovedOnPr",
        "jiraMovedOnMerge",
        "jiraStateCategory",
        "jiraStoryPoints",
        "jiraSprint",
        "jiraParent",
        "jiraEpic",
        "jiraComponents",
        "jiraTimeSpentSeconds",
        "jiraRefreshedAt",
    ),
}


@dataclass(frozen=True)
class Ticket:
    """A ticket as its tracker answers it."""

    tracker: str
    key: str
    url: str
    title: str
    state: str | None = None
    type: str | None = None

    def as_dict(self) -> dict[str, Any]:
        return {
            "tracker": self.tracker,
            "key": self.key,
            "label": key_label(self.tracker, self.key),
            "url": self.url,
            "title": self.title,
            "state": self.state,
            "type": self.type,
        }


def normalize_key(tracker: str, raw: Any) -> str | None:
    """The key a person typed or pasted, as the tracker names the ticket.

    Jira: ``WP-12``, ``wp-12`` or an ``/browse/WP-12`` address. The others:
    ``42``, ``#42``, ``ADO-42`` or the ticket's address.
    """
    if not isinstance(raw, str):
        return None
    text = raw.strip()
    if not text or len(text) > MAX_KEY_INPUT:
        return None
    if tracker == "jira":
        found = _JIRA_KEY_IN_ADDRESS.search(text)
        key = found.group(1) if found else text
        return key.upper() if _JIRA_KEY.match(key) else None
    bare = re.sub(r"^ADO-", "", text.removeprefix("#"), flags=re.IGNORECASE)
    if _NUMBER.match(bare):
        number = bare
    else:
        found = _NUMBER_IN_ADDRESS.search(text)
        if not found:
            return None
        number = found.group(1)
    value = int(number)
    return str(value) if 0 < value <= _MAX_SAFE_INTEGER else None


def key_label(tracker: str, key: str) -> str:
    """The key as people read it: ``WP-12``, ``#42``."""
    return key if tracker == "jira" else f"#{key}"


def _positive(value: Any) -> str | None:
    if isinstance(value, str):
        value = re.sub(r"^ADO-", "", value, flags=re.IGNORECASE)
        value = int(value) if _NUMBER.match(value) else None
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return str(value) if 0 < value <= _MAX_SAFE_INTEGER else None


def _text(value: Any) -> str | None:
    return value if isinstance(value, str) and value.strip() else None


def key_of(metadata: Mapping[str, Any], tracker: str) -> str | None:
    """The ticket of this tracker a card names, if any."""
    raw = metadata.get(FIELDS[tracker].id)
    if tracker == "jira":
        return raw.upper() if isinstance(raw, str) and _JIRA_KEY.match(raw) else None
    return _positive(raw)


def _records(metadata: Mapping[str, Any]) -> dict[str, Any]:
    value = metadata.get("trackerLinks")
    return dict(value) if isinstance(value, dict) else {}


def record_of(metadata: Mapping[str, Any], tracker: str) -> dict[str, Any] | None:
    """What the card keeps of a link made by hand (absent on an imported one)."""
    value = _records(metadata).get(tracker)
    return value if isinstance(value, dict) else None


def card_links(metadata: Mapping[str, Any]) -> list[dict[str, Any]]:
    """Every ticket a card is linked to, by import or by hand, in the
    trackers' order; only what the screens show of each."""
    links: list[dict[str, Any]] = []
    for tracker in TRACKER_KINDS:
        key = key_of(metadata, tracker)
        if key is None:
            continue
        fields = FIELDS[tracker]
        record = record_of(metadata, tracker)
        url = _text(metadata.get(fields.url))
        links.append(
            {
                "tracker": tracker,
                "key": key,
                "label": key_label(tracker, key),
                "url": url if url and re.match(r"^https?://\S+$", url, re.I) else None,
                "title": _text((record or {}).get("title")),
                "state": _text(metadata.get(fields.state)) if fields.state else None,
                "linkedByHand": record is not None,
                "linkedAt": _text((record or {}).get("linkedAt")),
                "commented": bool(_text((record or {}).get("comment"))),
            }
        )
    return links


def unlink_patch(metadata: Mapping[str, Any], tracker: str) -> dict[str, Any]:
    """The change that removes a tracker's ticket from a card."""
    fields = FIELDS[tracker]
    patch: dict[str, Any] = {fields.id: None, fields.url: None}
    if fields.state:
        patch[fields.state] = None
    if fields.type:
        patch[fields.type] = None
    for key in DERIVED.get(tracker, ()):
        patch[key] = None
    if tracker == "github":
        patch["githubIssueNumbers"] = None
    rest = _records(metadata)
    rest.pop(tracker, None)
    patch["trackerLinks"] = rest or None
    return patch


def link_patch(
    metadata: Mapping[str, Any], ticket: Ticket, record: Mapping[str, Any]
) -> dict[str, Any]:
    """The change that links a card to ``ticket``. The ticket it already has
    keeps what was written back (markers, comment); another starts clean."""
    tracker = ticket.tracker
    same = key_of(metadata, tracker) == ticket.key
    patch = {} if same else unlink_patch(metadata, tracker)
    fields = FIELDS[tracker]
    if tracker == "jira":
        patch[fields.id] = ticket.key
    elif tracker == "azure-devops":
        patch[fields.id] = f"ADO-{ticket.key}"
    else:
        patch[fields.id] = int(ticket.key)
    patch[fields.url] = ticket.url
    if fields.state:
        patch[fields.state] = ticket.state
    if fields.type:
        patch[fields.type] = ticket.type
    previous = (record_of(metadata, tracker) or {}) if same else {}
    others = _records(metadata)
    others.pop(tracker, None)
    title = record.get("title") or previous.get("title") or ticket.title
    others[tracker] = {
        **previous,
        **record,
        "title": str(title)[:MAX_TICKET_TITLE],
    }
    patch["trackerLinks"] = others
    return patch


def applied(metadata: Mapping[str, Any], patch: Mapping[str, Any]) -> dict[str, Any]:
    """The metadata once the change is merged."""
    result = dict(metadata)
    for key, value in patch.items():
        if value is None:
            result.pop(key, None)
        else:
            result[key] = value
    return result


#: The comment that names the card on its ticket, in the caller's language.
#: Kept equal to the desktop's (``locales/<lang>/trackerLinks.json``,
#: ``comment.body``) by a test.
COMMENT_BODY: Mapping[str, str] = {
    "en": (
        "This ticket is linked to the WorkPilot task “{title}” ({taskId}) in "
        "project {project}. To find it, search for {key} on the WorkPilot board."
    ),
    "fr": (
        "Ce ticket est lié à la tâche WorkPilot « {title} » ({taskId}) du projet "
        "{project}. Pour la retrouver, cherchez {key} sur le tableau de WorkPilot."
    ),
}


def comment_text(
    language: str, *, title: str, task_id: str, project: str, key: str
) -> str:
    """The comment's text: each value on one line, cut to its length."""

    def one_line(value: str, longest: int) -> str:
        return " ".join(value.split())[:longest]

    template = COMMENT_BODY.get(language, COMMENT_BODY["en"])
    return template.format(
        title=one_line(title, 300),
        taskId=one_line(task_id, 200),
        project=one_line(project, 200),
        key=key,
    )
