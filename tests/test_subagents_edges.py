"""The subagent roster in the cases the registry and coverage tests skip.

A test runner with no stack or no base to specialise, a specialisation the SDK
refuses, a provider whose capabilities cannot be read, a machine without the
SDK (the caller's own agents still go through, the phase and PR rosters are
empty), the pre-registry entry point, and mobile detection that fails.
"""

from __future__ import annotations

import logging
from types import SimpleNamespace

import pytest
import subagents
from subagents import mobile, phases, pr_review
from subagents.languages import LanguageOverlay

PYTHON = LanguageOverlay("python", test_commands=["pytest -q"], notes="use the venv")


def test_nothing_to_specialise_returns_the_base() -> None:
    base = SimpleNamespace(description="d", prompt="p", tools=[])
    assert subagents._specialise_test_runner(base, []) is base
    assert subagents._specialise_test_runner(None, [PYTHON]) is None


@pytest.mark.skipif(not phases.sdk_available(), reason="claude_agent_sdk not installed")
def test_a_specialisation_the_sdk_refuses_keeps_the_generic_prompt(
    monkeypatch, caplog
) -> None:
    import claude_agent_sdk

    def refuse(**_kwargs):
        raise TypeError("unexpected keyword 'model'")

    monkeypatch.setattr(claude_agent_sdk, "AgentDefinition", refuse)
    base = SimpleNamespace(description="d", prompt="p", tools=[], model=None)
    with caplog.at_level(logging.WARNING):
        assert subagents._specialise_test_runner(base, [PYTHON]) is base
    assert "could not specialise test-runner" in caplog.text


def test_a_provider_whose_capabilities_cannot_be_read_keeps_its_roster(
    tmp_path, monkeypatch
) -> None:
    from skills_registry import providers

    def broken(_provider):
        raise KeyError("unknown provider")

    monkeypatch.setattr(providers, "get_provider_capabilities", broken)
    mine = {"helper": object()}
    roster = subagents.resolve("coder", tmp_path, user_agents=mine, provider="x")
    assert roster is not None and roster["helper"] is mine["helper"]


def test_without_the_sdk_only_the_callers_agents_remain(tmp_path, monkeypatch):
    monkeypatch.setattr(phases, "_SDK_AVAILABLE", False)
    mine = {"helper": object()}
    assert subagents.resolve("coder", tmp_path, user_agents=mine) == mine
    assert subagents.resolve("coder", tmp_path) is None
    assert phases.phase_defaults("coder") == {}
    assert pr_review.pr_review_agents(lambda _name: "", lambda _wd, p: p) == {}


def test_the_pre_registry_entry_point_is_resolve(tmp_path) -> None:
    mine = {"helper": object()}
    assert subagents.merge_with_user_agents(mine, "coder", tmp_path) == (
        subagents.resolve("coder", tmp_path, user_agents=mine)
    )


def test_mobile_detection_that_fails_is_no_overlay(tmp_path, monkeypatch) -> None:
    import mobile as mobile_stack

    def broken(_project_dir):
        raise RuntimeError("pubspec unreadable")

    monkeypatch.setattr(mobile_stack, "detect_stack", broken)
    assert mobile.overlay_for(tmp_path) is None
