"""A card's spec model for another provider is resolved in that provider's names."""

from __future__ import annotations

import json
from pathlib import Path

from phase_config import _resolve_provider_model
from spec.pipeline.live_engine import pending_change


def test_a_model_of_another_provider_is_resolved_by_that_provider(
    tmp_path: Path, monkeypatch
):
    monkeypatch.setenv("SELECTED_LLM_PROVIDER", "openai")
    (tmp_path / "task_metadata.json").write_text(
        json.dumps({"provider": "openai", "phaseModels": {"spec": "gpt-5.5"}}),
        encoding="utf-8",
    )

    change = pending_change(tmp_path, "gpt-4.1", None)

    assert change is not None
    assert change.model == _resolve_provider_model("gpt-5.5", "openai") == "gpt-5.5"
