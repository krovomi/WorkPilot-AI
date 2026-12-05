"""The arbiter: conflicts found per file, then settled by each strategy or escalated."""

from __future__ import annotations

import pytest
from consensus_arbiter.arbiter_engine import (
    AgentDomain,
    AgentOpinion,
    ArbiterEngine,
    Conflict,
    ConflictSeverity,
    ResolutionStrategy,
)

ESCALATED = "Escalated to human reviewer"


def _op(
    name: str, domain: AgentDomain, rec: str, confidence: float = 0.5, files=("a.py",)
) -> AgentOpinion:
    return AgentOpinion(name, domain, rec, confidence, affected_files=list(files))


def test_conflicts_are_different_advice_on_one_file_and_rated():
    opinions = [
        _op("sec", AgentDomain.SECURITY, "escape it", files=["a.py", "b.py"]),
        _op("perf", AgentDomain.PERFORMANCE, "cache it", files=["a.py"]),
        _op("qa", AgentDomain.QA, "escape it", files=["b.py"]),
        _op("ux", AgentDomain.UX, "x", 0.9, files=["c.py"]),
        _op("cost", AgentDomain.COST, "y", 0.9, files=["c.py"]),
        _op("ux2", AgentDomain.UX, "x", 0.6, files=["d.py"]),
        _op("cost2", AgentDomain.COST, "y", 0.6, files=["d.py"]),
        _op("ux3", AgentDomain.UX, "x", 0.2, files=["e.py"]),
        _op("cost3", AgentDomain.COST, "y", 0.2, files=["e.py"]),
    ]
    found = {
        c.topic.rsplit(" ", 1)[-1]: c.severity
        for c in ArbiterEngine().detect_conflicts(opinions)
    }
    assert found == {
        "a.py": ConflictSeverity.HIGH,
        "c.py": ConflictSeverity.HIGH,
        "d.py": ConflictSeverity.MEDIUM,
        "e.py": ConflictSeverity.LOW,
    }


def test_a_critical_conflict_and_an_empty_one_go_to_a_person():
    critical = Conflict(
        "security of a.py",
        [_op("s", AgentDomain.SECURITY, "x")],
        ConflictSeverity.CRITICAL,
    )
    result = ArbiterEngine().resolve([critical, Conflict("nobody spoke")])
    assert (result.resolved_count, result.escalated_count) == (0, 2)
    assert critical.resolution == ESCALATED and not result.all_resolved
    assert (
        result.consensus_summary
        == "security of a.py: escalated; nobody spoke: escalated"
    )


@pytest.mark.parametrize(
    "strategy",
    [
        ResolutionStrategy.HIGHEST_CONFIDENCE,
        ResolutionStrategy.MAJORITY_VOTE,
        ResolutionStrategy.WEIGHTED_MERGE,
    ],
)
def test_no_opinion_or_an_unknown_strategy_settles_nothing(strategy):
    conflict = Conflict("t")
    ArbiterEngine(default_strategy=strategy).resolve([conflict])
    assert conflict.resolved is False


def test_the_domain_that_owns_the_topic_wins():
    conflict = Conflict(
        "Database schema of a.py",
        [
            _op("perf", AgentDomain.PERFORMANCE, "denormalise", 0.9),
            _op("db", AgentDomain.DATABASE, "normalise", 0.7),
        ],
    )
    result = ArbiterEngine().resolve([conflict])
    assert (
        conflict.resolution == "normalise"
        and result.resolved_count == 1
        and result.all_resolved
    )
    assert conflict.strategy_used == ResolutionStrategy.DOMAIN_AUTHORITY


def test_the_most_confident_wins_only_by_a_clear_gap():
    engine = ArbiterEngine(
        default_strategy=ResolutionStrategy.HIGHEST_CONFIDENCE, escalation_threshold=0.3
    )
    clear = Conflict(
        "t",
        [_op("a", AgentDomain.QA, "keep", 0.9), _op("b", AgentDomain.UX, "drop", 0.4)],
    )
    close = Conflict(
        "t",
        [_op("a", AgentDomain.QA, "keep", 0.6), _op("b", AgentDomain.UX, "drop", 0.5)],
    )
    engine.resolve([clear, close])
    assert (clear.resolution, clear.strategy_used) == (
        "keep",
        ResolutionStrategy.HIGHEST_CONFIDENCE,
    )
    assert close.resolution == ESCALATED


def test_the_majority_wins_and_a_tie_is_escalated():
    engine = ArbiterEngine(default_strategy=ResolutionStrategy.MAJORITY_VOTE)
    won = Conflict(
        "t",
        [
            _op(n, AgentDomain.QA, r)
            for n, r in (("a", "keep"), ("b", "keep"), ("c", "drop"))
        ],
    )
    tied = Conflict(
        "t", [_op("a", AgentDomain.QA, "keep"), _op("b", AgentDomain.UX, "drop")]
    )
    engine.resolve([won, tied])
    assert (won.resolution, won.strategy_used) == (
        "keep",
        ResolutionStrategy.MAJORITY_VOTE,
    )
    assert tied.resolution == ESCALATED
