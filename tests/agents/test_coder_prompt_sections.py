"""What the planner and a subtask prompt receive from the platform and the packed context."""

from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace

import agents.coder as coder
import pytest


async def _no_memory(*_args, **_kwargs) -> str:
    return ""


@pytest.fixture
def quiet(monkeypatch):
    """Every optional section empty, so the test names the one it adds."""
    monkeypatch.setattr(coder, "get_memory_context", _no_memory)
    for name in (
        "constitution_section",
        "docintel_section",
        "workflow_reports_section",
        "platform_section",
        "dotnet_section",
        "_docs_section",
        "uiux_section",
        "interrupted_subtask_directive",
    ):
        monkeypatch.setattr(coder, name, lambda *a, **k: "")
    monkeypatch.setattr(coder, "_coding_task_segments", lambda *a: [])
    return monkeypatch


def test_the_platform_rules_reach_the_planner(tmp_path: Path, quiet):
    quiet.setattr(coder, "generate_planner_prompt", lambda spec, project: "PLAN")
    quiet.setattr(
        coder,
        "platform_section",
        lambda project, spec, role="coder": f"WINDEV RULES for {role}",
    )

    prompt = asyncio.run(
        coder._planning_prompt(
            tmp_path,
            tmp_path,
            jev_classification=None,
            workflow_plan=None,
            effort_preamble=None,
            workflow_repo_root=tmp_path,
            planning_retry_context=None,
        )
    )

    assert prompt == "PLAN\n\nWINDEV RULES for planner"


def test_a_packed_file_context_is_inlined_for_a_reader_without_tools(
    tmp_path: Path, quiet
):
    quiet.setattr(coder, "load_implementation_plan", lambda spec: None)
    quiet.setattr(coder, "generate_subtask_prompt", lambda **kw: "SUBTASK")
    quiet.setattr(coder, "should_inline_file_context", lambda provider, budget: True)
    quiet.setattr(
        coder, "optimized_subtask_context", lambda project, subtask: "PACKED FILES"
    )

    prompt = asyncio.run(
        coder._coding_prompt(
            tmp_path,
            tmp_path,
            {"id": "1.1", "description": "Add a total"},
            subtask_id="1.1",
            attempt_count=0,
            recovery_manager=SimpleNamespace(),
            workflow_plan=None,
            effort_preamble=None,
            workflow_repo_root=tmp_path,
            phase_provider="ollama",
            current_phase="coding",
            phase_thinking_budget=None,
            retry=coder._RetryState(),
        )
    )

    assert prompt.endswith("SUBTASK\n\nPACKED FILES")
