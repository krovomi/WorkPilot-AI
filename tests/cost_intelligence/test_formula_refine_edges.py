"""The AI refinement call: structured or free-text answers, failures, and a caller already in a loop."""

from __future__ import annotations

import asyncio

from cost_intelligence.formula_refine import (
    _loose_json,
    _parse_assessments,
    refine_formulas_sync,
)

CANDIDATES = [
    {
        "key": "anthropic::opus::high",
        "provider": "anthropic",
        "model": "opus",
        "effort": "high",
    }
]
ANSWER = '{"assessments": [{"key": "anthropic::opus::high", "success_probability": 80, "reason": "ok"}]}'


class TextBlock:
    def __init__(self, text):
        self.text = text


class AssistantMessage:
    def __init__(self, *blocks):
        self.content = list(blocks)


class ResultMessage:
    structured_output = None


class _Client:
    def __init__(self, messages, fail=None):
        self.messages, self.fail = messages, fail

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def query(self, prompt):
        if self.fail:
            raise self.fail

    async def receive_response(self):
        for message in self.messages:
            yield message


def _factory(client):
    return lambda **kwargs: client


def test_a_free_text_answer_is_read_for_its_json():
    client = _Client(
        [AssistantMessage(TextBlock("Here: " + ANSWER), object()), ResultMessage()]
    )
    (refined,) = refine_formulas_sync(
        "Add a cart", CANDIDATES, client_factory=_factory(client)
    )
    assert (refined.key, refined.success_probability) == ("anthropic::opus::high", 0.8)


def test_a_client_that_cannot_start_or_fails_gives_nothing():
    def no_client(**kwargs):
        raise RuntimeError("no token")

    assert refine_formulas_sync("x", CANDIDATES, client_factory=no_client) == []
    failing = _Client([], fail=ConnectionError("down"))
    assert refine_formulas_sync("x", CANDIDATES, client_factory=_factory(failing)) == []


def test_a_caller_already_in_an_event_loop_is_served_on_a_thread():
    async def caller():
        client = _Client([AssistantMessage(TextBlock(ANSWER))])
        return refine_formulas_sync("x", CANDIDATES, client_factory=_factory(client))

    assert [r.key for r in asyncio.run(caller())] == ["anthropic::opus::high"]


def test_broken_json_and_items_that_are_not_records_are_dropped():
    assert _loose_json("{not json}") is None
    assert _parse_assessments({"assessments": ["odd"]}, {"k"}) == []
