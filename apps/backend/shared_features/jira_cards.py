"""What a Jira issue becomes on a server project's board.

The same card the desktop's import writes (``renderer/lib/jira-import.ts``,
``jiraImportMetadata``, and ``KanbanBoard`` ``handleImportConfirm``): the
issue's key, link, status and type, its acceptance criteria one per line, a
priority and a category read in English and in French (Jira answers both in
the account's language: « Bogue », « Récit », « Haute »). An unknown type
leaves the category to the backend's classifier.

Nothing else of the issue is kept: no comment, no reporter, no history.
"""

from __future__ import annotations

import html
import json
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


def card_metadata(item: dict[str, Any]) -> dict[str, Any]:
    """The Jira fields of the card an issue becomes (``jiraImportMetadata``)."""
    metadata: dict[str, Any] = {
        "jiraIdentifier": item.get("id"),
        "jiraUrl": item.get("url"),
        "jiraState": item.get("state"),
        "jiraType": item.get("workItemType"),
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
