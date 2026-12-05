"""Jira for a server project, with the token of the person asking.

A server project names its Jira once (site, Cloud or Data Center, project
key, the write-back choices of the desktop's settings) in
``project_jira_configs``; each member then reads and imports issues with their
own Jira token, kept by the server (``server.services.secrets``, kinds
``jira_token`` and ``jira_email``; without a saved e-mail, the account's own
is used for Jira Cloud). What a person does in Jira is done as them, and no
other person's token is ever used for them.

The calls are the desktop's: the operations of
``runners/jira/connector_call.py``, run in this process with the project's
settings and the member's token in place of the environment (``call_with``).

- The site is a Jira Cloud address (``*.atlassian.net``) or a Data Center host
  the operator named (``WORKPILOT_JIRA_HOSTS``): a project owner chooses the
  URL, and a member's token is never sent to a host nobody on the server
  vouched for. It is checked when saved and again before each call.
- Reading the configuration, testing the connection and listing issues need
  ``integration.read``; changing the configuration ``integration.write``;
  importing an issue as a card writes the board (``task.write`` and the member
  role) and reads Jira (``integration.read``).
- An imported issue becomes a card as the desktop's import writes one
  (``jira_cards``). An issue the board already has a card for is not imported
  twice. Nothing else of Jira is kept, and nothing of it is logged.

A strict offline policy of the project blocks every call.
"""

from __future__ import annotations

import asyncio
import re
from collections.abc import Mapping
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from server.authz.approvals import may_approve_alone
from server.authz.principal import Principal, get_principal
from server.authz.scope import ProjectScope, resolve_project_scope
from server.db.engine import get_db
from server.db.models import ProjectJiraConfig
from server.forges import jira_site
from server.services.events import emit_board_event
from server.services.secrets import SecretsVaultError, get_user_secret
from server.services.status_history import plan_status, record_status_change
from shared_board import attachments as card_images
from shared_board.cards import _index_row, _require_writer
from shared_features.forge import guard_offline
from shared_features.jira_cards import ISSUE_KEY, card_metadata, imported_issues
from sqlalchemy.ext.asyncio import AsyncSession

router = APIRouter(prefix="/api/features/jira", tags=["features"])

MAX_TITLE = 200
MAX_DESCRIPTION = 50_000
MAX_IMPORT = 20
MAX_LIST = 100
PROJECT_KEY = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,254}$")
STATUS_ID = r"^\d{1,18}$"

#: The HTTP status a runner code answers with. Never 401: the app would read
#: it as its own session ending.
_STATUS_OF: Mapping[str, int] = {
    "JIRA_NOT_CONFIGURED": 409,
    "JIRA_PROJECT_KEY_REQUIRED": 409,
    "JIRA_INVALID_PROJECT_KEY": 422,
    "JIRA_INVALID_ISSUE_KEY": 422,
    "JIRA_INVALID_QUERY": 422,
    "JIRA_ISSUE_NOT_FOUND": 404,
    "JIRA_PROJECT_NOT_FOUND": 404,
    "JIRA_AUTH_FAILED": 424,
    "JIRA_HOST_NOT_ALLOWED": 409,
    "JIRA_TOKEN_MISSING": 412,
    "BOARD_BUSY": 409,
}

#: One import at a time per project, so two people importing the same issue
#: get one card.
_import_locks: dict[str, asyncio.Lock] = {}


class JiraConfigBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    siteUrl: str = Field(min_length=8, max_length=2000)
    deployment: Literal["auto", "cloud", "datacenter"] = "auto"
    projectKey: str | None = Field(default=None, max_length=255)
    prComment: bool = True
    statusOnPr: str | None = Field(default=None, pattern=STATUS_ID)
    statusOnMerge: str | None = Field(default=None, pattern=STATUS_ID)


class IssueList(BaseModel):
    """One page of the project's issues: words of the title or text, the
    caller's own, the open sprint's, the open ones; the next page's cursor."""

    model_config = ConfigDict(extra="forbid")

    maxResults: int = Field(default=50, ge=1, le=MAX_LIST)
    text: str = Field(default="", max_length=200)
    mine: bool = False
    currentSprint: bool = False
    openOnly: bool = False
    cursor: str | None = Field(default=None, max_length=4096)


class IssueImport(BaseModel):
    model_config = ConfigDict(extra="forbid")

    issueKeys: list[str] = Field(min_length=1, max_length=MAX_IMPORT)
    #: As on a new card: the build waits for someone to approve the spec.
    requireReview: bool = True


def _fail(code: str, message: str) -> HTTPException:
    return HTTPException(
        status_code=_STATUS_OF.get(code, 502),
        detail={"code": code, "message": message[:500]},
    )


def _config_payload(row: ProjectJiraConfig | None) -> dict[str, Any]:
    if row is None:
        return {"configured": False}
    return {
        "configured": True,
        "siteUrl": row.site_url,
        "deployment": row.deployment,
        "projectKey": row.project_key,
        "prComment": row.pr_comment,
        "statusOnPr": row.status_on_pr,
        "statusOnMerge": row.status_on_merge,
        # A host the operator no longer allows: the project has no Jira.
        "siteAllowed": jira_site(row.site_url) is not None,
    }


async def _secret(db: AsyncSession, principal: Principal, kind: str) -> str | None:
    try:
        return await get_user_secret(db, principal.id, kind)
    except SecretsVaultError as e:
        raise HTTPException(status_code=503, detail="Tokens unavailable") from e


async def call_settings(
    db: AsyncSession, project_id: str, principal: Principal
) -> dict[str, str]:
    """The ``JIRA_*`` settings of a call made for ``principal`` on the project."""
    row = await db.get(ProjectJiraConfig, project_id)
    if row is None:
        raise _fail("JIRA_NOT_CONFIGURED", "Jira is not configured for this project")
    site = jira_site(row.site_url)
    if site is None:
        raise _fail("JIRA_HOST_NOT_ALLOWED", "This Jira host is not allowed here")
    token = await _secret(db, principal, "jira_token")
    if not token:
        raise _fail(
            "JIRA_TOKEN_MISSING", "Add your Jira token in your tokens on the server"
        )
    email = await _secret(db, principal, "jira_email") or principal.email
    return {
        "JIRA_URL": site,
        "JIRA_DEPLOYMENT": row.deployment,
        "JIRA_PROJECT_KEY": row.project_key or "",
        "JIRA_EMAIL": email,
        "JIRA_API_TOKEN": token,
    }


async def run_operation(
    settings: Mapping[str, str], operation: str, params: dict[str, Any]
) -> Any:
    """One operation of the runner, off the event loop; its code as an HTTP error."""
    from runners.jira.connector_call import answerable_errors, call_with, code_of

    try:
        return await asyncio.to_thread(call_with, settings, operation, params)
    except answerable_errors() as e:
        raise _fail(code_of(e), str(e)) from None


async def _jira_call(
    db: AsyncSession,
    scope: ProjectScope,
    request: Request,
    operation: str,
    params: dict[str, Any],
) -> Any:
    settings = await call_settings(db, scope.project_id, get_principal(request))
    guard_offline(scope)
    return await run_operation(settings, operation, params)


@router.get("/config")
async def get_config(
    scope: ProjectScope = Depends(resolve_project_scope),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """The project's Jira (no credential is part of it)."""
    return _config_payload(await db.get(ProjectJiraConfig, scope.project_id))


@router.put("/config")
async def put_config(
    body: JiraConfigBody,
    request: Request,
    scope: ProjectScope = Depends(resolve_project_scope),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    principal = get_principal(request)
    _require_writer(scope, principal)
    site = jira_site(body.siteUrl)
    if site is None:
        raise _fail(
            "JIRA_HOST_NOT_ALLOWED",
            "Use the https address of a Jira Cloud site or of a host the "
            "server's operator allows",
        )
    key = (body.projectKey or "").strip()
    if key and not PROJECT_KEY.match(key):
        raise _fail("JIRA_INVALID_PROJECT_KEY", "Invalid Jira project key")
    row = await db.get(ProjectJiraConfig, scope.project_id)
    if row is None:
        row = ProjectJiraConfig(project_id=scope.project_id, site_url=site)
        db.add(row)
    row.site_url = site
    row.deployment = body.deployment
    row.project_key = key.upper() or None
    row.pr_comment = body.prComment
    row.status_on_pr = body.statusOnPr
    row.status_on_merge = body.statusOnMerge
    row.updated_by = principal.id
    await db.commit()
    await db.refresh(row)
    return _config_payload(row)


@router.delete("/config")
async def delete_config(
    request: Request,
    scope: ProjectScope = Depends(resolve_project_scope),
    db: AsyncSession = Depends(get_db),
) -> dict[str, bool]:
    _require_writer(scope, get_principal(request))
    row = await db.get(ProjectJiraConfig, scope.project_id)
    if row is not None:
        await db.delete(row)
        await db.commit()
    return {"deleted": row is not None}


@router.post("/test")
async def test_connection(
    request: Request,
    scope: ProjectScope = Depends(resolve_project_scope),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Whether the caller's token opens the project's Jira (and its key)."""
    return await _jira_call(db, scope, request, "test_connection", {})


@router.post("/issues")
async def list_issues(
    body: IssueList,
    request: Request,
    scope: ProjectScope = Depends(resolve_project_scope),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """One page of the project's issues, newest first, as the caller, each
    with the card the board already has for it (the desktop's search,
    ``search_issues``)."""
    params = {
        "text": body.text,
        "mine": body.mine,
        "current_sprint": body.currentSprint,
        "open_only": body.openOnly,
        "max_results": body.maxResults,
        "cursor": body.cursor,
    }
    page = await _jira_call(db, scope, request, "search_issues", params)
    items = page.get("items") or []
    cards = await asyncio.to_thread(imported_issues, scope.path.resolve())
    for item in items:
        item["cardId"] = cards.get(str(item.get("id", "")).upper())
    return {"items": items, "next": page.get("next")}


def _checked_images(raw: Any) -> list[card_images.Image]:
    """The issue's images the board accepts; any other is left out."""
    images: list[card_images.Image] = []
    for entry in raw if isinstance(raw, list) else []:
        try:
            upload = card_images.ImageUpload.model_validate(entry)
            images.extend(card_images.decode_images([upload]))
        except (HTTPException, ValueError):
            continue
    return images[: card_images.MAX_IMAGES]


async def _import_one(
    db: AsyncSession,
    scope: ProjectScope,
    principal: Principal,
    settings: Mapping[str, str],
    key: str,
    require_review: bool,
) -> dict[str, Any]:
    from board_mcp.server import summary, write_card
    from core.workspace.models import SpecNumberLockError
    from shared_board.api import _attach

    item = await run_operation(settings, "get_issue", {"issue_key": key})
    try:
        raw_images = await run_operation(
            settings, "get_image_attachments", {"issue_key": key}
        )
    except HTTPException:
        # The images are a help: a failed download costs them, not the import.
        raw_images = []
    images = _checked_images(raw_images)
    may_skip_review = await may_approve_alone(
        db,
        principal=principal,
        project_id=scope.project_id,
        org_id=scope.org_id,
        author_id=principal.id,
    )
    metadata = {
        **card_metadata(item),
        "createdBy": principal.id,
        "requireReviewBeforeCoding": require_review or not may_skip_review,
    }
    title = " ".join(str(item.get("title") or key).split())[:MAX_TITLE] or key
    description = str(item.get("description") or "").strip()[:MAX_DESCRIPTION]
    root = scope.path.resolve()
    lock = _import_locks.setdefault(scope.project_id, asyncio.Lock())
    async with lock:
        existing = (await asyncio.to_thread(imported_issues, root)).get(key)
        if existing:
            return {"issueKey": key, "cardId": existing, "created": False}
        try:
            directory = write_card(root, title, description or title, metadata)
        except SpecNumberLockError:
            raise _fail("BOARD_BUSY", "Board busy, try again") from None
    if images:
        _attach(directory, card_images.store_images(directory / "attachments", images))
    status, reason = plan_status(directory)
    record_status_change(
        directory,
        status or "backlog",
        actor="user",
        reason=reason,
        account_id=principal.id,
    )
    row = await _index_row(db, scope, directory.name)
    if row is not None and row.created_by is None:
        row.created_by = principal.id
        await db.commit()
    emit_board_event(
        scope.project_id, "spec_created", {"spec": directory.name, "by": principal.id}
    )
    return {
        "issueKey": key,
        "cardId": directory.name,
        "created": True,
        "card": summary(directory),
    }


@router.post("/import")
async def import_issues(
    body: IssueImport,
    request: Request,
    scope: ProjectScope = Depends(resolve_project_scope),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Each issue as a card of the board, unless the board has one already."""
    principal = get_principal(request)
    if not principal.has("integration.read"):
        raise HTTPException(
            status_code=403, detail="Missing permission: integration.read"
        )
    _require_writer(scope, principal)
    keys: list[str] = []
    for raw in body.issueKeys:
        key = raw.strip().upper()
        if not ISSUE_KEY.match(key):
            raise _fail("JIRA_INVALID_ISSUE_KEY", "Invalid Jira issue key")
        if key not in keys:
            keys.append(key)
    settings = await call_settings(db, scope.project_id, principal)
    guard_offline(scope)
    results: list[dict[str, Any]] = []
    for key in keys:
        try:
            results.append(
                await _import_one(
                    db, scope, principal, settings, key, body.requireReview
                )
            )
        except HTTPException as e:
            detail = e.detail if isinstance(e.detail, dict) else {}
            results.append(
                {"issueKey": key, "error": detail.get("code", "JIRA_API_ERROR")}
            )
    return {"results": results}
