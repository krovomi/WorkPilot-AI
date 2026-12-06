"""Time ranges of a task: agents alone, a person with an AI's help, a person without AI.

The Python twin of ``apps/frontend/src/shared/utils/time-ranges.ts``, for
server mode (the board snapshot and the phone app read the same figures as
the desktop). Pure and deterministic, no model call. Both engines are held
to the same answers by ``apps/frontend/src/shared/time-ranges/cases.json``,
and the defaults below to ``defaults.json`` beside it
(``tests/estimation_calibration/test_time_ranges.py``).

Every figure is a range in minutes (20th to 80th percentile, with its
median) with its source and reliability; never a single number. Each
scenario takes its best source and falls back one step without history:

- agents: the agents' working time of finished tasks (machine time), as
  ratios to a reference curve by points, same category first, then the
  whole project, then the starting values;
- manual: time logged on imported Jira issues, else the team's
  points-to-hours scale, else the starting scale;
- mix: time declared on tasks done with an AI's help, else the manual range
  times the AI-help factor.

See docs/architecture/task-time-ranges.md.
"""

from __future__ import annotations

import math
import statistics
from collections.abc import Callable, Iterable, Mapping
from typing import Any

from .model import MIN_SAMPLES, split_outliers

#: The standard normal quantile at 80 %: a 20th–80th range spans ±Z80 σ.
Z80 = 0.8416212335729143
MAX_POINTS = 100
SCALE_POINTS: tuple[int, ...] = (1, 2, 3, 5, 8, 13)
#: Agents' minutes, low / high, at each of SCALE_POINTS (starting values).
AGENTS_MINUTES: tuple[tuple[float, float], ...] = (
    (5, 20),
    (8, 30),
    (12, 45),
    (20, 75),
    (30, 120),
    (50, 200),
)
#: A person's hours without AI, low / high, at each of SCALE_POINTS.
MANUAL_HOURS: tuple[tuple[float, float], ...] = (
    (1, 2),
    (2, 4),
    (3, 6),
    (6, 12),
    (12, 24),
    (21, 42),
)
MIX_FACTOR = (0.5, 1.0)
REVIEW_MINUTES = (10, 30)
HOURS_PER_DAY = 7
HIGH_SAMPLES = 10
HIGH_WIDTH = 3
SCENARIOS = ("agents", "mix", "manual")
BRACKETS = ("lt30m", "30m-1h", "1-2h", "2-4h", "4h-1d", "1-2d", "2-5d", "gt5d")

Pair = tuple[float, float]


def _positive(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    number = float(value)
    return number if math.isfinite(number) and number > 0 else None


def _pair(value: object, low: float, high: float, fallback: Pair) -> Pair:
    if not isinstance(value, list | tuple) or len(value) != 2:
        return fallback
    a, b = _positive(value[0]), _positive(value[1])
    if a is None or b is None:
        return fallback

    def clamp(n: float) -> float:
        return min(high, max(low, n))

    return (clamp(min(a, b)), clamp(max(a, b)))


def resolve_settings(raw: object) -> dict[str, Any]:
    """The project's settings with every default filled in, anything unreadable ignored."""
    value: Mapping[str, Any] = raw if isinstance(raw, Mapping) else {}
    scale = value.get("manualScale")
    scale = scale if isinstance(scale, Mapping) else {}
    manual: list[Pair] = []
    custom = False
    for points, fallback in zip(SCALE_POINTS, MANUAL_HOURS, strict=True):
        checked = _pair(scale.get(str(points)), 0.1, 2000, fallback)
        custom = custom or checked != tuple(fallback)
        manual.append(checked)
    hours = _positive(value.get("hoursPerDay"))
    return {
        "enabled": value.get("enabled") is not False,
        "manualScale": manual,
        "customScale": custom,
        "mixFactor": _pair(value.get("mixFactor"), 0.1, 3, MIX_FACTOR),
        "reviewMinutes": _pair(value.get("reviewMinutes"), 1, 480, REVIEW_MINUTES),
        "hoursPerDay": min(24.0, max(1.0, hours)) if hours else HOURS_PER_DAY,
        "declareTime": value.get("declareTime") is True,
    }


def fit_ratios(ratios: list[float]) -> dict[str, float] | None:
    """Median and 20th–80th percentile of *ratios*, or None below MIN_SAMPLES."""
    kept, _ = split_outliers(ratios)
    if len(kept) < MIN_SAMPLES:
        return None
    deciles = statistics.quantiles(kept, n=10, method="inclusive")
    return {
        "low": deciles[1],
        "median": statistics.median(kept),
        "high": deciles[7],
        "samples": len(kept),
    }


def scale_at(points: float, table: Iterable[Pair]) -> Pair:
    """A table's low / high at any points, interpolated on a log-log scale."""
    rows = list(table)
    p = min(MAX_POINTS, max(SCALE_POINTS[0], points))
    i = next(
        (k - 1 for k in range(1, len(SCALE_POINTS)) if p <= SCALE_POINTS[k]),
        len(SCALE_POINTS) - 2,
    )
    p0, p1 = SCALE_POINTS[i], SCALE_POINTS[i + 1]
    t = (math.log(p) - math.log(p0)) / (math.log(p1) - math.log(p0))

    def at(k: int) -> float:
        a, b = math.log(rows[i][k]), math.log(rows[i + 1][k])
        return math.exp(a + (b - a) * t)

    return (at(0), at(1))


def _middle(value: Pair) -> float:
    return math.sqrt(value[0] * value[1])


def _range_of(value: Pair) -> dict[str, float]:
    return {"low": value[0], "median": _middle(value), "high": value[1]}


def _calibrated(
    samples: list[Mapping[str, Any]],
    category: str | None,
    reference: Callable[[float], Pair],
    points: float,
    sources: tuple[str, str],
) -> dict[str, Any] | None:
    def ratios(scope: list[Mapping[str, Any]]) -> list[float]:
        return [s["minutes"] / _middle(reference(s["points"])) for s in scope]

    scopes = (
        (
            [s for s in samples if category and s.get("category") == category],
            sources[0],
        ),
        (samples, sources[1]),
    )
    for scope, source in scopes:
        found = fit_ratios(ratios(scope))
        if found is None:
            continue
        ref = _middle(reference(points))
        reliable = (
            found["samples"] >= HIGH_SAMPLES
            and found["high"] / found["low"] <= HIGH_WIDTH
        )
        return {
            "range": {
                "low": ref * found["low"],
                "median": ref * found["median"],
                "high": ref * found["high"],
            },
            "source": source,
            "samples": int(found["samples"]),
            "reliability": "high" if reliable else "medium",
        }
    return None


def bracket_minutes(bracket: str, hours_per_day: float) -> float:
    """The minutes a declared bracket stands for: the middle of its bounds."""
    day = hours_per_day * 60
    bounds: dict[str, Pair] = {
        "lt30m": (10, 30),
        "30m-1h": (30, 60),
        "1-2h": (60, 120),
        "2-4h": (120, 240),
        "4h-1d": (240, max(240, day)),
        "1-2d": (day, 2 * day),
        "2-5d": (2 * day, 5 * day),
        "gt5d": (5 * day, 10 * day),
    }
    return _middle(bounds[bracket])


def estimate(
    points: float,
    category: str | None,
    history: Mapping[str, list[Mapping[str, Any]]],
    settings: Mapping[str, Any],
) -> dict[str, Any] | None:
    """The three ranges for a card with *points*; None without points or when off.

    *history* holds ``agents``, ``manual`` and ``mix`` lists of samples
    ``{"points", "category", "minutes"}``; *settings* comes from
    :func:`resolve_settings`.
    """
    if not settings["enabled"] or not points or points <= 0:
        return None
    p = min(MAX_POINTS, points)

    def agents_ref(at: float) -> Pair:
        return scale_at(at, AGENTS_MINUTES)

    def manual_ref(at: float) -> Pair:
        low, high = scale_at(at, settings["manualScale"])
        return (low * 60, high * 60)

    agents = _calibrated(
        list(history.get("agents", [])),
        category,
        agents_ref,
        p,
        ("measured", "measured_project"),
    ) or {
        "range": _range_of(agents_ref(p)),
        "source": "defaults",
        "samples": 0,
        "reliability": "low",
    }
    custom = settings["customScale"]
    manual = _calibrated(
        list(history.get("manual", [])), category, manual_ref, p, ("jira", "jira")
    ) or {
        "range": _range_of(manual_ref(p)),
        "source": "scale" if custom else "defaults",
        "samples": 0,
        "reliability": "medium" if custom else "low",
    }
    f0, f1 = settings["mixFactor"]
    mix = _calibrated(
        list(history.get("mix", [])), category, manual_ref, p, ("declared", "declared")
    ) or {
        "range": {
            "low": manual["range"]["low"] * f0,
            "median": manual["range"]["median"] * math.sqrt(f0 * f1),
            "high": manual["range"]["high"] * f1,
        },
        "source": "factor",
        "samples": 0,
        "reliability": "low",
    }
    agents = {**agents, "review": _range_of(settings["reviewMinutes"])}
    return {"points": p, "agents": agents, "mix": mix, "manual": manual}


def sum_ranges(ranges: Iterable[Mapping[str, float]]) -> dict[str, float]:
    """The sum of log-normal ranges by Fenton–Wilkinson (narrower than the sum of bounds)."""
    mean = 0.0
    variance = 0.0
    for r in ranges:
        if not (r["low"] > 0 and r["high"] > 0 and r["median"] > 0):
            continue
        sigma = (math.log(r["high"]) - math.log(r["low"])) / (2 * Z80)
        mu = math.log(r["median"])
        s2 = sigma * sigma
        mean += math.exp(mu + s2 / 2)
        variance += (math.exp(s2) - 1) * math.exp(2 * mu + s2)
    if mean <= 0:
        return {"low": 0.0, "median": 0.0, "high": 0.0}
    s2 = math.log(1 + variance / (mean * mean))
    mu = math.log(mean) - s2 / 2
    s = math.sqrt(s2)
    return {
        "low": math.exp(mu - Z80 * s),
        "median": math.exp(mu),
        "high": math.exp(mu + Z80 * s),
    }
