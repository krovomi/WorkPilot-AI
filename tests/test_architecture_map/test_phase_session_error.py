"""A mapping session that died says so in the phase's outcome.

The authoring loop reads the model file, not the reply: a session that ended
in an error reads to it as "wrote no model". The phase keeps the session's
error so the outcome can say why the delta failed.
"""

from __future__ import annotations

import asyncio
from pathlib import Path

from architecture_visualizer.archify import delta as delta_module
from architecture_visualizer.archify import task_delta

from tests.test_architecture_map.test_task_delta import (
    architecture_map_phase,
    phase_context,
)


def test_a_failed_delta_names_the_session_error(tmp_path: Path, monkeypatch):
    import verify.phase as verify_phase
    from workflows.architecture_map_phase import run_architecture_map_phase

    def make_agent_runner(*_a, **_kw):
        async def runner(agent_type, prompt):
            return "error", "the provider refused the session: quota reached"

        return runner

    async def run_task_delta(project_dir, spec_dir, *, session, **_kw):
        await session("write the head model")
        return delta_module.DeltaStatus(
            status=delta_module.STATUS_FAILED, reason="no head model written"
        )

    monkeypatch.setattr(verify_phase, "make_agent_runner", make_agent_runner)
    monkeypatch.setattr(task_delta, "run_task_delta", run_task_delta)
    ctx = phase_context(tmp_path, changed_files=["src/api/routes.py"])
    resolved = architecture_map_phase(changed_files=ctx.changed_files)

    outcome = asyncio.run(run_architecture_map_phase(resolved, ctx))

    assert outcome.succeeded is False
    assert outcome.detail == (
        "no head model written (session error: "
        "the provider refused the session: quota reached)"
    )
