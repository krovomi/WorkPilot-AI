"""Server mode: the card an idea becomes, for every kind of idea.

The desktop writes the same text and metadata (`ideation/task-converter.ts`);
these hold the server to it for each idea type, so a card made from an idea
reads the same on a server project as on a local one.
"""

from __future__ import annotations

import pytest
from shared_features.ideation import card_metadata, card_text

BASE = {
    "id": "idea-1",
    "title": "  Cache   the catalogue ",
    "description": "Reads hit the database every time.",
    "rationale": "Latency.",
    "estimated_effort": "small",
}


def test_a_code_improvement_lists_what_it_builds_on() -> None:
    idea = {
        **BASE,
        "type": "code_improvements",
        "builds_upon": ["the existing cache"],
        "implementation_approach": "Wrap the reader.",
        "affected_files": ["catalog.py", {"not": "a path"}],
        "existing_patterns": ["decorators"],
    }
    title, text = card_text(idea)
    assert title == "Cache the catalogue"
    assert "## Builds Upon\n- the existing cache\n" in text
    assert "## Implementation Approach\nWrap the reader.\n" in text
    assert "## Affected Files\n- catalog.py\n" in text
    assert "## Patterns to Follow\n- decorators\n" in text
    meta = card_metadata(idea)
    assert meta["category"] == "feature"
    assert meta["affectedFiles"] == ["catalog.py"]
    assert (meta["estimatedEffort"], meta["complexity"]) == ("small", "small")


def test_a_code_improvement_without_details_has_only_its_rationale() -> None:
    _, text = card_text({**BASE, "type": "code_improvements"})
    assert text.endswith("## Rationale\nLatency.\n\n")


def test_a_ui_idea_has_its_four_sections_and_components() -> None:
    idea = {
        **BASE,
        "type": "ui_ux_improvements",
        "category": "usability",
        "current_state": "Three clicks.",
        "proposed_change": "One click.",
        "user_benefit": "Faster.",
        "affected_components": ["Toolbar"],
    }
    _, text = card_text(idea)
    for heading, value in (
        ("Category", "usability"),
        ("Current State", "Three clicks."),
        ("Proposed Change", "One click."),
        ("User Benefit", "Faster."),
        ("Affected Components", "- Toolbar"),
    ):
        assert f"## {heading}\n{value}\n" in text
    meta = card_metadata(idea)
    assert (meta["category"], meta["uiuxCategory"], meta["problemSolved"]) == (
        "ui_ux",
        "usability",
        "Three clicks.",
    )
    assert meta["affectedFiles"] == ["Toolbar"]


@pytest.mark.parametrize(
    ("idea", "expected"),
    [
        (
            {
                "type": "documentation_gaps",
                "priority": "high",
                "target_audience": "new contributors",
                "affected_areas": ["README"],
            },
            {
                "category": "documentation",
                "estimatedEffort": "small",
                "priority": "high",
                "targetAudience": "new contributors",
                "affectedFiles": ["README"],
            },
        ),
        (
            {"type": "security_hardening", "severity": "critical"},
            {
                "category": "security",
                "securitySeverity": "critical",
                "impact": "critical",
                "priority": "urgent",
            },
        ),
        (
            {"type": "security_hardening"},
            {"category": "security", "priority": "medium"},
        ),
        (
            {"type": "performance_optimizations", "category": "io", "impact": "high"},
            {
                "category": "performance",
                "performanceCategory": "io",
                "impact": "high",
                "estimatedEffort": "small",
            },
        ),
        (
            {"type": "code_quality", "severity": "major"},
            {
                "category": "refactoring",
                "codeQualitySeverity": "major",
                "estimatedEffort": "small",
                "priority": "high",
            },
        ),
    ],
)
def test_each_idea_type_gets_the_desktops_metadata(idea: dict, expected: dict) -> None:
    meta = card_metadata({**BASE, **idea})
    assert meta["sourceType"] == "ideation"
    assert meta["ideaId"] == "idea-1"
    for key, value in expected.items():
        assert meta[key] == value, key
    # A field the idea did not give is left out, never written as null.
    assert None not in meta.values()
