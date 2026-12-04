"""The model router's less common answers, and its two HTTP routes.

`test_router.py` routes the usual tasks; here are a brainstorm and a
documentation task, a refactor too large for the middle tier, a chain of
providers with no price nobody made available, a policy without a balanced
fallback, and the routes' answers to a good request, a bad tier and a router
that fails.
"""

from __future__ import annotations

import pytest
from fastapi import HTTPException
from model_router import (
    ModelRouter,
    QualityTier,
    RoutingPolicy,
    TaskClass,
    api,
    classify_task,
)
from model_router.router import _default_tier


def test_a_brainstorm_and_a_readme_have_their_own_class() -> None:
    assert classify_task("Brainstorm names for the app") == TaskClass.IDEATION
    assert classify_task("Write the README of the CLI") == TaskClass.DOCUMENTATION


@pytest.mark.parametrize(
    ("task", "chars", "tier"),
    [
        (TaskClass.MULTI_FILE, 60_000, QualityTier.PREMIUM),
        (TaskClass.MULTI_FILE, 9_000, QualityTier.BALANCED),
        (TaskClass.IDEATION, 100, QualityTier.BALANCED),
    ],
)
def test_the_default_tier_follows_the_size_of_the_work(task, chars, tier) -> None:
    assert _default_tier(task, chars) == tier


def _local_only(balanced: list[tuple[str, str]]) -> RoutingPolicy:
    local = [("ollama", "qwen3-coder")]
    return RoutingPolicy(
        budget=dict.fromkeys(TaskClass, local),
        balanced=dict.fromkeys(TaskClass, balanced),
        premium=dict.fromkeys(TaskClass, local),
    )


def test_unpriced_providers_nobody_made_available_fall_back_to_balanced() -> None:
    router = ModelRouter(policy=_local_only([("ollama", "llama4")]))
    choice = router.route("fix typo in the footer")
    assert (choice.provider, choice.model) == ("ollama", "llama4")
    assert (choice.reason_code, choice.tier) == ("fallback", QualityTier.BALANCED)
    assert choice.estimated_cost_usd == 0.0


def test_a_policy_without_a_balanced_fallback_is_a_configuration_error() -> None:
    router = ModelRouter(policy=_local_only([]))
    with pytest.raises(RuntimeError, match="no balanced fallback"):
        router.route("fix typo in the footer")


def test_the_route_answers_a_choice_and_the_compare_one_per_tier() -> None:
    request = api.RouteRequest(prompt="fix typo in README", tier="BUDGET")
    answer = api.route(request)
    assert answer["success"] is True
    assert answer["choice"]["tier"] == "budget"

    compared = api.compare(api.RouteRequest(prompt="fix typo in README"))
    assert compared["success"] is True
    assert set(compared["by_tier"]) == {"budget", "balanced", "premium"}
    assert api._resolve_tier(None) is None


def test_the_route_refuses_an_unknown_tier() -> None:
    with pytest.raises(HTTPException) as refused:
        api.route(api.RouteRequest(prompt="x", tier="gold"))
    assert (refused.value.status_code, refused.value.detail) == (
        400,
        "Invalid tier: gold",
    )


def test_a_router_that_fails_is_an_answer_not_a_crash(monkeypatch) -> None:
    class Broken:
        def __init__(self, available=None):
            raise RuntimeError("catalog unreadable at /secret/path")

    monkeypatch.setattr(api, "ModelRouter", Broken)
    request = api.RouteRequest(prompt="x")
    for answer in (api.route(request), api.compare(request)):
        assert answer["success"] is False
        assert "/secret/path" not in answer["error"]
