"""Server automations: the rule a client sends, checked field by field.

`test_server_automations.py` saves rules through the routes; these are the
rules a client could send that the checks must refuse or complete, and the
stored rules that no longer read as rules.
"""

from __future__ import annotations

import pytest
from shared_features.automations.rules import (
    DEFAULT_DAILY_CAP,
    RuleError,
    new_rule_id,
    parse_rule,
    parse_stored_rule,
)

SCHEDULE = {
    "type": "schedule",
    "time": "08:30",
    "days": [1, 1, 3],
    "title": "Weekly dependency check",
    "prompt": "Check the lockfile.",
}


def _rule(trigger: dict, **fields) -> dict:
    return {"name": "Rule", "trigger": trigger, **fields}


@pytest.mark.parametrize(
    ("trigger", "expected"),
    [
        ({"type": "ci_failed", "branch": "release/2.4"}, {"branch": "release/2.4"}),
        ({"type": "pr_opened", "base": "develop"}, {"base": "develop"}),
        (SCHEDULE, {"days": [1, 3], "title": "Weekly dependency check"}),
    ],
)
def test_a_trigger_keeps_what_it_names(trigger: dict, expected: dict) -> None:
    parsed = parse_rule(_rule(trigger))["trigger"]
    for key, value in expected.items():
        assert parsed[key] == value


@pytest.mark.parametrize(
    ("trigger", "message"),
    [
        ("not an object", "needs a trigger"),
        ({**SCHEDULE, "title": " \n "}, "needs a card title"),
        ({**SCHEDULE, "prompt": 42}, "needs a description"),
        ({**SCHEDULE, "prompt": "   "}, "needs a description"),
        (
            {"type": "prod_incident", "org": "Acme Inc", "project": "api"},
            "organisation is not a slug",
        ),
    ],
)
def test_a_trigger_that_says_too_little_is_refused(trigger, message: str) -> None:
    with pytest.raises(RuleError, match=message):
        parse_rule(_rule(trigger))


@pytest.mark.parametrize(
    ("engine", "message"),
    [
        ("claude", "must be an object"),
        ({"provider": "claude", "model": "", "effort": "low"}, "no valid model"),
    ],
)
def test_an_engine_that_names_no_model_is_refused(engine, message: str) -> None:
    with pytest.raises(RuleError, match=message):
        parse_rule(_rule({"type": "ci_failed"}, engine=engine))


def test_a_cap_left_empty_is_the_default() -> None:
    rule = parse_rule(_rule({"type": "ci_failed"}, dailyCap=None))
    assert rule["dailyCap"] == DEFAULT_DAILY_CAP


@pytest.mark.parametrize(
    "stored",
    [
        "not a rule",
        {"id": "bad", "createdAt": "2026-11-01T00:00:00Z"},
        {"id": new_rule_id(), "createdAt": 1700000000},
        {"id": new_rule_id(), "createdAt": "last week"},
        # The right identity, a rule that no longer passes the checks.
        {"id": new_rule_id(), "createdAt": "2026-11-01T00:00:00Z", "name": ""},
    ],
)
def test_a_stored_rule_that_does_not_read_is_dropped(stored) -> None:
    assert parse_stored_rule(stored) is None


def test_a_stored_rule_keeps_its_identity() -> None:
    rule_id = new_rule_id()
    stored = {
        **_rule({"type": "ci_failed"}),
        "id": rule_id,
        "createdAt": "2026-11-01T00:00:00Z",
    }
    parsed = parse_stored_rule(stored)
    assert (parsed["id"], parsed["createdAt"]) == (rule_id, "2026-11-01T00:00:00Z")
