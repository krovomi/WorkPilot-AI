"""The time ranges of a server project's cards, for the phone app.

The desktop app draws each card's « Règle des temps » itself, from the board
snapshot (``status_history.json`` and ``task_metadata.json`` are in it) and
``shared/utils/time-ranges.ts``. The phone runs no engine, so this route
computes the same figures with the Python twin
(``estimation_calibration/time_ranges.py``) from the same two files:

- what the engine learns from: the finished cards with points, their agents'
  working time (in progress and AI review, from the status history: machine
  time, never a person's), the time logged on their imported Jira issue and
  a time declared on them, when there is one (``metadata.declaredTime``,
  in brackets and without an author), read only while the organization's
  admin allows declaring (``usage_settings.declared_time``; stopping it
  erases them, ``server/services/declared_time.py``);
- for each card with points, its three ranges; for each finished card, the
  agents' real time, to place on the ruler.

Nothing is written; nothing names a person. Reading the board is enough to
read it (``task.read``): the figures come from files the snapshot already
serves to the same people. The project's own scale lives in the desktop
settings of each computer; the server uses the starting values.
See docs/architecture/task-time-ranges.md.
"""

from __future__ import annotations

import json
import math
from collections.abc import Mapping
from datetime import datetime
from pathlib import Path
from typing import Any

from estimation_calibration.time_ranges import (
    BRACKETS,
    bracket_minutes,
    estimate,
    resolve_settings,
)
from fastapi import APIRouter, Depends
from server.authz.scope import ProjectScope, resolve_project_scope
from server.db.engine import get_db
from server.services import usage_settings
from sqlalchemy.ext.asyncio import AsyncSession

router = APIRouter(prefix="/api/board/time-estimates", tags=["board"])

MAX_CARDS = 500
MAX_FILE = {"task_metadata.json": 200_000, "status_history.json": 100_000}
MAX_SMART_POINTS = 13
MAX_JIRA_POINTS = 100
WORKING = frozenset({"in_progress", "ai_review"})
FINISHED_REVIEW = frozenset({"completed", "qa_unverified"})


def _read(directory: Path, name: str) -> dict[str, Any]:
    path = directory / name
    try:
        if (
            path.is_symlink()
            or not path.is_file()
            or path.stat().st_size > MAX_FILE[name]
        ):
            return {}
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def _positive(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    number = float(value)
    return number if math.isfinite(number) and number > 0 else None


def task_points(metadata: Mapping[str, Any]) -> int:
    """A card's points, as ``taskPoints`` (shared/utils/sprints.ts) reads them."""
    smart = metadata.get("smartEstimate")
    if isinstance(smart, Mapping):
        score = _positive(smart.get("adjustedScore"))
        if score is None:
            score = _positive(smart.get("complexityScore"))
        if score is not None:
            return min(MAX_SMART_POINTS, round(score))
    jira = _positive(metadata.get("jiraStoryPoints"))
    return min(MAX_JIRA_POINTS, round(jira)) if jira is not None else 0


def _time(entry: Mapping[str, Any]) -> float | None:
    if not isinstance(entry.get("at"), str):
        return None
    try:
        return datetime.fromisoformat(entry["at"]).timestamp()
    except ValueError:
        return None


def _is_finish(entry: Mapping[str, Any]) -> bool:
    to = entry.get("to")
    if to in ("done", "pr_created"):
        return True
    return to == "human_review" and entry.get("reason") in FINISHED_REVIEW


def agent_minutes(entries: list[Mapping[str, Any]]) -> float | None:
    """The agents' working minutes of a finished card, as ``actualAgentMinutes``.

    Time in progress or in AI review, every run added up; a stretch still
    open is not counted. None while the card is not finished, or unknown.
    """
    if not entries or not _is_finish(entries[-1]):
        return None
    total = 0.0
    worked = False
    # The last entry is a finish, so every working stretch has a next one.
    for entry, after in zip(entries, entries[1:], strict=False):
        if entry.get("to") not in WORKING:
            continue
        start, end = _time(entry), _time(after)
        if start is None or end is None or end < start:
            continue
        total += end - start
        worked = True
    return total / 60 if worked and total > 0 else None


def _entries(history: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    raw = history.get("entries")
    if not isinstance(raw, list):
        return []
    return [e for e in raw if isinstance(e, Mapping)]


def _category(metadata: Mapping[str, Any]) -> str | None:
    value = metadata.get("category")
    return value if isinstance(value, str) and value else None


def card_times(
    cards: Mapping[str, tuple[Mapping[str, Any], Mapping[str, Any]]],
    raw_settings: object = None,
    *,
    declared: bool = True,
) -> dict[str, Any]:
    """The ranges of *cards* (``id -> (metadata, status history)``).

    *declared* false leaves out the times declared on the cards.
    """
    settings = resolve_settings(raw_settings)
    history: dict[str, list[dict[str, Any]]] = {"agents": [], "manual": [], "mix": []}
    facts: dict[str, tuple[int, str | None, float | None]] = {}
    for card_id, (metadata, status_history) in cards.items():
        points = task_points(metadata)
        category = _category(metadata)
        actual = agent_minutes(_entries(status_history))
        facts[card_id] = (points, category, actual)
        if points <= 0:
            continue
        if actual is not None:
            history["agents"].append(
                {"points": points, "category": category, "minutes": actual}
            )
        jira = _positive(metadata.get("jiraTimeSpentSeconds"))
        if jira is not None:
            history["manual"].append(
                {"points": points, "category": category, "minutes": jira / 60}
            )
        told = metadata.get("declaredTime") if declared else None
        if (
            isinstance(told, Mapping)
            and told.get("bracket") in BRACKETS
            and told.get("mode") in ("mix", "manual")
        ):
            minutes = bracket_minutes(told["bracket"], settings["hoursPerDay"])
            history[told["mode"]].append(
                {"points": points, "category": category, "minutes": minutes}
            )

    out: dict[str, Any] = {}
    for card_id, (points, category, actual) in facts.items():
        found = estimate(points, category, history, settings)
        if found is None and actual is None:
            continue
        out[card_id] = {"estimate": found, "actualMinutes": actual}
    return {
        "enabled": settings["enabled"],
        "hoursPerDay": settings["hoursPerDay"],
        "cards": out,
    }


def read_cards(root: Path) -> dict[str, tuple[dict[str, Any], dict[str, Any]]]:
    """Each card's metadata and status history, from the project's clone."""
    from board_mcp.server import CARD_ID, SPECS

    base = root.resolve()
    specs = root / SPECS
    cards: dict[str, tuple[dict[str, Any], dict[str, Any]]] = {}
    if not specs.is_dir():
        return cards
    for entry in sorted(specs.iterdir(), reverse=True):
        if len(cards) >= MAX_CARDS:
            break
        if (
            CARD_ID.match(entry.name)
            and not entry.is_symlink()
            and entry.is_dir()
            and entry.resolve().is_relative_to(base)
        ):
            cards[entry.name] = (
                _read(entry, "task_metadata.json"),
                _read(entry, "status_history.json"),
            )
    return cards


@router.get("")
async def time_estimates(
    scope: ProjectScope = Depends(resolve_project_scope),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Each card's three time ranges (minutes) and, once finished, its agents' real time."""
    import asyncio

    allowed = (await usage_settings.of_org(db, scope.org_id)).declared_time
    cards = await asyncio.to_thread(read_cards, scope.path)
    return card_times(cards, declared=allowed)
