"""Server mode: a card's « Changements », live.

The files of the card's future pull request, read in its build workspace on
the server (``.workpilot/worktrees/tasks/<card>``) against the merge-base of
the project's main branch: commits, index and working tree in one diff, plus
the files git does not track yet, so what the agent is writing shows before
it commits. Paths, statuses and line counts only, the same shape as the
app's ``TaskChangesSnapshot`` (``shared/types/task-changes.ts``); one file's
patch is read when someone opens it.

While a run works on a card, :func:`follow_changes` (started by the run
manager beside the status follower) reads it every few seconds and pushes
each new list on the project channel (``card_changes``), so the app and the
phone follow the agent without asking. The routes serve the same read to a
client that opens the card, or whose stream dropped:

- ``GET /api/board/cards/{id}/changes/snapshot`` (``task.read``);
- ``GET /api/board/cards/{id}/changes/patch?file=`` (``task.read``), only
  for a file of the card's current list: the name is looked up in the list
  git gave, never opened as the client spelled it.

Git runs as everywhere the server reads a clone (``services/clone_git``): the
clone's settings checked first, hooks and file-system monitor off, no
external diff program, an argument list and never a shell. An untracked file
is counted only when it is a regular file inside the workspace.

Personal data: none. Repository paths and line counts, the ones the board's
members already read in the review; nothing about a person.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import stat
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from fastapi import Depends, HTTPException, Query
from server.authz.scope import ProjectScope, resolve_project_scope
from server.db.engine import get_db, get_session_factory
from server.db.models import Project
from server.services.events import emit_board_event
from shared_board.cards import _card_or_404
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

logger = logging.getLogger(__name__)

#: The event pushed on the project channel when a card's list changes.
EVENT = "card_changes"
#: Most files a list keeps (as the app's ``MAX_TASK_CHANGE_FILES``).
MAX_FILES = 1000
#: Longest event sent with its files; a longer list goes without them, and
#: the clients read the route (their stream messages stop at 64 000).
MAX_EVENT_BYTES = 48_000
#: How often a working card is read.
POLL_S = 3.0
#: Untracked files above this size are listed without a line count.
MAX_COUNTED_BYTES = 512 * 1024
#: Untracked files counted per read; the others are listed at 0.
MAX_COUNTED_FILES = 300
#: Longest patch served for one file.
MAX_PATCH = 200_000
#: Longest path asked for.
MAX_PATH = 4096
_GIT_TIMEOUT = 20
_REFUSED = "This project's clone has git settings the server does not read"
_BRANCH = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9._/-]{0,199}$")
_BUILD_DIRS = frozenset({"bin", "obj"})
# No external diff program nor text conversion: the diff is git's own.
_PLAIN = ("diff", "--no-ext-diff", "--no-textconv")
#: What one read may raise besides what it reports in ``error``.
_READ_ERRORS = (OSError, RuntimeError, ValueError, UnicodeError)


def _normalize(path: str) -> str:
    path = path.replace("\\", "/")
    return path[2:] if path.startswith("./") else path


def _hidden(path: str, discarded: frozenset[str]) -> bool:
    """WorkPilot's own files, build outputs and what the review discarded."""
    if path == ".workpilot" or path.startswith((".workpilot/", ".workpilot-")):
        return True
    if any(part.lower() in _BUILD_DIRS for part in path.split("/")[:-1]):
        return True
    return path in discarded


def parse_numstat(output: str) -> list[dict[str, Any]]:
    """``git diff --numstat -z -M``: "adds\\tdels\\tpath\\0", or for a rename
    "adds\\tdels\\t\\0old\\0new\\0"; a binary file counts "-\\t-"."""
    parts = output.split("\0")
    records: list[dict[str, Any]] = []
    i = 0
    while i < len(parts):
        head = parts[i]
        i += 1
        match = re.match(r"^(-|\d+)\t(-|\d+)\t(.*)$", head, re.S) if head else None
        if not match:
            continue
        binary = match[1] == "-" and match[2] == "-"
        record: dict[str, Any] = {
            "additions": 0 if binary else int(match[1]),
            "deletions": 0 if binary else int(match[2]),
            "binary": binary,
        }
        if match[3] == "":
            old, new = (parts[i : i + 2] + ["", ""])[:2]
            i += 2
            if not new:
                continue
            record["path"] = _normalize(new)
            record["oldPath"] = _normalize(old)
        else:
            record["path"] = _normalize(match[3])
        records.append(record)
    return records


def parse_name_status(output: str) -> dict[str, str]:
    """``git diff --name-status -z -M``: "M\\0path\\0", "R100\\0old\\0new\\0"."""
    parts = output.split("\0")
    statuses: dict[str, str] = {}
    i = 0
    while i < len(parts):
        code = parts[i]
        i += 1
        if not code:
            continue
        letter = code[0]
        if letter in "RC":
            new = parts[i + 1] if i + 1 < len(parts) else ""
            i += 2
            if new:
                statuses[_normalize(new)] = "renamed" if letter == "R" else "added"
            continue
        path = parts[i] if i < len(parts) else ""
        i += 1
        if path:
            statuses[_normalize(path)] = {"A": "added", "D": "deleted"}.get(
                letter, "modified"
            )
    return statuses


def parse_porcelain(output: str) -> tuple[set[str], list[str]]:
    """``git status --porcelain=v1 -z --untracked-files=all``: the tracked
    paths changed since HEAD, and the untracked ones."""
    parts = output.split("\0")
    changed: set[str] = set()
    untracked: list[str] = []
    i = 0
    while i < len(parts):
        entry = parts[i]
        i += 1
        if len(entry) < 4:
            continue
        xy, path = entry[:2], _normalize(entry[3:])
        if xy == "??":
            untracked.append(path)
        elif xy != "!!":
            changed.add(path)
            if xy[0] in "RC":
                i += 1  # the source path
    return changed, untracked


def count_lines(workspace: Path, relative: str) -> tuple[int, bool] | None:
    """Lines of an untracked file, and whether it is binary; None when it is
    not a regular file of the workspace, or too big to count."""
    base = os.path.realpath(workspace)
    absolute = os.path.join(base, relative)
    try:
        info = os.lstat(absolute)
        if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_COUNTED_BYTES:
            return None
        if not os.path.realpath(absolute).startswith(base + os.sep):
            return None
        with open(absolute, "rb") as handle:
            data = handle.read(MAX_COUNTED_BYTES + 1)
    except OSError:
        return None
    if b"\0" in data:
        return 0, True
    if not data:
        return 0, False
    return data.count(b"\n") + (0 if data.endswith(b"\n") else 1), False


def merge_changes(
    numstat: list[dict[str, Any]],
    statuses: dict[str, str],
    changed: set[str],
    untracked: dict[str, tuple[int, bool] | None],
    discarded: frozenset[str] = frozenset(),
) -> tuple[list[dict[str, Any]], bool]:
    """One entry per file, sorted by path, as the app's ``mergeTaskChanges``."""
    by_path: dict[str, dict[str, Any]] = {}
    for record in numstat:
        path = record["path"]
        if _hidden(path, discarded):
            continue
        entry: dict[str, Any] = {
            "path": path,
            "status": statuses.get(
                path, "renamed" if record.get("oldPath") else "modified"
            ),
            "additions": record["additions"],
            "deletions": record["deletions"],
            "uncommitted": path in changed,
        }
        if record.get("oldPath"):
            entry["oldPath"] = record["oldPath"]
        if record["binary"]:
            entry["binary"] = True
        by_path[path] = entry
    for path, counted in untracked.items():
        if path in by_path or _hidden(path, discarded):
            continue
        entry = {
            "path": path,
            "status": "added",
            "additions": counted[0] if counted else 0,
            "deletions": 0,
            "uncommitted": True,
        }
        if counted and counted[1]:
            entry["binary"] = True
        by_path[path] = entry
    files = [by_path[path] for path in sorted(by_path)]
    return files[:MAX_FILES], len(files) > MAX_FILES


def workspace_of(project_dir: Path, card_id: str) -> Path | None:
    """The card's build workspace, if it exists inside the clone."""
    base = os.path.realpath(project_dir)
    candidate = os.path.realpath(
        os.path.join(base, ".workpilot", "worktrees", "tasks", card_id)
    )
    if not candidate.startswith(base + os.sep) or not os.path.isdir(candidate):
        return None
    return Path(candidate)


def _discard_list(workspace: Path) -> frozenset[str]:
    try:
        text = (workspace / ".workpilot-discard-list").read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return frozenset()
    lines = (line.strip() for line in text.splitlines())
    return frozenset(line for line in lines if line and not line.startswith("#"))


def _now() -> str:
    return datetime.now(UTC).isoformat().replace("+00:00", "Z")


def _empty(card_id: str, exists: bool = False) -> dict[str, Any]:
    return {
        "taskId": card_id,
        "exists": exists,
        "files": [],
        "additions": 0,
        "deletions": 0,
        "baseBranch": None,
        "lastChangedPath": None,
        "updatedAt": _now(),
        "source": "server",
    }


class _Git:
    """The server's git in one workspace, as ``services/clone_git`` sets it."""

    def __init__(self, project_dir: Path, workspace: Path) -> None:
        from foundation.git_executable import get_isolated_git_env
        from server.services.clone_git import clone_git_refusal, hardened_env

        if clone_git_refusal(project_dir) or clone_git_refusal(workspace):
            raise PermissionError(_REFUSED)
        self.cwd = workspace
        self.env = hardened_env(get_isolated_git_env())

    def __call__(self, *args: str, ok: tuple[int, ...] = (0,)) -> str:
        from foundation.git_executable import run_git

        result = run_git(list(args), cwd=self.cwd, env=self.env, timeout=_GIT_TIMEOUT)
        if result.returncode not in ok:
            detail = (result.stderr or "").strip().splitlines()
            raise RuntimeError(detail[-1][:300] if detail else "git failed")
        return result.stdout


def read_snapshot(project_dir: Path, base: str, card_id: str) -> dict[str, Any]:
    """The card's changes now. ``error`` says why git could not read them;
    the list is empty then, never silently."""
    workspace = workspace_of(project_dir, card_id)
    if workspace is None:
        return _empty(card_id)
    snapshot = _empty(card_id, exists=True)
    snapshot["baseBranch"] = base
    try:
        git = _Git(project_dir, workspace)
        merge_base = git("merge-base", base, "HEAD").strip()
        numstat = git(*_PLAIN, "--numstat", "-z", "-M", merge_base, "--")
        names = git(*_PLAIN, "--name-status", "-z", "-M", merge_base, "--")
        porcelain = git("status", "--porcelain=v1", "-z", "--untracked-files=all")
    except PermissionError as exc:
        snapshot["error"] = str(exc)
        return snapshot
    except RuntimeError:
        # git's own words may name the server's folders: logged, not served.
        logger.info("Changes of %s not read", card_id, exc_info=True)
        snapshot["error"] = "Git could not read the changes"
        return snapshot
    discarded = _discard_list(workspace)
    changed, untracked_paths = parse_porcelain(porcelain)
    untracked: dict[str, tuple[int, bool] | None] = {}
    for path in untracked_paths:
        if _hidden(path, discarded):
            continue
        counting = len(untracked) < MAX_COUNTED_FILES
        untracked[path] = count_lines(workspace, path) if counting else None
    files, truncated = merge_changes(
        parse_numstat(numstat), parse_name_status(names), changed, untracked, discarded
    )
    snapshot["files"] = files
    snapshot["additions"] = sum(f["additions"] for f in files)
    snapshot["deletions"] = sum(f["deletions"] for f in files)
    if truncated:
        snapshot["truncated"] = True
    return snapshot


def read_patch(
    project_dir: Path, base: str, card_id: str, path: str
) -> dict[str, Any] | None:
    """One listed file's patch against the merge-base; None when the file is
    not in the card's list. An untracked file reads as wholly added."""
    snapshot = read_snapshot(project_dir, base, card_id)
    entry = next((f for f in snapshot["files"] if f["path"] == path), None)
    if entry is None:
        return None
    workspace = workspace_of(project_dir, card_id)
    if workspace is None:  # pragma: no cover - listed a moment ago
        return None
    git = _Git(project_dir, workspace)
    if entry["uncommitted"] and entry["status"] == "added" and "oldPath" not in entry:
        tracked = git("ls-files", "--", f":(literal){path}").strip()
        if not tracked:
            if count_lines(workspace, path) is None and not entry.get("binary"):
                return {**entry, "patch": None}
            # Exit code 1: the files differ, which is the point.
            patch = git(*_PLAIN, "--no-index", "--", os.devnull, path, ok=(0, 1))
            return {**entry, "patch": patch if len(patch) <= MAX_PATCH else None}
    merge_base = git("merge-base", base, "HEAD").strip()
    patch = git(*_PLAIN, "-M", merge_base, "--", *_pathspec(entry))
    return {**entry, "patch": patch if len(patch) <= MAX_PATCH else None}


def _pathspec(entry: dict[str, Any]) -> list[str]:
    # A literal path, whatever characters it holds (no glob, no magic).
    names = [entry["path"], *([entry["oldPath"]] if entry.get("oldPath") else [])]
    return [f":(literal){name}" for name in names]


def _row(entry: dict[str, Any]) -> str:
    return (
        f"{entry['path']}|{entry['status']}|{entry['additions']}"
        f"|{entry['deletions']}|{int(entry['uncommitted'])}"
    )


def fingerprint(snapshot: dict[str, Any]) -> str:
    """Equal for two reads with the same files, statuses and counts."""
    head = (
        f"{int(snapshot['exists'])}|{snapshot.get('error', '')}"
        f"|{int(bool(snapshot.get('truncated')))}"
    )
    return "\n".join([head, *(_row(f) for f in snapshot["files"])])


def last_changed(
    previous: dict[str, Any] | None, current: dict[str, Any]
) -> str | None:
    """The file that moved between two reads (the agent's latest), else the
    one named last time if it is still listed."""
    if previous is None:
        return None
    before = {f["path"]: _row(f) for f in previous["files"]}
    for entry in current["files"]:
        if before.get(entry["path"]) != _row(entry):
            return entry["path"]
    kept = previous.get("lastChangedPath")
    return kept if any(f["path"] == kept for f in current["files"]) else None


def event_data(card_id: str, snapshot: dict[str, Any]) -> dict[str, Any]:
    """The ``card_changes`` event: the snapshot when it fits in a stream
    message, else its totals with ``complete: false`` (read the route)."""
    data = {"spec": card_id, "complete": True, "snapshot": snapshot}
    if len(json.dumps(data)) <= MAX_EVENT_BYTES:
        return data
    light = {**snapshot, "files": [], "fileCount": len(snapshot["files"])}
    return {"spec": card_id, "complete": False, "snapshot": light}


async def project_base(project_id: str) -> str | None:
    """The project's main branch, when git may read it as a branch name."""
    async with get_session_factory()() as db:
        project = await db.get(Project, project_id)
    return _checked_base(project.default_branch if project else None)


def _checked_base(branch: str | None) -> str | None:
    base = branch or "main"
    return base if _BRANCH.match(base) and ".." not in base else None


async def follow_changes(
    root: Path, project_id: str, card_id: str, every: float | None = None
) -> None:
    """Push the card's changes on the project channel each time they move,
    until cancelled, then once more (the list the run leaves). Never raises
    but its cancellation: a missed read is a gap, never a failed run."""
    try:
        # Shielded: a run that ends at once cancels the follower here, and a
        # session cut mid-read would keep the database's lock.
        base = await asyncio.shield(project_base(project_id))
    except (SQLAlchemyError, *_READ_ERRORS):
        logger.debug("Base branch of %s not read", project_id, exc_info=True)
        return
    if base is None:
        return
    previous: dict[str, Any] | None = None

    async def look() -> None:
        nonlocal previous
        current = await asyncio.to_thread(read_snapshot, root, base, card_id)
        if not current["exists"] and previous is None:
            return
        current["lastChangedPath"] = last_changed(previous, current)
        if previous is None or fingerprint(previous) != fingerprint(current):
            emit_board_event(project_id, EVENT, event_data(card_id, current))
        previous = current

    try:
        while True:
            try:
                await look()
            except _READ_ERRORS:
                logger.debug("Changes of %s not read", card_id, exc_info=True)
            await asyncio.sleep(POLL_S if every is None else every)
    except asyncio.CancelledError:
        try:
            await look()
        except _READ_ERRORS:
            logger.debug("Last changes of %s not read", card_id, exc_info=True)
        raise


async def _base_or_409(db: AsyncSession, scope: ProjectScope) -> str:
    project = await db.get(Project, scope.project_id)
    base = _checked_base(project.default_branch if project else None)
    if base is None:
        raise HTTPException(status_code=409, detail="Invalid base branch")
    return base


async def card_changes_snapshot(
    card_id: str,
    scope: ProjectScope = Depends(resolve_project_scope),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """The card's live list of changes (no patch)."""
    _card_or_404(scope, card_id)
    base = await _base_or_409(db, scope)
    return await asyncio.to_thread(read_snapshot, scope.path, base, card_id)


async def card_change_patch(
    card_id: str,
    file: str = Query(min_length=1, max_length=MAX_PATH),
    scope: ProjectScope = Depends(resolve_project_scope),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """One file of the card's list, with its patch against the merge-base."""
    _card_or_404(scope, card_id)
    base = await _base_or_409(db, scope)
    try:
        found = await asyncio.to_thread(
            read_patch, scope.path, base, card_id, _normalize(file)
        )
    except PermissionError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(
            status_code=409, detail="Git could not read the file"
        ) from exc
    if found is None:
        raise HTTPException(status_code=404, detail="File not changed")
    return found
