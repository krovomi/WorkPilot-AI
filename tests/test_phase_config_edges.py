"""Which model and effort a phase runs, in the cases the other tests skip.

`test_phase_config*.py` cover the profiles a person picks; here a damaged
task file, the provider chosen in the UI, a Claude shorthand left on another
provider, an auto profile missing a phase, complexity routing for a phase's
model and its effort, a task-wide provider with no model, and a backend
installed without the routers or the budgets.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import phase_config
import pytest
from phase_config import (
    DEFAULT_PHASE_MODELS,
    DEFAULT_PHASE_THINKING,
    PROVIDER_DEFAULT_MODELS,
    get_phase_model,
    get_phase_provider,
    get_phase_thinking,
    is_engine_locked,
    load_task_metadata,
    resolve_model_id,
)


@pytest.fixture
def spec(tmp_path, monkeypatch) -> Path:
    for name in (
        "ANTHROPIC_DEFAULT_HAIKU_MODEL",
        "ANTHROPIC_DEFAULT_SONNET_MODEL",
        "ANTHROPIC_DEFAULT_OPUS_MODEL",
    ):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(
        "provider_selection.get_selected_provider", lambda: None, raising=True
    )
    spec_dir = tmp_path / "001-cart"
    spec_dir.mkdir()
    return spec_dir


def _metadata(spec: Path, data: dict) -> None:
    (spec / "task_metadata.json").write_text(json.dumps(data), encoding="utf-8")


def _complexity(spec: Path, tier: str) -> None:
    (spec / "complexity_assessment.json").write_text(
        json.dumps({"complexity": tier}), encoding="utf-8"
    )


def test_a_damaged_task_file_is_no_metadata(spec) -> None:
    (spec / "task_metadata.json").write_text("{ broken", encoding="utf-8")
    assert load_task_metadata(spec) is None


def test_the_provider_chosen_in_the_ui_is_the_last_resort(spec, monkeypatch):
    monkeypatch.setattr("provider_selection.get_selected_provider", lambda: "mistral")
    assert get_phase_provider(spec, phase="coding") == "mistral"


def test_a_claude_shorthand_left_on_another_provider_is_resolved() -> None:
    assert phase_config._resolve_provider_model("sonnet", "openai") == resolve_model_id(
        "sonnet"
    )


def test_an_auto_profile_missing_a_phase_runs_the_default_of_that_phase(spec):
    _metadata(spec, {"isAutoProfile": True, "phaseModels": {"spec": "opus"}})
    assert get_phase_model(spec, "coding") == resolve_model_id(
        DEFAULT_PHASE_MODELS["coding"]
    )


def test_no_task_folder_is_not_locked() -> None:
    assert is_engine_locked(None) is False


def test_complexity_routing_picks_the_model_and_effort_of_an_auto_task(spec):
    _metadata(spec, {"isAutoProfile": True})
    _complexity(spec, "complex")
    assert get_phase_model(spec, "planning") == resolve_model_id("opus")
    thinking = get_phase_thinking(spec, "planning")
    from scheduling.complexity_router import COMPLEXITY_THINKING_MAP

    assert thinking == COMPLEXITY_THINKING_MAP["complex"]["planning"]


def test_a_task_wide_provider_without_a_model_runs_its_default(spec) -> None:
    _metadata(spec, {"isAutoProfile": False, "provider": "openai"})
    _complexity(spec, "complex")  # ignored: the person chose the provider
    expected = PROVIDER_DEFAULT_MODELS["openai"]["coding"]
    assert get_phase_model(spec, "coding") == phase_config._resolve_provider_model(
        expected, "openai"
    )


def test_without_the_complexity_router_the_defaults_apply(spec, monkeypatch):
    _complexity(spec, "complex")
    monkeypatch.setitem(sys.modules, "scheduling.complexity_router", None)
    assert get_phase_model(spec, "planning") == resolve_model_id(
        DEFAULT_PHASE_MODELS["planning"]
    )
    assert get_phase_thinking(spec, "planning") == DEFAULT_PHASE_THINKING["planning"]


def test_without_the_budget_modules_the_model_is_not_stepped_down(
    spec, monkeypatch
) -> None:
    monkeypatch.setitem(sys.modules, "carbon_profiler.budget", None)
    assert get_phase_model(spec, "coding", cli_model="opus") == resolve_model_id("opus")
