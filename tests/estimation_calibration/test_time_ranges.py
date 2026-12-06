"""The Python time-range engine gives the desktop engine's answers.

``apps/frontend/src/shared/time-ranges/cases.json`` holds golden cases that
``shared/utils/time-ranges.ts`` is tested against too, and ``defaults.json``
the starting values both engines carry.
"""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

import pytest
from estimation_calibration import time_ranges as tr

SHARED = Path(__file__).resolve().parents[2] / "apps/frontend/src/shared/time-ranges"
CASES = json.loads((SHARED / "cases.json").read_text(encoding="utf-8"))["cases"]


def _plain(value: Any) -> Any:
    if isinstance(value, tuple | list):
        return [_plain(v) for v in value]
    if isinstance(value, dict):
        return {k: _plain(v) for k, v in value.items()}
    return value


def _close(actual: Any, expected: Any, path: str = "$") -> None:
    actual = _plain(actual)
    if isinstance(expected, float | int) and not isinstance(expected, bool):
        assert isinstance(actual, float | int), path
        assert math.isclose(actual, expected, rel_tol=1e-9, abs_tol=1e-9), path
    elif isinstance(expected, dict):
        assert isinstance(actual, dict) and sorted(actual) == sorted(expected), path
        for key, value in expected.items():
            _close(actual[key], value, f"{path}.{key}")
    elif isinstance(expected, list):
        assert isinstance(actual, list) and len(actual) == len(expected), path
        for i, value in enumerate(expected):
            _close(actual[i], value, f"{path}[{i}]")
    else:
        assert actual == expected, path


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_golden_case(case: dict[str, Any]) -> None:
    kind = case["kind"]
    if kind == "estimate":
        got = tr.estimate(
            case["points"],
            case["category"],
            case["history"],
            tr.resolve_settings(case["settings"]),
        )
    elif kind == "settings":
        got = tr.resolve_settings(case["settings"])
    elif kind == "sum":
        got = tr.sum_ranges(case["ranges"])
    else:
        got = tr.bracket_minutes(case["bracket"], case["hoursPerDay"])
    _close(got, case["expected"])


def test_defaults_match_the_shared_file() -> None:
    shared = json.loads((SHARED / "defaults.json").read_text(encoding="utf-8"))
    assert list(tr.SCALE_POINTS) == shared["points"]
    assert _plain(tr.AGENTS_MINUTES) == shared["agentsMinutes"]
    assert _plain(tr.MANUAL_HOURS) == shared["manualHours"]
    assert list(tr.MIX_FACTOR) == shared["mixFactor"]
    assert list(tr.REVIEW_MINUTES) == shared["reviewMinutes"]
    assert tr.HOURS_PER_DAY == shared["hoursPerDay"]
    assert tr.MIN_SAMPLES == shared["minSamples"]
    assert tr.HIGH_SAMPLES == shared["highSamples"]
    assert tr.HIGH_WIDTH == shared["highWidth"]


def test_brackets_match_the_desktop_list() -> None:
    source = (SHARED.parent / "types/time-ranges.ts").read_text(encoding="utf-8")
    for bracket in tr.BRACKETS:
        assert f'"{bracket}"' in source


def test_an_outlier_does_not_move_the_agents_range() -> None:
    history = {
        "agents": [
            {"points": 3, "category": "feature", "minutes": m}
            for m in (20, 22, 25, 18, 24, 21)
        ],
        "manual": [],
        "mix": [],
    }
    settings = tr.resolve_settings({})
    before = tr.estimate(3, "feature", history, settings)
    history["agents"].append({"points": 3, "category": "feature", "minutes": 900})
    after = tr.estimate(3, "feature", history, settings)
    assert before and after
    assert after["agents"]["range"] == before["agents"]["range"]
    assert after["agents"]["source"] == "measured"
