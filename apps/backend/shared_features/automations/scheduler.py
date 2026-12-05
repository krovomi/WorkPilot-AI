"""Runs every server project's rules every five minutes, in the server
process, whether or not anyone has the app open; and every minute its
scheduled rules alone, which cost a look at the clock and the board, so a
scheduled card is on time and a chain moves on soon after its card is done.

The loop starts with the API (the automations router's lifespan, merged into
the app's when the router is mounted) and only on a server: in local mode the
desktop app runs its own projects' rules (``main/automations/scheduler.ts``)
and skips the server's. One pass per project at a time: a pass asked for
while one runs (the panel's *Run now*, the next tick) joins it, or follows it
when it reads more than the running one.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import datetime
from typing import Any

from server.db.engine import get_session_factory
from server.db.models import Organization, Project, ProjectAutomation
from sqlalchemy import select

from .live import ServerDeps
from .run import Summary, run_rules
from .store import keep_rules, load, project_lock, save

logger = logging.getLogger(__name__)

PASS_INTERVAL_S = 5 * 60
CLOCK_INTERVAL_S = 60
FIRST_PASS_DELAY_S = 30


def _wanted(rules: Any, scope: str) -> bool:
    return any(
        isinstance(rule, dict)
        and rule.get("enabled")
        and (scope == "all" or _type(rule) == "schedule")
        for rule in rules or []
    )


def _type(rule: dict[str, Any]) -> Any:
    trigger = rule.get("trigger")
    return trigger.get("type") if isinstance(trigger, dict) else None


async def run_project(project_id: str, scope: str = "all") -> Summary:
    """One pass over a project's rules; the ledger written at the end."""
    factory = get_session_factory()
    async with factory() as db:
        project = await db.get(Project, project_id)
        if project is None:
            return Summary()
        automations = await load(db, project_id)
        if not _wanted(automations.rules, scope):
            return Summary()
        deps = ServerDeps(db, project, automations.owners, datetime.now().astimezone())
        summary = await run_rules(automations.rules, automations.ledger, deps, scope)
    async with project_lock(project_id), factory() as db:
        # A rule deleted during the pass takes its history with it.
        current = await load(db, project_id)
        keep_rules(automations.ledger, {rule["id"] for rule in current.rules})
        current.ledger = automations.ledger
        await save(db, current, rules=False)
    return summary


class AutomationScheduler:
    def __init__(self) -> None:
        self._passes: dict[str, tuple[str, asyncio.Task[Summary]]] = {}
        self._loop: asyncio.Task[None] | None = None
        self._clock: asyncio.Task[None] | None = None

    def run(self, project_id: str, scope: str = "all") -> asyncio.Task[Summary]:
        """The project's pass. One already running is joined when it reads at
        least what is asked; otherwise the new one follows it, never beside it:
        two passes would each write the whole ledger."""
        running = self._passes.get(project_id)
        before: asyncio.Task[Summary] | None = None
        if running is not None and not running[1].done():
            if running[0] == "all" or scope == "schedule":
                return running[1]
            before = running[1]

        async def after_previous() -> Summary:
            if before is not None:
                await asyncio.gather(before, return_exceptions=True)
            return await run_project(project_id, scope)

        task = asyncio.get_running_loop().create_task(after_previous())
        self._passes[project_id] = (scope, task)

        def forget(_: asyncio.Task[Summary]) -> None:
            current = self._passes.get(project_id)
            if current is not None and current[1] is task:
                del self._passes[project_id]

        task.add_done_callback(forget)
        return task

    async def run_all(self, scope: str = "all") -> None:
        async with get_session_factory()() as db:
            rows = await db.execute(
                select(ProjectAutomation.project_id, ProjectAutomation.rules)
                .join(Project, Project.id == ProjectAutomation.project_id)
                .join(Organization, Organization.id == Project.org_id)
                .where(Organization.is_active.is_(True))
            )
            project_ids = [
                project_id for project_id, rules in rows if _wanted(rules, scope)
            ]
        for project_id in project_ids:
            # One project's failure is that project's: it is logged, the
            # others still run.
            (result,) = await asyncio.gather(
                self.run(project_id, scope), return_exceptions=True
            )
            if isinstance(result, BaseException) and not isinstance(
                result, asyncio.CancelledError
            ):
                logger.error(
                    "Automations: the pass of project %s failed: %r", project_id, result
                )

    async def _forever(self) -> None:
        await asyncio.sleep(FIRST_PASS_DELAY_S)
        while True:
            (result,) = await asyncio.gather(self.run_all(), return_exceptions=True)
            if isinstance(result, BaseException):
                logger.error("Automations: a pass failed: %r", result)
            await asyncio.sleep(PASS_INTERVAL_S)

    async def _every_minute(self) -> None:
        while True:
            await asyncio.sleep(CLOCK_INTERVAL_S)
            (result,) = await asyncio.gather(
                self.run_all("schedule"), return_exceptions=True
            )
            if isinstance(result, BaseException):
                logger.error("Automations: a clock pass failed: %r", result)

    def start(self) -> None:
        loop = asyncio.get_running_loop()
        if self._loop is None or self._loop.done():
            self._loop = loop.create_task(self._forever())
        if self._clock is None or self._clock.done():
            self._clock = loop.create_task(self._every_minute())

    async def stop(self) -> None:
        tasks = [
            t
            for t in (self._loop, self._clock, *(p[1] for p in self._passes.values()))
            if t is not None
        ]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        self._loop = None
        self._clock = None


_scheduler: AutomationScheduler | None = None


def get_scheduler() -> AutomationScheduler:
    global _scheduler
    if _scheduler is None:
        _scheduler = AutomationScheduler()
    return _scheduler


@asynccontextmanager
async def lifespan(_app: Any) -> AsyncIterator[None]:
    """Start the loop with a server's API, stop it with it; nothing locally."""
    from server.config import get_settings

    if not get_settings().server_mode:
        yield
        return
    scheduler = get_scheduler()
    scheduler.start()
    try:
        yield
    finally:
        await scheduler.stop()
