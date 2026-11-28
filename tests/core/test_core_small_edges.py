"""Small fallbacks of core: the debugger wiring and the gateway effort."""

from __future__ import annotations

import importlib
from pathlib import Path

import core.llm_optimization as llm_optimization
from core.client import _debugger_hooks


def test_a_debugger_that_cannot_be_wired_leaves_the_session_without_its_hook(
    tmp_path: Path, monkeypatch
):
    def broken(session_id):
        raise RuntimeError("no breakpoints store")

    monkeypatch.setattr(
        importlib.import_module("agents.debugger"),
        "make_persistent_debugger_hook",
        broken,
    )

    assert _debugger_hooks(tmp_path, tmp_path / "001-spec", "coder") == []


def test_a_level_with_no_gateway_effort_sends_no_effort(monkeypatch):
    monkeypatch.setattr(
        llm_optimization, "_thinking_level_from_budget", lambda _b: "none"
    )

    assert llm_optimization.gateway_effort_params("openrouter", 4096) is None
