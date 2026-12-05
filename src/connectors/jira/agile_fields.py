"""The Jira Software fields of an issue: story points, sprint, epic.

Jira keeps them in custom fields whose ids differ from one site to the next
(``customfield_10016`` here, ``customfield_10106`` there). They are found
once per connection in the site's field list (``/rest/api/{2,3}/field``),
by the field's type first (``schema.custom``, the same on Cloud and Data
Center, whatever the field is called), then by its name for a site whose
admin made a plain number field called « Story Points ».

The values are read here too: a sprint is an object on Cloud and recent
Data Center versions, and a ``com.atlassian.greenhopper…Sprint@…[id=1,…]``
string on older Data Center ones.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

#: ``schema.custom`` of the Jira Software fields.
SPRINT_TYPE = "com.pyxis.greenhopper.jira:gh-sprint"
EPIC_LINK_TYPE = "com.pyxis.greenhopper.jira:gh-epic-link"
#: Team-managed projects' « Story point estimate ».
STORY_POINTS_TYPE = "com.pyxis.greenhopper.jira:jsw-story-points"

#: Names a story points number field goes by (lower case), English and French.
STORY_POINTS_NAMES = frozenset(
    {
        "story points",
        "story point",
        "story point estimate",
        "points d'histoire",
        "points de story",
        "estimation des points d'histoire",
        "estimation en points",
    }
)
SPRINT_NAMES = frozenset({"sprint"})
EPIC_LINK_NAMES = frozenset({"epic link", "lien d'epic", "lien vers l'epic"})
ACCEPTANCE_CRITERIA_NAMES = frozenset(
    {
        "acceptance criteria",
        "critères d'acceptation",
        "criteres d'acceptation",
        "critères d'acceptance",
    }
)

#: Sprint states, lower case, as Jira names them.
SPRINT_STATES = frozenset({"active", "future", "closed"})
#: More sprints than an issue's list keeps (an issue carried over many times).
MAX_SPRINTS = 20
#: Characters of a sprint name or goal kept.
MAX_SPRINT_TEXT = 500
#: Points above this are not points (a field holding a duration in seconds).
MAX_POINTS = 1000


@dataclass
class AgileFieldIds:
    """The custom field ids of one site, or empty when it has none."""

    story_points: list[str] = field(default_factory=list)
    sprint: str | None = None
    epic_link: str | None = None
    acceptance_criteria: str | None = None

    def requested(self) -> list[str]:
        """The ids a search asks for, acceptance criteria last."""
        ids = [*self.story_points]
        if self.sprint:
            ids.append(self.sprint)
        if self.epic_link:
            ids.append(self.epic_link)
        if self.acceptance_criteria:
            ids.append(self.acceptance_criteria)
        return ids


def _id_of(entry: dict[str, Any]) -> str | None:
    value = entry.get("id") or entry.get("key")
    return str(value) if value else None


def detect_field_ids(fields: Any) -> AgileFieldIds:
    """The agile fields found in a site's field list (anything else gives none)."""
    found = AgileFieldIds()
    if not isinstance(fields, list):
        return found
    named_points: list[str] = []
    for entry in fields:
        if not isinstance(entry, dict):
            continue
        field_id = _id_of(entry)
        if not field_id:
            continue
        name = str(entry.get("name") or "").strip().lower()
        schema = entry.get("schema") if isinstance(entry.get("schema"), dict) else {}
        custom = str(schema.get("custom") or "")
        kind = str(schema.get("type") or "")
        if custom == STORY_POINTS_TYPE:
            found.story_points.insert(0, field_id)
        elif name in STORY_POINTS_NAMES and kind in ("", "number"):
            named_points.append(field_id)
        if found.sprint is None and (
            custom == SPRINT_TYPE or (name in SPRINT_NAMES and kind == "array")
        ):
            found.sprint = field_id
        if found.epic_link is None and (
            custom == EPIC_LINK_TYPE or (name in EPIC_LINK_NAMES and not custom)
        ):
            found.epic_link = field_id
        if found.acceptance_criteria is None and name in ACCEPTANCE_CRITERIA_NAMES:
            found.acceptance_criteria = field_id
    for field_id in named_points:
        if field_id not in found.story_points:
            found.story_points.append(field_id)
    return found


def read_story_points(values: list[Any]) -> float | None:
    """The first value that is a number of points, as Jira gave it."""
    for value in values:
        if isinstance(value, bool) or not isinstance(value, int | float):
            continue
        if 0 <= value <= MAX_POINTS:
            return float(value)
    return None


_LEGACY_SPRINT = re.compile(r"\[(.*)\]\s*$", re.DOTALL)
_LEGACY_PAIR = re.compile(r"(\w+)=((?:(?!,\w+=).)*)", re.DOTALL)


def _legacy_sprint(text: str) -> dict[str, Any]:
    """An older Data Center sprint string, as a mapping of its pairs."""
    match = _LEGACY_SPRINT.search(text)
    if not match:
        return {}
    pairs = {key: value for key, value in _LEGACY_PAIR.findall(match.group(1))}
    return {key: (None if value == "<null>" else value) for key, value in pairs.items()}


def _text(value: Any) -> str | None:
    if value is None:
        return None
    text = " ".join(str(value).split())
    return text[:MAX_SPRINT_TEXT] or None


def _day(value: Any) -> str | None:
    """``YYYY-MM-DD`` from a Jira date-time, or None."""
    text = str(value or "")
    return text[:10] if re.match(r"^\d{4}-\d{2}-\d{2}", text) else None


def read_sprints(raw: Any) -> list[dict[str, Any]]:
    """An issue's sprints, oldest first: id, name, state, and goal and dates when set."""
    if not isinstance(raw, list):
        return []
    sprints: list[dict[str, Any]] = []
    for entry in raw[:MAX_SPRINTS]:
        data = entry if isinstance(entry, dict) else _legacy_sprint(str(entry))
        name = _text(data.get("name"))
        try:
            sprint_id = int(str(data.get("id")))
        except ValueError:
            continue
        state = str(data.get("state") or "").lower()
        if not name or state not in SPRINT_STATES:
            continue
        sprint: dict[str, Any] = {"id": sprint_id, "name": name, "state": state}
        goal = _text(data.get("goal"))
        if goal:
            sprint["goal"] = goal
        for key, source in (("startDate", "startDate"), ("endDate", "endDate")):
            day = _day(data.get(source))
            if day:
                sprint[key] = day
        sprints.append(sprint)
    return sprints


def current_sprint(sprints: list[dict[str, Any]]) -> dict[str, Any] | None:
    """The sprint an issue is planned in now: the active one, else the next future one, else the last."""
    for state in ("active", "future"):
        for sprint in sprints:
            if sprint["state"] == state:
                return sprint
    return sprints[-1] if sprints else None


def read_parent(raw: Any) -> dict[str, Any] | None:
    """The issue's parent (an epic, or the story of a sub-task): key, summary, type."""
    if not isinstance(raw, dict) or not raw.get("key"):
        return None
    fields = raw.get("fields") if isinstance(raw.get("fields"), dict) else {}
    issue_type = (
        fields.get("issuetype") if isinstance(fields.get("issuetype"), dict) else {}
    )
    return {
        "key": str(raw["key"]),
        "summary": _text(fields.get("summary")) or "",
        "type": str(issue_type.get("name") or ""),
        "hierarchyLevel": issue_type.get("hierarchyLevel"),
    }


#: Epic issue type names, lower case, English and French (« Épopée »).
EPIC_TYPE_NAMES = frozenset({"epic", "epopee", "épopée", "epique", "épique"})


def is_epic(parent: dict[str, Any] | None) -> bool:
    """Whether a parent is an epic: hierarchy level 1 on Cloud, else its type's name."""
    if not parent:
        return False
    if parent.get("hierarchyLevel") == 1:
        return True
    return str(parent.get("type") or "").strip().lower() in EPIC_TYPE_NAMES
