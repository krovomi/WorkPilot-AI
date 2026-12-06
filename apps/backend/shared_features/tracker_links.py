"""Link a card of a server project to a ticket, change it or unlink it
(``docs/architecture/tracker-links.md``, « Mode serveur et téléphone »).

The desktop's feature, for the shared board: the same model
(``tracker_link_model``), the same comment on the ticket so that the ticket
names the card, written once and removed with the link. The tracker is
called with the caller's own token, through its adapter: the project's Jira
(``tracker_link_jira``), and the GitHub repository or GitLab project of its
``repo_url`` (``tracker_link_forges``). Azure DevOps and Bitbucket are not
offered: a server project configures no Azure DevOps project, and Bitbucket
Cloud has no issues any more.

Every route takes a ``project_id`` (``resolve_project_scope``) and a card
id, never a path. Reading a card's links, or the trackers the caller can
link the project's cards to, is ``task.read``; reading a ticket
before linking it is ``task.read`` and the tracker's own permission
(``integration.read`` for Jira, ``vcs.read`` for a forge); linking and
unlinking write the card (``task.write`` and the member role), linking also
reads the tracker. Writing or removing the comment takes the tracker's
comment permission (``integration.read`` for Jira, ``vcs.write`` for a forge).
A comment that cannot be written or removed does not stop the link: the
answer says why (``commentError``, a code).

Nothing of the ticket is kept but its key, address, title, status and type,
with when it was linked and the id of the comment; nothing of it is logged.
"""

from __future__ import annotations

import asyncio
import json
import os
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal, Protocol

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from server.authz.principal import Principal, get_principal
from server.authz.scope import ProjectScope, resolve_project_scope
from server.db.engine import get_db
from server.db.models import Project
from server.services.events import emit_board_event
from shared_board.cards import _card_or_404, _require_writer
from shared_features.tracker_link_forges import (
    GitHubTrackerAdapter,
    GitLabTrackerAdapter,
)
from shared_features.tracker_link_jira import JiraTrackerAdapter
from shared_features.tracker_link_model import (
    MAX_KEY_INPUT,
    TRACKER_KINDS,
    Ticket,
    applied,
    card_links,
    comment_text,
    key_label,
    key_of,
    link_patch,
    normalize_key,
    record_of,
    unlink_patch,
)
from sqlalchemy.ext.asyncio import AsyncSession

router = APIRouter(prefix="/api/board", tags=["board"])

_METADATA = "task_metadata.json"
#: Most cards a lookup reads for the one that has the ticket already.
_MAX_SCANNED = 2000


class TrackerAdapter(Protocol):
    """A tracker as the server reaches it, with the caller's own token."""

    kind: str
    #: To read a ticket.
    permission: str
    #: To write the comment on it, or remove it.
    comment_permission: str

    async def available(self, db: AsyncSession, scope: ProjectScope) -> bool: ...

    async def lookup(
        self, db: AsyncSession, scope: ProjectScope, principal: Principal, key: str
    ) -> Ticket: ...

    async def add_comment(
        self,
        db: AsyncSession,
        scope: ProjectScope,
        principal: Principal,
        key: str,
        text: str,
    ) -> str: ...

    async def delete_comment(
        self,
        db: AsyncSession,
        scope: ProjectScope,
        principal: Principal,
        key: str,
        comment_id: str,
    ) -> None: ...


#: The trackers a server project can link a card to.
ADAPTERS: dict[str, TrackerAdapter] = {
    "jira": JiraTrackerAdapter(),
    "github": GitHubTrackerAdapter(),
    "gitlab": GitLabTrackerAdapter(),
}

#: One change at a time per card, so a ticket gets one comment.
_card_locks: dict[str, asyncio.Lock] = {}


class LookupBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    key: str = Field(min_length=1, max_length=MAX_KEY_INPUT)


class LinkBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    key: str = Field(min_length=1, max_length=MAX_KEY_INPUT)
    #: Write the comment that names the card on the ticket (once).
    comment: bool = True
    #: The language of that comment: the caller's app's.
    language: Literal["en", "fr"] = "en"


def _fail(status: int, code: str) -> HTTPException:
    return HTTPException(status_code=status, detail={"code": code, "message": code})


#: The codes a comment failure may name in an answer: the tracker's own and
#: the Jira runner's, each mapped to itself. Any other text of a failure is
#: not sent back; the answer then names a generic code.
_COMMENT_ERROR_CODES: dict[str, str] = {
    code: code
    for code in (
        "TRACKER_NOT_CONFIGURED",
        "TRACKER_NOT_SUPPORTED",
        "TRACKER_INVALID_KEY",
        "TRACKER_TICKET_NOT_FOUND",
        "TRACKER_NOT_LINKED",
        "TRACKER_SAVE_FAILED",
        "TRACKER_TOKEN_MISSING",
        "TRACKER_FORBIDDEN",
        "TRACKER_UNREACHABLE",
        "JIRA_API_ERROR",
        "JIRA_AUTH_FAILED",
        "JIRA_HOST_NOT_ALLOWED",
        "JIRA_INVALID_ISSUE_KEY",
        "JIRA_ISSUE_NOT_FOUND",
        "JIRA_NOT_CONFIGURED",
        "JIRA_TOKEN_MISSING",
        "JIRA_UNREACHABLE",
    )
}


def _code(error: HTTPException | ValueError) -> str:
    """The code a failure names, for the screen to translate: one of
    ``_COMMENT_ERROR_CODES``, never the failure's own text."""
    if isinstance(error, ValueError):
        return _COMMENT_ERROR_CODES.get(str(error), "TRACKER_SAVE_FAILED")
    fallback = (
        "TRACKER_FORBIDDEN" if error.status_code == 403 else "TRACKER_SAVE_FAILED"
    )
    detail = error.detail
    named = detail.get("code") if isinstance(detail, dict) else None
    return (
        _COMMENT_ERROR_CODES.get(named, fallback)
        if isinstance(named, str)
        else fallback
    )


def _tracker(tracker: str) -> str:
    if tracker not in TRACKER_KINDS:
        raise _fail(404, "TRACKER_NOT_SUPPORTED")
    return tracker


def _adapter(tracker: str) -> TrackerAdapter:
    adapter = ADAPTERS.get(_tracker(tracker))
    if adapter is None:
        raise _fail(404, "TRACKER_NOT_SUPPORTED")
    return adapter


def _require(principal: Principal, permission: str) -> None:
    if not principal.has(permission):
        raise HTTPException(status_code=403, detail=f"Missing permission: {permission}")


async def _ready(
    db: AsyncSession, scope: ProjectScope, principal: Principal, tracker: str, raw: str
) -> tuple[TrackerAdapter, str]:
    adapter = _adapter(tracker)
    _require(principal, adapter.permission)
    key = normalize_key(tracker, raw)
    if key is None:
        raise _fail(422, "TRACKER_INVALID_KEY")
    if not await adapter.available(db, scope):
        raise _fail(409, "TRACKER_NOT_CONFIGURED")
    return adapter, key


# -- the card's copies -------------------------------------------------------


def _copies(root: Path, directory: Path) -> list[Path]:
    """The card's folder, then its copy in its build workspace if there is one."""
    from shared_board.listing import card_source

    source = card_source(root, directory)
    return [directory] if source == directory else [directory, source]


def _read(directory: Path) -> dict[str, Any]:
    path = directory / _METADATA
    if path.is_symlink():
        return {}
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def _write(copies: list[Path], patch: dict[str, Any]) -> None:
    """Merge the change into every copy of the card's metadata."""
    for directory in copies:
        path = directory / _METADATA
        if path.is_symlink():
            continue
        metadata = applied(_read(directory), patch)
        temp = directory / f"{_METADATA}.{os.getpid()}.links.tmp"
        temp.write_text(
            json.dumps(metadata, indent=2, ensure_ascii=False), encoding="utf-8"
        )
        os.replace(temp, path)


def _card(scope: ProjectScope, card_id: str) -> tuple[Path, list[Path], dict[str, Any]]:
    """The card, its copies, and its metadata as the board reads it."""
    directory = _card_or_404(scope, card_id)
    copies = _copies(scope.path.resolve(), directory)
    return directory, copies, _read(copies[-1])


def _card_with(root: Path, tracker: str, key: str) -> str | None:
    """The first card of the board linked to this ticket, if one is."""
    from board_mcp.server import CARD_ID, SPECS

    specs = root / SPECS
    if not specs.is_dir():
        return None
    for count, entry in enumerate(sorted(specs.iterdir())):
        if count >= _MAX_SCANNED:
            break
        if not CARD_ID.match(entry.name) or not entry.is_dir() or entry.is_symlink():
            continue
        if key_of(_read(entry), tracker) == key:
            return entry.name
    return None


async def _available(
    db: AsyncSession, scope: ProjectScope, principal: Principal
) -> list[str]:
    found: list[str] = []
    for tracker, adapter in ADAPTERS.items():
        if principal.has(adapter.permission) and await adapter.available(db, scope):
            found.append(tracker)
    return found


def _lock(scope: ProjectScope, card_id: str) -> asyncio.Lock:
    return _card_locks.setdefault(f"{scope.project_id}/{card_id}", asyncio.Lock())


# -- routes --------------------------------------------------------------------


@router.get("/tracker-links")
async def get_trackers(
    request: Request,
    scope: ProjectScope = Depends(resolve_project_scope),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """The trackers the caller can link the project's cards to."""
    return {"trackers": await _available(db, scope, get_principal(request))}


@router.get("/cards/{card_id}/tracker-links")
async def get_links(
    card_id: str,
    request: Request,
    scope: ProjectScope = Depends(resolve_project_scope),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """The tickets the card is linked to, and the trackers the caller can link it to."""
    _directory, _copies_, metadata = _card(scope, card_id)
    return {
        "links": card_links(metadata),
        "trackers": await _available(db, scope, get_principal(request)),
    }


@router.post("/tracker-links/{tracker}/lookup")
async def lookup(
    tracker: str,
    body: LookupBody,
    request: Request,
    scope: ProjectScope = Depends(resolve_project_scope),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """The ticket a key names, read before linking, and the card that has it already."""
    adapter, key = await _ready(db, scope, get_principal(request), tracker, body.key)
    ticket = await adapter.lookup(db, scope, get_principal(request), key)
    card = await asyncio.to_thread(
        _card_with, scope.path.resolve(), tracker, ticket.key
    )
    return {"ticket": ticket.as_dict(), "cardId": card}


@router.put("/cards/{card_id}/tracker-links/{tracker}")
async def link(
    card_id: str,
    tracker: str,
    body: LinkBody,
    request: Request,
    scope: ProjectScope = Depends(resolve_project_scope),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Link the card to the ticket; another ticket of this tracker is replaced,
    and its comment removed."""
    principal = get_principal(request)
    _require_writer(scope, principal)
    _card_or_404(scope, card_id)
    adapter, key = await _ready(db, scope, principal, tracker, body.key)
    ticket = await adapter.lookup(db, scope, principal, key)
    async with _lock(scope, card_id):
        directory, copies, metadata = _card(scope, card_id)
        previous_key = key_of(metadata, tracker)
        previous = record_of(metadata, tracker) or {}
        same = previous_key == ticket.key
        comment_error: str | None = None
        if not same and previous_key and previous.get("comment"):
            try:
                _require(principal, adapter.comment_permission)
                await adapter.delete_comment(
                    db, scope, principal, previous_key, str(previous["comment"])
                )
            except (HTTPException, ValueError) as e:
                comment_error = _code(e)
        comment = previous.get("comment") if same else None
        if body.comment and not comment:
            from board_mcp.server import summary

            project = await db.get(Project, scope.project_id)
            text = comment_text(
                body.language,
                title=summary(copies[-1])["title"],
                task_id=directory.name,
                project=project.name if project is not None else "",
                key=key_label(tracker, ticket.key),
            )
            try:
                _require(principal, adapter.comment_permission)
                comment = await adapter.add_comment(
                    db, scope, principal, ticket.key, text
                )
            except (HTTPException, ValueError) as e:
                comment_error = _code(e)
        linked_at = (same and previous.get("linkedAt")) or datetime.now(UTC).isoformat(
            timespec="milliseconds"
        ).replace("+00:00", "Z")
        record: dict[str, Any] = {"title": ticket.title, "linkedAt": linked_at}
        if comment:
            record["comment"] = comment
        patch = link_patch(metadata, ticket, record)
        await asyncio.to_thread(_write, copies, patch)
    emit_board_event(
        scope.project_id, "spec_updated", {"spec": card_id, "by": principal.id}
    )
    answer: dict[str, Any] = {"links": card_links(applied(metadata, patch))}
    if comment_error:
        answer["commentError"] = comment_error
    return answer


@router.delete("/cards/{card_id}/tracker-links/{tracker}")
async def unlink(
    card_id: str,
    tracker: str,
    request: Request,
    scope: ProjectScope = Depends(resolve_project_scope),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Unlink the card from its ticket of this tracker, and remove the comment
    written there. A card imported from a tracker the server does not reach
    is unlinked too; only its comment, if any, stays."""
    principal = get_principal(request)
    _require_writer(scope, principal)
    _tracker(tracker)
    async with _lock(scope, card_id):
        _directory, copies, metadata = _card(scope, card_id)
        key = key_of(metadata, tracker)
        if key is None:
            raise _fail(409, "TRACKER_NOT_LINKED")
        comment_error: str | None = None
        comment = (record_of(metadata, tracker) or {}).get("comment")
        if comment:
            try:
                adapter = _adapter(tracker)
                _require(principal, adapter.comment_permission)
                if not await adapter.available(db, scope):
                    raise _fail(409, "TRACKER_NOT_CONFIGURED")
                await adapter.delete_comment(db, scope, principal, key, str(comment))
            except (HTTPException, ValueError) as e:
                comment_error = _code(e)
        patch = unlink_patch(metadata, tracker)
        await asyncio.to_thread(_write, copies, patch)
    emit_board_event(
        scope.project_id, "spec_updated", {"spec": card_id, "by": principal.id}
    )
    answer: dict[str, Any] = {"links": card_links(applied(metadata, patch))}
    if comment_error:
        answer["commentError"] = comment_error
    return answer
