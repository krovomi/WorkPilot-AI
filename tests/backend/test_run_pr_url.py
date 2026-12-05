"""A server ``pr`` run tells who listens the address of the PR it created.

The run's output goes nowhere: it writes its result to a file of its scratch
directory (``--pr-result-file``), and the manager hands the address, with the
run's starter, to its run-ended listeners (the Jira write-back among them).
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pytest

from tests.backend.test_run_approval_carry import (  # noqa: F401  (fixture)
    _clean_settings,
    _spec,
)

_PR = "https://github.com/acme/shop/pull/9"


class _Pr:
    """The agent process of a ``pr`` run: it writes its result file."""

    def __init__(self, result: Path | None, code: int) -> None:
        self._result = result
        self.returncode = code

    async def communicate(self):
        if self._result is not None:
            self._result.write_text(
                json.dumps({"success": True, "pr_url": _PR}), encoding="utf-8"
            )
        return None, b""


async def _ended(monkeypatch, tmp_path, phase: str, code: int = 0):
    from server.services import run_manager as rm

    clone = tmp_path / "clone"
    clone.mkdir(parents=True)
    project_id, spec = await _spec(clone)
    manager = rm.RunManager()
    scratch: list[Path] = []
    heard: list[rm.RunEnded] = []

    async def _env(*_a):
        return {}

    async def _notify(*_a):
        return None

    def _command(*args, **_k):
        scratch.append(args[4])
        return ["agent"]

    async def _spawn(*_a, **_k):
        result = scratch[0] / rm.PR_RESULT_FILE if phase == "pr" else None
        return _Pr(result, code)

    monkeypatch.setattr(manager, "_build_env", _env)
    monkeypatch.setattr(manager, "_notify", _notify)
    monkeypatch.setattr(rm, "build_command", _command)
    monkeypatch.setattr(rm, "confine", lambda cmd, *_a: cmd)
    monkeypatch.setattr(rm.asyncio, "create_subprocess_exec", _spawn)
    monkeypatch.setattr(rm, "_run_ended", [heard.append])

    await manager.start_run(spec, project_id, str(clone), phase, "u1")
    for _ in range(200):
        if not manager.is_running(spec.id):
            break
        await asyncio.sleep(0.01)
    assert not manager.is_running(spec.id), "the run never ended"
    assert len(heard) == 1
    return project_id, heard[0]


@pytest.mark.asyncio
async def test_a_pr_run_hands_its_pr_and_starter_to_the_listeners(
    monkeypatch, tmp_path
):
    project_id, event = await _ended(monkeypatch, tmp_path, "pr")
    assert (event.project_id, event.spec_name, event.phase) == (
        project_id,
        "001-x",
        "pr",
    )
    assert (event.status, event.user_id, event.pr_url) == ("succeeded", "u1", _PR)


@pytest.mark.asyncio
async def test_a_failed_pr_run_hands_no_address(monkeypatch, tmp_path):
    _, failed = await _ended(monkeypatch, tmp_path, "pr", code=1)
    assert (failed.status, failed.pr_url) == ("failed", "")


@pytest.mark.asyncio
async def test_another_phase_hands_its_starter_and_no_address(monkeypatch, tmp_path):
    _, build = await _ended(monkeypatch, tmp_path, "build")
    assert (build.status, build.user_id, build.pr_url) == ("succeeded", "u1", "")
