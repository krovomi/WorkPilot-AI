"""The opt-in wiring stays out of the way when what it reads fails."""

from __future__ import annotations

import importlib
from pathlib import Path

import pytest
from agents import feature_wiring
from agents.feature_wiring import COGNITIVE_CONTEXT_ENV_VAR, maybe_optimize_context


@pytest.mark.parametrize("error", [OSError("locked"), ValueError("bad json")])
def test_an_unreadable_phase_provider_falls_back_to_claude(
    tmp_path: Path, monkeypatch, error
):
    def unreadable(spec_dir, phase=None):
        raise error

    monkeypatch.setattr(
        importlib.import_module("phase_config"), "get_phase_provider", unreadable
    )

    assert feature_wiring.task_provider(tmp_path, "coding") == "anthropic"


def test_an_optimizer_that_refuses_the_budget_packs_nothing(
    tmp_path: Path, monkeypatch
):
    monkeypatch.setenv(COGNITIVE_CONTEXT_ENV_VAR, "1")
    (tmp_path / "Cart.cs").write_text("public class Cart { }\n", encoding="utf-8")

    packed = maybe_optimize_context(
        prompt="cart", candidate_files=["Cart.cs"], project_dir=tmp_path, token_budget=0
    )

    assert packed is None


def test_a_domain_bundle_that_cannot_be_built_adds_nothing(tmp_path: Path, monkeypatch):
    import json

    import domain_agents

    spec = tmp_path / "001-ledger"
    spec.mkdir()
    (spec / "requirements.json").write_text(
        json.dumps({"domain": "fintech"}), encoding="utf-8"
    )

    def broken(self, **_kwargs):
        raise KeyError("fintech/coder")

    monkeypatch.setattr(domain_agents.DomainAgentFactory, "build", broken)

    assert feature_wiring.load_domain_addendum(spec, role="coder") == ""
