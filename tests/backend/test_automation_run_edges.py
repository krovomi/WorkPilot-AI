"""Server automations: one pass when creating, reviewing or starting fails.

The pass is the desktop's (`run.ts`). A review or a card that cannot be made
is not remembered, so the next pass tries again; a card that cannot start
is remembered as created, with why; yesterday's count goes.
"""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from typing import Any

from shared_features.automations.run import run_rules
from shared_features.automations.sources import Event, SourceError, SourceResult

NOW = datetime(2026, 11, 3, 9, 0, tzinfo=UTC)


class Deps:
    def __init__(self, events: list[Event], **failures: Exception) -> None:
        self.events = events
        self.failures = failures
        self.created: list[str] = []

    def now(self) -> datetime:
        return NOW

    async def read_source(self, rule, ledger) -> SourceResult:
        return SourceResult(events=self.events)

    async def create_card(
        self, rule, event: Event, link: dict[str, Any] | None = None
    ) -> str:
        if "create" in self.failures:
            raise self.failures["create"]
        self.created.append(event.key)
        return f"00{len(self.created)}-card"

    async def start_card(self, rule, card_id: str) -> None:
        if "start" in self.failures:
            raise self.failures["start"]

    def is_card_open(self, card_id: str) -> bool:
        return False

    def issue_numbers_on_board(self, forge: str) -> set[int]:
        return set()

    def has_pr_review(self, rule, number: int) -> bool:
        return False

    async def start_pr_review(self, rule, number: int) -> None:
        if "review" in self.failures:
            raise self.failures["review"]


def _ledger(**created: Any) -> dict[str, Any]:
    return {
        "statuses": {},
        "created": created,
        "seen": {},
        "activity": [],
        "openCi": {},
    }


def _rule(trigger: str = "issue_labeled", **fields) -> dict[str, Any]:
    return {
        "id": "r-000000000001",
        "name": "Bugs",
        "enabled": True,
        "trigger": {"type": trigger},
        "dailyCap": 5,
        **fields,
    }


def test_no_enabled_rule_is_no_pass() -> None:
    ledger = _ledger()
    summary = asyncio.run(run_rules([{"enabled": False}], ledger, Deps([])))
    assert (summary.created, summary.errors) == (0, 0)
    assert ledger == _ledger()


def test_a_review_that_cannot_start_is_tried_again_next_pass() -> None:
    event = Event("github-pr:acme/shop#4", "PR #4", "PR #4", "", pr={"number": 4})
    ledger = _ledger()
    deps = Deps([event], review=SourceError("review_failed", "No token"))
    summary = asyncio.run(run_rules([_rule("pr_opened")], ledger, deps))
    assert (summary.reviews, summary.errors) == (0, 1)
    assert event.key not in ledger["seen"]
    assert ledger["statuses"]["r-000000000001"]["lastError"] == "review_failed"


def test_a_card_that_cannot_be_made_is_tried_again_and_yesterday_is_forgotten() -> None:
    event = Event("github-issue:acme/shop#7", "#7", "Crash", "text")
    ledger = _ledger(**{"r-000000000001": {"2026-11-02": 3}})
    deps = Deps([event], create=OSError("disk full"))
    summary = asyncio.run(run_rules([_rule()], ledger, deps))
    assert summary.errors == 1
    assert event.key not in ledger["seen"]
    assert ledger["created"]["r-000000000001"] == {}
    assert ledger["activity"][-1]["reason"] == "card_failed"


def test_a_card_that_cannot_start_is_kept_and_says_why() -> None:
    event = Event("github-issue:acme/shop#8", "#8", "Crash", "text")
    ledger = _ledger()
    deps = Deps([event], start=RuntimeError("no runner free"))
    summary = asyncio.run(run_rules([_rule(draft=False)], ledger, deps))
    assert summary.created == 1
    assert ledger["seen"][event.key]["outcome"] == "created"
    entry = ledger["activity"][-1]
    assert (entry["reason"], entry["detail"]) == ("not_started", "no runner free")
