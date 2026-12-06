"""Server mode: each card's time ranges, for the phone app.

Computed by the Python twin from the files the snapshot already serves
(``task_metadata.json``, ``status_history.json``), as the desktop computes
them from the same files: agents' measured time, Jira time, declarations.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

_BACKEND = Path(__file__).resolve().parents[2] / "apps" / "backend"
if str(_BACKEND) not in sys.path:
    sys.path.insert(0, str(_BACKEND))

from estimation_calibration.time_ranges import (  # noqa: E402
    estimate,
    resolve_settings,
)
from shared_board.time_estimates import (  # noqa: E402
    MAX_FILE,
    agent_minutes,
    card_times,
    read_cards,
    task_points,
    time_estimates,
)

from tests.backend.test_shared_board import (  # noqa: E402
    _clean_settings,  # noqa: F401 - autouse fixture
    _project,
    _scope,
)


def _history(*steps: tuple[str, str, str | None]) -> dict:
    return {
        "version": 1,
        "entries": [
            {"from": None, "to": to, "at": at, "reason": reason, "actor": "agent"}
            for to, at, reason in steps
        ],
    }


def _finished(minutes: int, hour: int = 10) -> dict:
    """In progress for *minutes*, then done."""
    start = f"2026-12-01T{hour:02d}:00:00Z"
    end_h, end_m = divmod(minutes, 60)
    end = f"2026-12-01T{hour + end_h:02d}:{end_m:02d}:00Z"
    return _history(
        ("backlog", "2026-12-01T08:00:00Z", None),
        ("in_progress", start, None),
        ("done", end, None),
    )


def test_points_are_read_as_the_desktop_reads_them():
    assert task_points({"smartEstimate": {"complexityScore": 5}}) == 5
    assert (
        task_points({"smartEstimate": {"complexityScore": 5, "adjustedScore": 8}}) == 8
    )
    assert task_points({"smartEstimate": {"complexityScore": 40}}) == 13
    assert task_points({"jiraStoryPoints": 21}) == 21
    assert task_points({"jiraStoryPoints": 500}) == 100
    assert task_points({"smartEstimate": {"complexityScore": True}}) == 0
    assert task_points({}) == 0


def test_agent_time_counts_working_stretches_of_a_finished_card_only():
    history = _history(
        ("in_progress", "2026-12-01T10:00:00Z", None),
        ("human_review", "2026-12-01T10:20:00Z", "errors"),
        ("in_progress", "2026-12-02T09:00:00Z", None),
        ("ai_review", "2026-12-02T09:10:00Z", None),
        ("human_review", "2026-12-02T09:15:00Z", "completed"),
    )["entries"]
    # 20 + 10 + 5 minutes; the night in human review does not count.
    assert agent_minutes(history) == 35
    assert agent_minutes(history[:-1]) is None  # still working
    assert agent_minutes([]) is None
    broken = [dict(history[0], at="not a date"), history[1]]
    assert agent_minutes(broken + [{"to": "done", "at": "x"}]) is None
    assert agent_minutes([{"to": "in_progress", "at": 5}, {"to": "done"}]) is None
    # A finish with no end after the last working stretch.
    assert (
        agent_minutes([history[0], {"to": "done", "at": "2026-12-01T09:00:00Z"}])
        is None
    )


def test_finished_cards_teach_the_engine_and_every_estimated_card_gets_ranges():
    cards = {
        f"00{i}-done": (
            {"smartEstimate": {"complexityScore": 5}, "category": "feature"},
            _finished(30 + i),
        )
        for i in range(1, 7)
    }
    cards["010-next"] = ({"smartEstimate": {"complexityScore": 3}}, {})
    cards["011-none"] = ({}, {})
    shown = card_times(cards)
    assert shown["enabled"] is True
    assert shown["hoursPerDay"] == 7
    assert "011-none" not in shown["cards"]
    done = shown["cards"]["001-done"]
    assert done["actualMinutes"] == 31
    nxt = shown["cards"]["010-next"]
    assert nxt["actualMinutes"] is None
    assert nxt["estimate"]["agents"]["source"] == "measured_project"
    assert nxt["estimate"]["agents"]["samples"] == 6
    assert nxt["estimate"]["manual"]["source"] == "defaults"
    assert nxt["estimate"]["mix"]["source"] == "factor"
    # The same figures as the engine, given the same history.
    history = {
        "agents": [
            {"points": 5, "category": "feature", "minutes": 30 + i} for i in range(1, 7)
        ],
        "manual": [],
        "mix": [],
    }
    assert nxt["estimate"] == estimate(3, None, history, resolve_settings({}))


def test_jira_time_and_declarations_feed_the_human_scenarios():
    cards = {}
    for i in range(5):
        cards[f"10{i}-jira"] = (
            {"jiraStoryPoints": 3, "jiraTimeSpentSeconds": 4 * 3600},
            {},
        )
        cards[f"20{i}-declared"] = (
            {
                "smartEstimate": {"complexityScore": 3},
                "declaredTime": {"mode": "mix", "bracket": "1-2h"},
            },
            {},
        )
    cards["300-odd"] = (
        {
            "smartEstimate": {"complexityScore": 3},
            "declaredTime": {"mode": "someone", "bracket": "1-2h"},
            "jiraTimeSpentSeconds": -5,
        },
        {},
    )
    shown = card_times(cards)["cards"]["300-odd"]["estimate"]
    assert shown["manual"]["source"] == "jira"
    assert shown["manual"]["samples"] == 5
    assert shown["mix"]["source"] == "declared"
    assert shown["mix"]["samples"] == 5
    # Declaring stopped by the admin: the declarations are not read.
    off = card_times(cards, declared=False)["cards"]["300-odd"]["estimate"]
    assert off["mix"]["source"] == "factor"
    assert off["manual"]["source"] == "jira"


async def test_the_route_reads_the_clone_cards_and_skips_odd_files(tmp_path):
    pid, oid, clone = await _project(tmp_path)
    specs = clone / ".workpilot" / "specs"
    one = specs / "001-first"
    one.mkdir(parents=True)
    (one / "task_metadata.json").write_text(
        json.dumps({"smartEstimate": {"complexityScore": 2}}), encoding="utf-8"
    )
    (one / "status_history.json").write_text(
        json.dumps(_finished(12)), encoding="utf-8"
    )
    big = specs / "002-big"
    big.mkdir()
    (big / "task_metadata.json").write_text(
        " " * (MAX_FILE["task_metadata.json"] + 1), encoding="utf-8"
    )
    broken = specs / "003-broken"
    broken.mkdir()
    (broken / "task_metadata.json").write_text("[1, 2]", encoding="utf-8")
    (broken / "status_history.json").write_text("{nope", encoding="utf-8")
    (specs / "not-a-card").mkdir()

    read = read_cards(clone)
    assert set(read) == {"001-first", "002-big", "003-broken"}
    assert read["002-big"] == ({}, {})
    assert read["003-broken"] == ({}, {})

    from server.db import engine as db_engine
    from server.db.models import Organization
    from server.services import usage_settings

    async with db_engine.get_session_factory()() as db:
        shown = await time_estimates(_scope(pid, oid, clone, "viewer"), db)
        assert set(shown["cards"]) == {"001-first"}
        assert shown["cards"]["001-first"]["actualMinutes"] == 12

        # Declared times count only while the organization allows declaring.
        meta = {
            "smartEstimate": {"complexityScore": 2},
            "declaredTime": {"mode": "mix", "bracket": "1-2h"},
        }
        for i in range(5):
            card = specs / f"01{i}-told"
            card.mkdir()
            (card / "task_metadata.json").write_text(json.dumps(meta), encoding="utf-8")
        off = await time_estimates(_scope(pid, oid, clone, "viewer"), db)
        assert off["cards"]["001-first"]["estimate"]["mix"]["source"] == "factor"
        org = await db.get(Organization, oid)
        usage_settings.store(org, usage_settings.UsageSettings(declared_time=True))
        await db.commit()
        on = await time_estimates(_scope(pid, oid, clone, "viewer"), db)
        assert on["cards"]["001-first"]["estimate"]["mix"]["source"] == "declared"
    assert read_cards(tmp_path / "nowhere") == {}


def test_a_large_board_is_read_up_to_its_limit(tmp_path, monkeypatch):
    import shared_board.time_estimates as module

    specs = tmp_path / ".workpilot" / "specs"
    for name in ("001-a", "002-b", "003-c"):
        (specs / name).mkdir(parents=True)
    monkeypatch.setattr(module, "MAX_CARDS", 2)
    # The most recent cards first, as the snapshot reads them.
    assert set(read_cards(tmp_path)) == {"003-c", "002-b"}
