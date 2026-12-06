"""What a Jira issue becomes on a server project's board.

The same card the desktop's import writes (``renderer/lib/jira-import.ts``,
``jiraImportMetadata``, and ``KanbanBoard`` ``handleImportConfirm``): the
issue's key, link, status and type, its acceptance criteria one per line, a
priority and a category read in English and in French (Jira answers both in
the account's language: « Bogue », « Récit », « Haute »). An unknown type
leaves the category to the backend's classifier. Its place in the work
too (``jiraTrackedMetadata``): status category, story points, sprint, parent,
epic, components; and the board's labels and sub-project
(``jiraBoardMetadata``).

Nothing else of the issue is kept: no comment, no reporter, no assignee, no
history.
"""

from __future__ import annotations

import html
import json
import math
import re
import unicodedata
from pathlib import Path
from typing import Any

#: Card priorities and the Jira priority names that read as each.
_PRIORITIES: tuple[tuple[str, frozenset[str]], ...] = (
    (
        "urgent",
        frozenset(
            {
                "highest",
                "critical",
                "blocker",
                "urgent",
                "la plus haute",
                "tres haute",
                "critique",
                "bloquant",
                "bloquante",
                "urgente",
            }
        ),
    ),
    ("high", frozenset({"high", "major", "haute", "elevee", "majeure", "majeur"})),
    ("medium", frozenset({"medium", "normal", "moyenne", "normale"})),
    (
        "low",
        frozenset(
            {
                "low",
                "lowest",
                "minor",
                "trivial",
                "basse",
                "la plus basse",
                "mineure",
                "mineur",
                "triviale",
            }
        ),
    ),
)

#: Card categories and the Jira issue types that read as each.
_CATEGORIES: tuple[tuple[str, frozenset[str]], ...] = (
    (
        "bug_fix",
        frozenset(
            {
                "bug",
                "defect",
                "incident",
                "problem",
                "bogue",
                "defaut",
                "anomalie",
                "probleme",
            }
        ),
    ),
    (
        "feature",
        frozenset(
            {
                "story",
                "user story",
                "feature",
                "new feature",
                "epic",
                "task",
                "sub-task",
                "subtask",
                "improvement",
                "enhancement",
                "recit",
                "histoire",
                "histoire utilisateur",
                "fonctionnalite",
                "nouvelle fonctionnalite",
                "epopee",
                "tache",
                "sous-tache",
                "amelioration",
            }
        ),
    ),
    ("documentation", frozenset({"documentation", "doc"})),
    ("security", frozenset({"security", "vulnerability", "securite", "vulnerabilite"})),
    ("testing", frozenset({"test", "test case", "cas de test"})),
)

_BREAK = re.compile(r"<\s*br\s*/?>|</(?:li|p|div|h[1-6]|tr)>", re.IGNORECASE)
_TAG = re.compile(r"<[^>]+>")
_BULLET = re.compile(r"^\s*[-*•\d.)\]]+\s*")
#: An issue key, as the runner checks it.
ISSUE_KEY = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,254}-\d{1,18}$")


def _normalise(value: Any) -> str:
    text = unicodedata.normalize("NFD", str(value or ""))
    return "".join(c for c in text if not unicodedata.combining(c)).lower().strip()


def priority(name: Any) -> str:
    """Jira's priority as a card priority; an unknown one reads medium."""
    wanted = _normalise(name)
    return next((p for p, names in _PRIORITIES if wanted in names), "medium")


def category(issue_type: Any) -> str | None:
    """The card category of an issue type; None when the type says nothing known."""
    wanted = _normalise(issue_type)
    return next((c for c, names in _CATEGORIES if wanted in names), None)


def acceptance_criteria(raw: Any) -> list[str]:
    """One criterion per non-empty line, tags and bullets removed."""
    if not isinstance(raw, str) or not raw:
        return []
    text = _BREAK.sub("\n", raw)
    previous = None
    while previous != text:
        previous, text = text, _TAG.sub("", text)
    text = html.unescape(text)
    lines = (_BULLET.sub("", line).strip() for line in text.splitlines())
    return [line for line in lines if line]


#: Kept as the board keeps them (``task-labels.ts``, ``kanban-lanes.ts``).
MAX_LABELS = 10
MAX_LABEL_LENGTH = 30
MAX_AREA_LENGTH = 80
_STATE_CATEGORIES = frozenset({"new", "indeterminate", "done"})


def _plain(value: Any, longest: int, *, squeeze: bool = True) -> str | None:
    if not isinstance(value, str) or any(ord(c) < 32 or ord(c) == 127 for c in value):
        return None
    text = value.strip()
    if squeeze:
        text = re.sub(" +", " ", text)
    return text if 0 < len(text) <= longest else None


def labels(raw: Any) -> list[str]:
    """Jira's labels as card labels (``cleanLabels``): at most ten, no twice."""
    found: list[str] = []
    seen: set[str] = set()
    for item in raw if isinstance(raw, list) else []:
        label = _plain(item, MAX_LABEL_LENGTH)
        if label is None or label.lower() in seen:
            continue
        seen.add(label.lower())
        found.append(label)
        if len(found) == MAX_LABELS:
            break
    return found


def _sprint(item: dict[str, Any]) -> dict[str, Any] | None:
    """The sprint the card shows: the open one, else the next, else the last."""
    sprints = [s for s in item.get("sprints") or [] if isinstance(s, dict)]
    for state in ("active", "future"):
        for sprint in sprints:
            if sprint.get("state") == state:
                return sprint
    return sprints[-1] if sprints else None


def _ref(value: Any, keys: tuple[str, ...]) -> dict[str, Any] | None:
    if not isinstance(value, dict) or not value.get("key"):
        return None
    return {k: value.get(k) for k in keys}


def tracked_metadata(item: dict[str, Any]) -> dict[str, Any]:
    """What Jira says of the issue's place in the work (``jiraTrackedMetadata``):
    status, story points, sprint, parent, epic, components and the time logged
    on the issue (seconds, the time ranges' « sans IA » source)."""
    points = item.get("storyPoints")
    spent = item.get("timeSpentSeconds")
    sprint = _sprint(item)
    components = [c for c in item.get("components") or [] if isinstance(c, str)]
    state_category = item.get("stateCategory")
    tracked = {
        "jiraState": item.get("state"),
        "jiraType": item.get("workItemType"),
        "jiraStateCategory": state_category
        if state_category in _STATE_CATEGORIES
        else None,
        "jiraStoryPoints": points
        if isinstance(points, int | float)
        and not isinstance(points, bool)
        and math.isfinite(points)
        and points >= 0
        else None,
        "jiraSprint": {k: sprint.get(k) for k in ("id", "name", "state")}
        if sprint
        else None,
        "jiraParent": _ref(item.get("parent"), ("key", "summary", "type")),
        "jiraEpic": _ref(item.get("epic"), ("key", "summary")),
        "jiraComponents": components or None,
        "jiraTimeSpentSeconds": round(spent)
        if isinstance(spent, int | float)
        and not isinstance(spent, bool)
        and math.isfinite(spent)
        and spent > 0
        else None,
    }
    return {k: v for k, v in tracked.items() if v is not None}


def board_metadata(item: dict[str, Any]) -> dict[str, Any]:
    """The board's own fields an issue fills (``jiraBoardMetadata``): its
    labels and its sub-project (the first usable component)."""
    found: dict[str, Any] = {}
    tags = labels(item.get("tags"))
    if tags:
        found["labels"] = tags
    for component in item.get("components") or []:
        area = _plain(component, MAX_AREA_LENGTH, squeeze=False)
        if area:
            found["area"] = area
            break
    return found


def card_metadata(item: dict[str, Any]) -> dict[str, Any]:
    """The Jira fields of the card an issue becomes (``jiraImportMetadata``)."""
    metadata: dict[str, Any] = {
        "jiraIdentifier": item.get("id"),
        "jiraUrl": item.get("url"),
        **tracked_metadata(item),
        **board_metadata(item),
        "importSource": "jira",
        "sourceType": "imported",
        "priority": priority(item.get("priority")),
    }
    kind = category(item.get("workItemType"))
    if kind:
        metadata["category"] = kind
    criteria = acceptance_criteria(item.get("acceptanceCriteria"))
    if criteria:
        metadata["acceptanceCriteria"] = criteria
    return metadata


def imported_issues(root: Path) -> dict[str, str]:
    """The Jira issues the board has a card for: key (upper case) → card id."""
    from board_mcp.server import CARD_ID, SPECS

    found: dict[str, str] = {}
    specs = root / SPECS
    if not specs.is_dir():
        return found
    for entry in sorted(specs.iterdir()):
        if not CARD_ID.match(entry.name) or not entry.is_dir() or entry.is_symlink():
            continue
        try:
            metadata = json.loads(
                (entry / "task_metadata.json").read_text(encoding="utf-8")
            )
        except (OSError, ValueError):
            continue
        key = metadata.get("jiraIdentifier") if isinstance(metadata, dict) else None
        if isinstance(key, str) and ISSUE_KEY.match(key):
            found.setdefault(key.upper(), entry.name)
    return found
