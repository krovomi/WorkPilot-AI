"""Scheduled rules on a server: the desktop's cron grammar (the cases of
``cron-cases.json``), cron rules and chains checked like on the desktop, the
latest slot of the day and the next one, a chain created card after card and
moved on when its card is done, the clock's pass reading only scheduled rules,
and the panel's state naming each rule's next slot and its chain's cards.
"""

from __future__ import annotations

import asyncio
import json
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any

import pytest

_REPO = Path(__file__).resolve().parents[2]
_CASES = json.loads(
    (_REPO / "apps/frontend/src/shared/utils/__tests__/cron-cases.json").read_text(
        encoding="utf-8"
    )
)


def _at(local: str | None) -> datetime | None:
    return datetime.fromisoformat(local) if local else None


def _minute(moment: datetime | None) -> str | None:
    return moment.strftime("%Y-%m-%dT%H:%M") if moment else None


# --------------------------------------------------------------------------
# The grammar
# --------------------------------------------------------------------------


@pytest.mark.parametrize("case", _CASES["valid"], ids=lambda c: c["cron"])
def test_a_valid_expression_matches_its_minutes(case):
    from shared_features.automations.cron import matches, normalize_cron, parse_cron

    cron = parse_cron(case["cron"])
    assert cron is not None
    for moment in case["matches"]:
        assert matches(cron, _at(moment)), moment
    for moment in case["misses"]:
        assert not matches(cron, _at(moment)), moment
    if "normal" in case:
        assert normalize_cron(case["cron"]) == case["normal"]


@pytest.mark.parametrize("text", _CASES["invalid"])
def test_an_invalid_expression_is_refused(text):
    from shared_features.automations.cron import parse_cron

    assert parse_cron(text) is None


def test_what_is_not_a_string_is_no_expression():
    from shared_features.automations.cron import parse_cron

    assert parse_cron(None) is None
    assert parse_cron(5) is None


@pytest.mark.parametrize(
    "case", _CASES["next"], ids=lambda c: f"{c['cron']}@{c['after']}"
)
def test_the_next_slot(case):
    from shared_features.automations.cron import next_slot, parse_cron

    assert (
        _minute(next_slot(parse_cron(case["cron"]), _at(case["after"]))) == case["next"]
    )


@pytest.mark.parametrize(
    "case", _CASES["lastToday"], ids=lambda c: f"{c['cron']}@{c['now']}"
)
def test_the_latest_slot_of_the_day(case):
    from shared_features.automations.cron import last_slot_today, parse_cron

    assert (
        _minute(last_slot_today(parse_cron(case["cron"]), _at(case["now"])))
        == case["slot"]
    )


# --------------------------------------------------------------------------
# Rules
# --------------------------------------------------------------------------


def _schedule(**trigger: Any) -> dict[str, Any]:
    return {
        "name": "Nightly",
        "trigger": {
            "type": "schedule",
            "title": "Lint",
            "prompt": "Lint it",
            **trigger,
        },
    }


def test_a_cron_rule_and_its_chain_are_checked_like_on_the_desktop():
    from shared_features.automations.rules import MAX_CHAIN_STEPS, RuleError, parse_rule

    rule = parse_rule(
        _schedule(cron=" 0  22 * * * ", chain=[{"title": "Test", "prompt": "Run"}])
    )
    assert rule["trigger"] == {
        "type": "schedule",
        "cron": "0 22 * * *",
        "title": "Lint",
        "prompt": "Lint it",
        "chain": [{"title": "Test", "prompt": "Run"}],
    }
    # An empty expression is none: the time and days are read, no chain kept.
    days = parse_rule(_schedule(cron="", time="08:00", days=[3, 1, 1], chain=[]))
    assert days["trigger"] == {
        "type": "schedule",
        "time": "08:00",
        "days": [1, 3],
        "title": "Lint",
        "prompt": "Lint it",
    }
    step = {"title": "Test", "prompt": "Run"}
    for bad, reason in (
        (_schedule(cron="61 * * * *"), "cron expression"),
        (_schedule(cron="0 22 * * *", time="08:00"), "either a cron"),
        (_schedule(cron="0 22 * * *", days=[1]), "either a cron"),
        (_schedule(cron="0 22 * * *", chain="Test"), "list of cards"),
        (
            _schedule(cron="0 22 * * *", chain=[step] * (MAX_CHAIN_STEPS + 1)),
            "at most 10",
        ),
        (_schedule(cron="0 22 * * *", chain=[None]), "needs a title"),
        (
            _schedule(cron="0 22 * * *", chain=[{"title": "a\nb", "prompt": "x"}]),
            "needs a title",
        ),
        (
            _schedule(cron="0 22 * * *", chain=[{"title": "Test"}]),
            "needs a description",
        ),
        (_schedule(time="25:00", days=[1]), "time"),
        (_schedule(time="08:00", days=[]), "day"),
        (
            {
                "name": "x",
                "trigger": {"type": "schedule", "prompt": "p", "cron": "* * * * *"},
            },
            "title",
        ),
        (
            {
                "name": "x",
                "trigger": {"type": "schedule", "title": "t", "cron": "* * * * *"},
            },
            "description",
        ),
    ):
        with pytest.raises(RuleError, match=reason):
            parse_rule(bad)


# --------------------------------------------------------------------------
# Slots
# --------------------------------------------------------------------------

_RULE = {"id": "r-000000000001", "createdAt": "2026-10-01T00:00:00Z"}


def test_a_cron_rule_fires_its_latest_slot_once_keyed_by_its_minute():
    from shared_features.automations.sources import schedule_events

    tz = datetime.now().astimezone().tzinfo
    rule = {
        **_RULE,
        "trigger": {
            "type": "schedule",
            "cron": "*/15 9-17 * * 1-5",
            "title": "S",
            "prompt": "P",
        },
    }
    monday = datetime(2026, 10, 26, 10, 44, tzinfo=tz)
    events = schedule_events(rule, monday).events
    assert [(e.key, e.subject) for e in events] == [
        ("schedule:r-000000000001:2026-10-26T10:30", "2026-10-26 10:30")
    ]
    assert schedule_events(rule, monday.replace(hour=8)).events == []
    late = {**rule, "createdAt": "2026-10-26T23:59:00+00:00"}
    assert schedule_events(late, monday).events == []


def test_the_next_slot_of_a_cron_rule_and_of_a_rule_of_days():
    from shared_features.automations.sources import next_schedule_slot, schedule_slot

    cron = {"cron": "0 22 * * *"}
    assert next_schedule_slot(cron, datetime(2026, 10, 26, 10)) == datetime(
        2026, 10, 26, 22
    )
    broken = {"cron": "not cron"}
    assert next_schedule_slot(broken, datetime(2026, 10, 26, 10)) is None
    assert schedule_slot(broken, datetime(2026, 10, 26, 10)) is None
    # Monday 26 October 2026: Wednesday 28, then Monday 2 November.
    days = {"time": "09:00", "days": [1, 3]}
    assert next_schedule_slot(days, datetime(2026, 10, 26, 10)) == datetime(
        2026, 10, 28, 9
    )
    assert next_schedule_slot(days, datetime(2026, 10, 26, 8)) == datetime(
        2026, 10, 26, 9
    )
    assert next_schedule_slot(days, datetime(2026, 10, 28, 9)) == datetime(
        2026, 11, 2, 9
    )
    assert (
        next_schedule_slot({"time": "09:00", "days": []}, datetime(2026, 10, 26))
        is None
    )


# --------------------------------------------------------------------------
# Chains
# --------------------------------------------------------------------------


@dataclass
class FakeDeps:
    now_: datetime
    states: dict[str, str] = field(default_factory=dict)
    created: list[tuple[str, Any]] = field(default_factory=list)
    started: list[str] = field(default_factory=list)
    fail_create_at: int | None = None
    fail_start: str | None = None
    reads: list[str] = field(default_factory=list)

    def now(self) -> datetime:
        return self.now_

    async def read_source(self, rule, ledger):
        from shared_features.automations.sources import SourceResult, schedule_events

        self.reads.append(rule["trigger"]["type"])
        if rule["trigger"]["type"] != "schedule":
            return SourceResult()
        return schedule_events(rule, self.now_)

    async def create_card(self, rule, event, link=None):
        if self.fail_create_at == len(self.created):
            raise OSError("disk full")
        card_id = f"{len(self.created) + 1:03d}-{event.title.lower()}"
        self.created.append((card_id, link))
        return card_id

    async def start_card(self, rule, card_id):
        if self.fail_start:
            raise RuntimeError(self.fail_start)
        self.started.append(card_id)

    def card_state(self, card_id):
        return self.states.get(card_id, "missing")

    def is_card_open(self, card_id):
        return False

    def issue_numbers_on_board(self, forge):
        return set()

    def has_pr_review(self, rule, number):
        return False

    async def start_pr_review(self, rule, number):
        return None


def _pipeline(draft: bool) -> dict[str, Any]:
    from shared_features.automations.rules import parse_rule

    return parse_rule(
        {
            **_schedule(
                cron="0 9 * * *",
                chain=[
                    {"title": "Test", "prompt": "Run"},
                    {"title": "Build", "prompt": "Go"},
                ],
            ),
            "draft": draft,
        },
        now=datetime(2026, 10, 1).astimezone(),
    )


def _monday(day: int = 26) -> datetime:
    return datetime(2026, 10, day, 10, 0).astimezone()


async def test_a_chain_is_created_card_after_card_and_moved_on():
    from shared_features.automations.run import run_rules
    from shared_features.automations.store import empty_ledger

    rule, ledger = _pipeline(draft=False), empty_ledger()
    deps = FakeDeps(_monday())
    assert (await run_rules([rule], ledger, deps)).created == 1
    assert deps.created == [
        ("001-lint", {"step": 1, "total": 3}),
        ("002-test", {"step": 2, "total": 3, "after": "001-lint"}),
        ("003-build", {"step": 3, "total": 3, "after": "002-test"}),
    ]
    assert ledger["chains"][rule["id"]]["titles"] == ["Lint", "Test", "Build"]
    assert deps.started == ["001-lint"]

    deps.states = {"001-lint": "running", "002-test": "waiting", "003-build": "waiting"}
    await run_rules([rule], ledger, deps)
    assert deps.started == ["001-lint"]
    deps.states["001-lint"] = "done"
    await run_rules([rule], ledger, deps)
    assert deps.started == ["001-lint", "002-test"]
    assert ledger["activity"][-1]["subject"] == "Test (2/3)"


async def test_a_next_card_that_cannot_start_is_said_once_and_tried_again():
    from shared_features.automations.run import run_rules
    from shared_features.automations.store import empty_ledger

    rule, ledger = _pipeline(draft=False), empty_ledger()
    deps = FakeDeps(_monday())
    await run_rules([rule], ledger, deps)
    deps.states = {"001-lint": "done", "002-test": "waiting"}
    deps.fail_start = "no runner"
    await run_rules([rule], ledger, deps)
    await run_rules([rule], ledger, deps)
    errors = [a for a in ledger["activity"] if a["outcome"] == "error"]
    assert [(e["reason"], e["subject"]) for e in errors] == [
        ("not_started", "Test (2/3)")
    ]
    deps.fail_start = None
    await run_rules([rule], ledger, deps)
    assert deps.started[-1] == "002-test"


async def test_a_draft_chain_waits_and_no_second_chain_comes_on_top():
    from shared_features.automations.run import run_rules
    from shared_features.automations.store import empty_ledger

    rule, ledger = _pipeline(draft=True), empty_ledger()
    deps = FakeDeps(_monday())
    await run_rules([rule], ledger, deps)
    deps.states = {"001-lint": "done", "002-test": "waiting", "003-build": "waiting"}
    deps.now_ = _monday(27)
    assert (await run_rules([rule], ledger, deps)).created == 0
    assert deps.started == []
    assert ledger["activity"][-1]["reason"] == "chain_open"
    deps.states = dict.fromkeys(deps.states, "done")
    deps.now_ = _monday(28)
    assert (await run_rules([rule], ledger, deps)).created == 1


async def test_a_chain_stops_at_a_card_that_could_not_be_written():
    from shared_features.automations.run import run_rules
    from shared_features.automations.store import empty_ledger

    rule, ledger = _pipeline(draft=True), empty_ledger()
    deps = FakeDeps(_monday(), fail_create_at=1)
    summary = await run_rules([rule], ledger, deps)
    assert (summary.created, summary.errors) == (1, 1)
    assert ledger["chains"][rule["id"]]["specIds"] == ["001-lint"]
    assert any(
        a.get("reason") == "card_failed" and a["subject"] == "Test (2/3)"
        for a in ledger["activity"]
    )


def test_the_chain_helpers():
    from shared_features.automations.run import chain_open, next_chain_step

    deps = FakeDeps(_monday(), states={"a": "done", "b": "waiting"})
    chain = {"specIds": ["a", "b", "c"]}
    assert chain_open(None, deps) is False
    assert chain_open(chain, deps) is True
    assert next_chain_step(chain, deps) == 1
    deps.states = {"a": "missing", "b": "waiting"}
    assert next_chain_step(chain, deps) == -1
    deps.states = {"a": "done", "b": "done", "c": "missing"}
    assert chain_open(chain, deps) is False


async def test_the_clock_pass_reads_only_scheduled_rules():
    from shared_features.automations.rules import parse_rule
    from shared_features.automations.run import run_rules
    from shared_features.automations.store import empty_ledger

    issues = parse_rule(
        {"name": "Issues", "trigger": {"type": "issue_labeled", "label": "wp"}}
    )
    deps = FakeDeps(_monday())
    await run_rules([issues, _pipeline(draft=True)], empty_ledger(), deps, "schedule")
    assert deps.reads == ["schedule"]


# --------------------------------------------------------------------------
# The board, the ledger, the scheduler
# --------------------------------------------------------------------------


def _card(root: Path, card_id: str, status: str, **metadata: Any) -> None:
    directory = root / ".workpilot" / "specs" / card_id
    directory.mkdir(parents=True)
    (directory / "implementation_plan.json").write_text(
        json.dumps({"status": status}), encoding="utf-8"
    )
    (directory / "task_metadata.json").write_text(
        json.dumps(metadata), encoding="utf-8"
    )


def test_a_chain_card_is_read_from_the_board(tmp_path):
    from shared_features.automations.cards import card_state

    _card(tmp_path, "001-a", "pending")
    _card(tmp_path, "002-b", "queue")
    _card(tmp_path, "003-c", "coding")
    _card(tmp_path, "004-d", "done", archivedAt="2026-12-01")
    _card(tmp_path, "005-e", "human_review", abandoned=True)
    _card(tmp_path, "006-f", "pending", archivedAt="2026-12-01")
    states = {
        i: card_state(tmp_path, i)
        for i in ("001-a", "002-b", "003-c", "004-d", "005-e", "006-f", "007-x", "../x")
    }
    assert states == {
        "001-a": "waiting",
        "002-b": "waiting",
        "003-c": "running",
        "004-d": "done",
        "005-e": "missing",
        "006-f": "missing",
        "007-x": "missing",
        "../x": "missing",
    }


def test_a_card_of_a_chain_waits_for_the_previous_one():
    from shared_features.automations.cards import card_metadata
    from shared_features.automations.sources import Event

    author = type("U", (), {"id": "svc", "display_name": "Automations"})()
    rule = {"id": "r-000000000001", "name": "Nightly"}
    event = Event(key="k", subject="s", title="t", description="d")
    linked = card_metadata(
        rule, event, author, "", {"step": 2, "total": 3, "after": "001-a"}
    )
    assert linked["blockedBy"] == ["001-a"]
    assert (
        linked["automation"]["chainStep"] == 2
        and linked["automation"]["chainTotal"] == 3
    )
    first = card_metadata(rule, event, author, "", {"step": 1, "total": 3})
    assert "blockedBy" not in first
    assert "chainStep" not in card_metadata(rule, event, author, "")["automation"]


def test_the_ledger_keeps_and_forgets_chains():
    from shared_features.automations.store import keep_rules, normalize_ledger

    ledger = normalize_ledger({"chains": {"r-1": {"specIds": ["001-a"]}}})
    assert ledger["chains"] == {"r-1": {"specIds": ["001-a"]}}
    assert normalize_ledger({"chains": "x"})["chains"] == {}
    keep_rules(ledger, set())
    assert ledger["chains"] == {}


def test_the_panel_names_next_slots_and_chain_cards(tmp_path):
    from shared_features.automations.api import _chains, _next_runs

    _card(tmp_path, "001-lint", "done")
    ledger = {
        "chains": {
            "r-1": {
                "at": "x",
                "specIds": ["001-lint", "002-test", 7],
                "titles": ["Lint"],
            },
            "r-2": "broken",
        }
    }
    assert _chains(tmp_path, ledger) == {
        "r-1": {
            "at": "x",
            "steps": [
                {"specId": "001-lint", "title": "Lint", "state": "done"},
                {"specId": "002-test", "title": "002-test", "state": "missing"},
            ],
        }
    }
    rules = [
        {
            "id": "r-1",
            "enabled": True,
            "trigger": {"type": "schedule", "cron": "* * * * *"},
        },
        {
            "id": "r-2",
            "enabled": False,
            "trigger": {"type": "schedule", "cron": "* * * * *"},
        },
        {
            "id": "r-3",
            "enabled": True,
            "trigger": {"type": "schedule", "cron": "0 0 31 2 *"},
        },
        {"id": "r-4", "enabled": True, "trigger": {"type": "ci_failed"}},
    ]
    runs = _next_runs(rules)
    assert list(runs) == ["r-1"]
    assert datetime.fromisoformat(runs["r-1"]) > datetime.now().astimezone()


async def test_a_full_pass_asked_during_a_clock_pass_follows_it(monkeypatch):
    from shared_features.automations import scheduler

    order: list[str] = []
    release = asyncio.Event()

    async def fake(project_id, scope="all"):
        order.append(f"start {scope}")
        if scope == "schedule":
            await release.wait()
        order.append(f"end {scope}")
        return scheduler.Summary()

    monkeypatch.setattr(scheduler, "run_project", fake)
    automations = scheduler.AutomationScheduler()
    clock = automations.run("p-1", "schedule")
    assert automations.run("p-1", "schedule") is clock
    full = automations.run("p-1")
    assert automations.run("p-1", "schedule") is full
    await asyncio.sleep(0)
    release.set()
    await full
    assert order == ["start schedule", "end schedule", "start all", "end all"]
    assert automations._passes == {}


async def test_the_clock_loop_runs_the_scheduled_rules_and_logs_a_failure(
    monkeypatch, caplog
):
    from shared_features.automations import scheduler

    monkeypatch.setattr(scheduler, "CLOCK_INTERVAL_S", 0)
    monkeypatch.setattr(scheduler, "FIRST_PASS_DELAY_S", 3600)
    scopes: list[str] = []
    second = asyncio.Event()

    async def run_all(self, scope="all"):
        scopes.append(scope)
        if len(scopes) == 1:
            raise RuntimeError("the clock broke")
        second.set()

    monkeypatch.setattr(scheduler.AutomationScheduler, "run_all", run_all)
    automations = scheduler.AutomationScheduler()
    automations.start()
    await asyncio.wait_for(second.wait(), timeout=5)
    await automations.stop()
    assert set(scopes) == {"schedule"}
    assert (
        "Automations: a clock pass failed: RuntimeError('the clock broke')"
        in caplog.text
    )


def test_which_projects_a_scope_wants():
    from shared_features.automations.scheduler import _wanted

    schedule = {"enabled": True, "trigger": {"type": "schedule"}}
    issues = {"enabled": True, "trigger": {"type": "issue_labeled"}}
    assert _wanted([issues], "all") and not _wanted([issues], "schedule")
    assert _wanted([issues, schedule], "schedule")
    assert not _wanted(
        [{"enabled": False, "trigger": {"type": "schedule"}}], "schedule"
    )
    assert not _wanted([{"enabled": True, "trigger": "x"}, "x"], "schedule")
    assert not _wanted(None, "all")
