"""A server run at its edges: an agent that cannot be started, a Stop that
arrives while the run's environment is built, a run row the database refuses,
and an approval that cannot be carried over. The main paths are in
``test_run_manager_lifecycle.py`` and ``test_run_approval_carry.py``.
"""

from __future__ import annotations

import asyncio
import logging
from pathlib import Path

import pytest
from server.db.models import AgentRun
from server.services import run_manager as rm

from tests.backend.test_run_manager_lifecycle import (  # noqa: F401 - fixture
    _clean_settings,
    _fresh_db,
    _spec,
)


def _quiet(monkeypatch, manager: rm.RunManager, env=None) -> list[str]:
    """No real environment, command or notification: what each run told."""
    told: list[str] = []

    async def _env(*_a):
        return env() if env else {}

    async def _notify(*args):
        told.append(args[-1])

    monkeypatch.setattr(manager, "_build_env", _env)
    monkeypatch.setattr(manager, "_notify", _notify)
    monkeypatch.setattr(rm, "build_command", lambda *_a: ["agent"])
    monkeypatch.setattr(rm, "confine", lambda cmd, *_a: cmd)
    return told


async def _until_ended(manager: rm.RunManager, spec_id: str) -> None:
    for _ in range(200):
        if not manager.is_running(spec_id):
            return
        await asyncio.sleep(0.01)
    raise AssertionError("the run never ended")


async def test_an_agent_that_cannot_start_fails_its_run(monkeypatch, caplog) -> None:
    factory = await _fresh_db()
    project_id, spec = await _spec(factory)
    manager = rm.RunManager()
    _quiet(monkeypatch, manager)

    async def _refuse(*_a, **_k):
        raise OSError("no such agent")

    monkeypatch.setattr(rm.asyncio, "create_subprocess_exec", _refuse)

    with caplog.at_level(logging.ERROR, logger=rm.logger.name):
        run = await manager.start_run(spec, project_id, "/tmp/p", "build", "u1")
        await _until_ended(manager, spec.id)

    async with factory() as db:
        row = await db.get(AgentRun, run.id)
    assert row.status == "failed" and "no such agent" in row.error
    assert "crashed in the manager" in caplog.text
    assert run.id not in manager._active


async def test_a_stop_while_the_environment_is_built_ends_the_agent(
    monkeypatch,
) -> None:
    factory = await _fresh_db()
    project_id, spec = await _spec(factory)
    manager = rm.RunManager()
    started: list[str] = []

    def _stop_now() -> dict:
        # Stop arrives here: no process yet, so only the mark is left.
        manager._cancelled.update(manager._tracked)
        return {}

    told = _quiet(monkeypatch, manager, env=_stop_now)

    class _Agent:
        returncode = -15

        def terminate(self) -> None:
            started.append("terminated")

        async def communicate(self):
            return None, b""

    async def _spawn(*_a, **_k):
        return _Agent()

    monkeypatch.setattr(rm.asyncio, "create_subprocess_exec", _spawn)

    run = await manager.start_run(spec, project_id, "/tmp/p", "build", "u1")
    await _until_ended(manager, spec.id)

    async with factory() as db:
        row = await db.get(AgentRun, run.id)
    assert started == ["terminated"]
    assert row.status == "cancelled"
    assert told == ["running", "cancelled"]


async def test_a_run_row_the_database_refuses_leaves_the_card_free(
    monkeypatch,
) -> None:
    factory = await _fresh_db()
    project_id, spec = await _spec(factory)
    manager = rm.RunManager()

    def _refusing():
        raise OSError("database unavailable")

    monkeypatch.setattr(rm, "get_session_factory", lambda: _refusing)

    with pytest.raises(OSError, match="database unavailable"):
        await manager.start_run(spec, project_id, "/tmp/p", "build", "u1")

    assert not manager.is_running(spec.id)


def test_an_approval_that_cannot_be_carried_over_is_logged(monkeypatch, caplog) -> None:
    carried: list[Path] = []

    def _carry(spec_dir: Path) -> None:
        carried.append(spec_dir)
        raise OSError("plan locked")

    # Set as module attributes so the carry-over installed at import returns.
    monkeypatch.setattr(rm, "_carry_approval", _carry)
    with caplog.at_level(logging.WARNING, logger=rm.logger.name):
        rm.keep_approval(Path("/srv/p/.workpilot/specs/001-x"))

    assert carried == [Path("/srv/p/.workpilot/specs/001-x")]
    assert "Approval of 001-x not carried over: plan locked" in caplog.text


def test_without_a_carry_over_nothing_is_kept(monkeypatch, tmp_path) -> None:
    monkeypatch.setattr(rm, "_carry_approval", None)
    spec_dir = tmp_path / "001-x"

    rm.keep_approval(spec_dir)

    assert not spec_dir.exists()


async def test_a_status_for_a_run_gone_changes_nothing() -> None:
    from sqlalchemy import select

    factory = await _fresh_db()
    manager = rm.RunManager()

    await manager._set_run_status("no-such-run", "failed", error="boom")

    async with factory() as db:
        assert (await db.execute(select(AgentRun))).scalars().all() == []


async def test_a_registered_follower_runs_beside_the_run_and_stops_with_it(
    monkeypatch,
) -> None:
    factory = await _fresh_db()
    project_id, spec = await _spec(factory)
    manager = rm.RunManager()
    _quiet(monkeypatch, manager)
    seen: list[tuple[Path, str, str]] = []
    stopped: list[bool] = []

    async def _follow(root: Path, project: str, card: str) -> None:
        seen.append((root, project, card))
        try:
            await asyncio.sleep(3600)
        except asyncio.CancelledError:
            stopped.append(True)
            raise

    class _Agent:
        returncode = 0

        async def communicate(self):
            await asyncio.sleep(0.05)
            return None, b""

    async def _spawn(*_a, **_k):
        return _Agent()

    monkeypatch.setattr(rm.asyncio, "create_subprocess_exec", _spawn)
    rm.add_run_follower(_follow)
    rm.add_run_follower(_follow)  # once, however often it is added
    try:
        await manager.start_run(spec, project_id, "/tmp/p", "build", "u1")
        await _until_ended(manager, spec.id)
    finally:
        rm.remove_run_follower(_follow)
        rm.remove_run_follower(_follow)
    assert seen == [(Path("/tmp/p"), project_id, "001-x")]
    assert stopped == [True]
