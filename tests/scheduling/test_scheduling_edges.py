"""Scheduling in the cases `test_task_scheduler.py` and the cost tests skip.

Complexity routing read from a spec (override, assessment, unknown or damaged
tier), a cron step from a single value, a range with nothing in it, a date
that never comes, a task whose recurring cron breaks, the background loop's
odd states, and the cost ledger filtered on every field and read back from a
file with a damaged date or no file at all.
"""

from __future__ import annotations

import json
import time
from datetime import UTC, datetime, timedelta

import pytest
from scheduling import complexity_router as router
from scheduling.cost_estimator import CostEstimator
from scheduling.scheduler import (
    CronExpression,
    CronField,
    ScheduledTask,
    TaskScheduler,
    TaskStatus,
)

# ── complexity routing ───────────────────────────────────────────────────────


def _assess(spec, tier) -> None:
    (spec / "complexity_assessment.json").write_text(
        json.dumps({"complexity": tier}), encoding="utf-8"
    )


def test_routing_follows_the_override_then_the_assessment_then_the_default(
    tmp_path,
) -> None:
    override = router.get_complexity_routing(tmp_path, complexity_override="SIMPLE")
    assert (override.complexity, override.source) == ("simple", "override")
    assert override.phase_models == router.COMPLEXITY_MODEL_MAP["simple"]

    _assess(tmp_path, "Complex")
    assessed = router.get_complexity_routing(tmp_path)
    assert (assessed.complexity, assessed.source) == (
        "complex",
        "complexity_assessment",
    )
    assert (
        assessed.estimated_cost_multiplier
        == router.COMPLEXITY_COST_MULTIPLIERS["complex"]
    )

    (tmp_path / "complexity_assessment.json").unlink()
    default = router.get_complexity_routing(tmp_path)
    assert (default.complexity, default.source) == ("standard", "default")


def test_an_unknown_or_damaged_tier_is_standard(tmp_path) -> None:
    _assess(tmp_path, "galactic")
    assert router.get_complexity_from_spec(tmp_path) is None

    (tmp_path / "complexity_assessment.json").write_text("{ broken", encoding="utf-8")
    assert router.get_complexity_from_spec(tmp_path) is None

    routing = router.get_complexity_routing(tmp_path, complexity_override="huge")
    assert routing.complexity == "standard"
    assert routing.phase_thinking == router.COMPLEXITY_THINKING_MAP["standard"]


# ── cron ─────────────────────────────────────────────────────────────────────


def test_a_step_from_a_single_value_runs_to_the_end_of_the_field() -> None:
    cron = CronExpression("50/5 * * * *")
    assert cron.fields[CronField.MINUTE] == {50, 55}


def test_a_range_with_nothing_in_it_is_refused() -> None:
    with pytest.raises(ValueError, match="No valid values"):
        CronExpression("40-30 * * * *")


def test_a_date_that_never_comes_has_no_next_occurrence() -> None:
    with pytest.raises(RuntimeError, match="Could not find next occurrence"):
        CronExpression("0 0 30 2 *").next_occurrence()


def test_a_cron_is_never_equal_to_a_string() -> None:
    assert CronExpression("* * * * *") != "* * * * *"


# ── tasks ────────────────────────────────────────────────────────────────────


def test_a_task_with_a_broken_cron_has_no_next_run() -> None:
    task = ScheduledTask(name="nightly", action="noop", cron="not a cron")
    assert task.next_run is None


def test_a_recurring_task_whose_cron_breaks_stops_after_its_run() -> None:
    task = ScheduledTask(name="hourly", action="noop", cron="0 * * * *")
    task.cron = "61 * * * *"
    task.mark_completed()
    assert task.status == TaskStatus.COMPLETED
    assert task.next_run is None


def test_a_recurring_task_goes_back_in_the_queue_after_a_tick() -> None:
    scheduler = TaskScheduler(check_interval=1)
    ran: list[dict] = []
    scheduler.register_handler("ping", lambda metadata: ran.append(metadata))
    task = scheduler.add_task(
        ScheduledTask(name="ping", action="ping", cron="* * * * *", metadata={"n": 1})
    )
    task.next_run = datetime.now(UTC) - timedelta(minutes=1)

    results = scheduler.tick()

    assert [r["success"] for r in results] == [True]
    assert ran == [{"n": 1}]
    assert scheduler.get_task(task.task_id) is task
    assert task.status == TaskStatus.PENDING and task.next_run > datetime.now(UTC)


def test_pausing_an_unknown_task_does_nothing() -> None:
    assert TaskScheduler().pause_task("nobody") is False


# ── the background loop ──────────────────────────────────────────────────────


def test_a_second_start_is_ignored_and_a_dead_thread_is_not_running() -> None:
    scheduler = TaskScheduler(check_interval=1)
    assert scheduler.last_tick_at is None
    scheduler.start()
    try:
        first = scheduler._thread
        scheduler.start()
        assert scheduler._thread is first
    finally:
        scheduler.stop()

    scheduler._running = True  # the flag says running, the thread is gone
    scheduler._thread = first
    assert scheduler.is_running is False
    scheduler._running = False


def test_a_tick_that_fails_does_not_stop_the_loop(monkeypatch) -> None:
    scheduler = TaskScheduler(check_interval=0)
    ticks: list[int] = []

    def tick():
        ticks.append(1)
        if len(ticks) == 1:
            raise RuntimeError("handler table corrupted")
        scheduler._running = False
        return []

    monkeypatch.setattr(scheduler, "tick", tick)
    scheduler._running = True
    scheduler._run_loop()

    assert len(ticks) == 2
    assert scheduler.last_tick_at is not None and scheduler.last_tick_at <= time.time()
    assert scheduler.is_running is False


# ── cost ledger ──────────────────────────────────────────────────────────────


def test_usages_filter_on_every_field() -> None:
    estimator = CostEstimator()
    kept = estimator.record_usage(
        "shop", "anthropic", "claude-sonnet-4-6", 1000, 200,
        task_id="t1", agent_type="coder", phase="coding", spec_id="001-cart",
    )  # fmt: skip
    estimator.record_usage(
        "shop", "anthropic", "claude-sonnet-4-6", 10, 2,
        task_id="t1", agent_type="planner", phase="planning", spec_id="002-pay",
    )  # fmt: skip
    found = estimator.get_usages(
        project_id="shop",
        task_id="t1",
        agent_type="coder",
        phase="coding",
        spec_id="001-cart",
        since=kept.timestamp - timedelta(seconds=1),
        until=kept.timestamp + timedelta(seconds=1),
    )
    assert found == [kept]


def test_a_ledger_file_with_a_damaged_date_or_none_at_all(tmp_path) -> None:
    estimator = CostEstimator()
    estimator.load_from_file(tmp_path / "missing.json")
    assert estimator.get_usages() == []

    damaged = tmp_path / "damaged.json"
    damaged.write_text("{ not json", encoding="utf-8")
    estimator.load_from_file(damaged)
    assert estimator.get_usages() == []

    ledger = tmp_path / "costs.json"
    ledger.write_text(
        json.dumps(
            {
                "usages": [
                    {
                        "project_id": "shop",
                        "provider": "anthropic",
                        "model": "m",
                        "timestamp": "yesterday",
                    }
                ]
            }
        ),
        encoding="utf-8",
    )
    before = datetime.now(UTC)
    estimator.load_from_file(ledger)
    [usage] = estimator.get_usages()
    assert usage.project_id == "shop" and usage.timestamp >= before
