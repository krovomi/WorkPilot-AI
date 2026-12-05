"""Jira write-back of a server project's runs (Jira lot 5c).

The desktop links an imported issue to its PR and moves it when the PR is
opened and merged (``main`` ``jira-write-back``, lot 4). On the team server
the same happens when a card's run ends (``run_manager``'s run-ended
listeners):

- a ``pr`` run that succeeded records the PR's address on the card
  (``prUrl``, read from the run's ``--pr-result-file``); on a card that names
  a Jira issue it then links the issue to the PR, with a comment if the
  project's configuration asks (``pr_comment``), and moves the issue to
  ``status_on_pr`` when one is set (a card linked to an issue by hand,
  ``tracker_links.py``, as one imported from it: both name it by
  ``jiraIdentifier``);
- a ``merge`` run that succeeded moves the issue to ``status_on_merge``.

Each step is done once per value: the card keeps the desktop's markers
(``jiraPrLinked`` holds the PR address linked, ``jiraMovedOnPr`` and
``jiraMovedOnMerge`` the status id applied), and a step runs again only for
a new PR or a newly chosen status, as on the desktop. The calls are
made with the token of the member who started the run, to a site the
operator still allows (``server.forges.jira_site``), and only when the
runner offers the operation. A failure is logged by its code alone: nothing
of the issue reaches a log (GDPR).
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
from pathlib import Path
from typing import Any

from server.db.engine import get_session_factory
from server.db.models import Project, ProjectJiraConfig
from server.services.events import emit_board_event
from server.services.jira_run_env import jira_run_env
from server.services.run_manager import RunEnded, add_run_ended_listener
from server.services.secrets import SecretsVaultError, get_user_secret
from shared_features.jira_cards import ISSUE_KEY

logger = logging.getLogger(__name__)

#: Markers the desktop's write-back keeps on the card (lot 4).
PR_LINKED = "jiraPrLinked"
MOVED_ON_PR = "jiraMovedOnPr"
MOVED_ON_MERGE = "jiraMovedOnMerge"


def on_run_ended(event: RunEnded) -> None:
    """The run manager's listener: the work runs beside, never in its way."""
    if event.status != "succeeded" or event.phase not in {"pr", "merge"}:
        return
    if not event.user_id:
        return
    task = asyncio.get_running_loop().create_task(write_back(event))
    task.add_done_callback(_log_failure)


def _log_failure(task: asyncio.Task[None]) -> None:
    if not task.cancelled() and task.exception() is not None:
        logger.warning("Jira write-back failed: %s", type(task.exception()).__name__)


def _card_dirs(root: Path, spec_name: str) -> list[Path]:
    """The card's folder, then its copy in its build workspace if there is one."""
    from shared_board.listing import card_source

    root = root.resolve()
    specs = root / ".workpilot" / "specs"
    directory = specs / spec_name
    if directory.is_symlink() or not directory.is_dir():
        return []
    if specs.is_symlink() or directory.resolve().parent != specs.resolve():
        return []
    source = card_source(root, directory)
    return [directory] if source == directory else [directory, source]


def _metadata(directory: Path) -> dict[str, Any]:
    path = directory / "task_metadata.json"
    if path.is_symlink():
        return {}
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def _mark(directories: list[Path], changes: dict[str, Any]) -> None:
    """Write ``changes`` into every copy of the card's metadata."""
    for directory in directories:
        path = directory / "task_metadata.json"
        if path.is_symlink():
            continue
        metadata = _metadata(directory)
        metadata.update(changes)
        temp = directory / f"task_metadata.json.{os.getpid()}.tmp"
        temp.write_text(
            json.dumps(metadata, indent=2, ensure_ascii=False), encoding="utf-8"
        )
        os.replace(temp, path)


def issue_key(metadata: dict[str, Any]) -> str | None:
    """The key of the Jira issue the card names: imported from it or linked
    to it by hand (``tracker_links``), as the desktop's write-back reads it."""
    key = metadata.get("jiraIdentifier")
    return key if isinstance(key, str) and ISSUE_KEY.match(key) else None


#: One call still to make: the operation, its parameters, the marker it
#: sets and the value the marker then holds.
Step = tuple[str, dict[str, Any], str, str]


def _move(
    key: str, status: str | None, marker: str, metadata: dict[str, Any]
) -> Step | None:
    if not status or metadata.get(marker) == status:
        return None
    return ("move_issue", {"issue_key": key, "status_id": status}, marker, status)


def steps(
    event: RunEnded, config: ProjectJiraConfig, metadata: dict[str, Any], pr_url: str
) -> list[Step]:
    """The calls still to make: a marker equal to the value is done."""
    key = issue_key(metadata)
    if key is None:
        return []
    todo: list[Step | None] = []
    if event.phase == "pr":
        if pr_url and metadata.get(PR_LINKED) != pr_url:
            params = {"issue_key": key, "pr_url": pr_url, "comment": config.pr_comment}
            todo.append(("link_pull_request", params, PR_LINKED, pr_url))
        todo.append(_move(key, config.status_on_pr, MOVED_ON_PR, metadata))
    else:
        todo.append(_move(key, config.status_on_merge, MOVED_ON_MERGE, metadata))
    return [step for step in todo if step is not None]


async def _settings(db: Any, project_id: str, user_id: str) -> dict[str, str]:
    """The ``JIRA_*`` settings of the run's starter; empty if unusable."""
    try:
        token = await get_user_secret(db, user_id, "jira_token")
        if not token:
            return {}
        env = await jira_run_env(db, project_id, user_id)
    except SecretsVaultError:
        logger.warning("Jira write-back skipped: tokens unavailable")
        return {}
    if not env.get("JIRA_URL"):
        return {}
    return {**env, "JIRA_API_TOKEN": token}


def _cloud_allowed(root: Path) -> bool:
    from offline_policy import guard_cloud_client

    try:
        guard_cloud_client(root)
    except ValueError:
        return False
    return True


async def write_back(event: RunEnded) -> None:
    """Record the PR on the card, then the Jira calls its run ended with."""
    from runners.jira.connector_call import (
        OPERATIONS,
        answerable_errors,
        call_with,
        code_of,
    )

    async with get_session_factory()() as db:
        project = await db.get(Project, event.project_id)
        if project is None:
            return
        root = Path(project.server_path)
        directories = _card_dirs(root, event.spec_name)
        if not directories:
            return
        # The board's copy (the build workspace's when there is one) is read.
        if event.pr_url and _metadata(directories[-1]).get("prUrl") != event.pr_url:
            _mark(directories, {"prUrl": event.pr_url})
        metadata = _metadata(directories[-1])
        config = await db.get(ProjectJiraConfig, event.project_id)
        if config is None:
            return
        pr_url = event.pr_url or str(metadata.get("prUrl") or "")
        todo = [
            step
            for step in steps(event, config, metadata, pr_url)
            if step[0] in OPERATIONS
        ]
        if not todo or not _cloud_allowed(root):
            return
        settings = await _settings(db, event.project_id, event.user_id)
    if not settings:
        return
    done: dict[str, Any] = {}
    for operation, params, marker, value in todo:
        try:
            await asyncio.to_thread(call_with, settings, operation, params)
        except answerable_errors() as e:
            logger.warning("Jira %s failed: %s", operation, code_of(e))
            continue
        # "already" or "no_transition" is an answer too: not tried again.
        done[marker] = value
    if done:
        _mark(directories, done)
    if done or event.pr_url:
        emit_board_event(
            event.project_id, "spec_updated", {"spec": event.spec_name, "by": None}
        )


add_run_ended_listener(on_run_ended)
