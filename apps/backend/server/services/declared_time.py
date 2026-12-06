"""Time a person declared on a finished card (the time ranges' human source).

A member may say, once a card is done, how long a person spent on it: a
bracket (``1-2h``…) and whether an AI helped, kept in the card's
``task_metadata.json`` as ``declaredTime``, **without any author**, and read
only in aggregate by the time-range engine (at least 5 cards,
``docs/architecture/task-time-ranges.md``). An organization turns it on
(``usage_settings.declared_time``, off by default) once its members are told.

Turning it off erases what was declared on every card of the organization's
projects: nothing kept that the members were told would stop.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
from pathlib import Path

from server.db.models import Project
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

logger = logging.getLogger(__name__)

KEY = "declaredTime"
METADATA = "task_metadata.json"


def _metadata_files(server_path: str) -> list[Path]:
    """Each card's metadata in the clone: its spec folder, and the copy in its
    build workspace. Links are not followed: a file reached through one is not
    the board's."""
    root = Path(server_path) / ".workpilot"
    folders = [root / "specs"]
    workspaces = root / "worktrees" / "tasks"
    if workspaces.is_dir() and not workspaces.is_symlink():
        folders += [
            workspace / ".workpilot" / "specs"
            for workspace in workspaces.iterdir()
            if workspace.is_dir() and not workspace.is_symlink()
        ]
    found: list[Path] = []
    for folder in folders:
        if not folder.is_dir() or folder.is_symlink():
            continue
        for card in folder.iterdir():
            path = card / METADATA
            if (
                card.is_dir()
                and not card.is_symlink()
                and path.is_file()
                and not path.is_symlink()
            ):
                found.append(path)
    return found


def _erase_in(server_path: str) -> int:
    erased = 0
    for path in _metadata_files(server_path):
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(data, dict) or KEY not in data:
            continue
        del data[KEY]
        temp = path.with_name(f"{METADATA}.{os.getpid()}.tmp")
        try:
            temp.write_text(
                json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8"
            )
            os.replace(temp, path)
        except OSError:
            logger.warning("declared time: could not rewrite a card of %s", server_path)
            temp.unlink(missing_ok=True)
            continue
        erased += 1
    return erased


async def erase(db: AsyncSession, org_id: str) -> int:
    """Remove every declared time from the organization's cards; how many."""
    paths = (
        await db.scalars(select(Project.server_path).where(Project.org_id == org_id))
    ).all()
    erased = 0
    for server_path in paths:
        erased += await asyncio.to_thread(_erase_in, server_path)
    return erased
