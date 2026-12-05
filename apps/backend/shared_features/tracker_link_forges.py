"""GitHub's and GitLab's side of a server card linked to an issue
(``tracker_links.py``), as on the desktop (``main/tracker-links/forge-*.ts``).

The issue is read by its number, and the comment that names the card written
on it and removed, through the forge's REST API, on the project's own
repository (its ``repo_url`` on the server: ``forge.project_repo``,
``server.forges.gitlab_project``, a GitLab host the operator named) and with
the caller's own token, stored on the server (``github_token``,
``gitlab_token``), as the forge relays do (``forge.py``, ``forge_gitlab.py``).

- GitHub: ``GET /repos/{repo}/issues/{n}`` (a pull request is not an issue
  here), ``POST …/issues/{n}/comments``, ``DELETE …/issues/comments/{id}``.
- GitLab: ``GET /projects/{path}/issues/{iid}``, ``POST …/issues/{iid}/notes``,
  ``DELETE …/issues/{iid}/notes/{id}``.

Reading the issue is ``vcs.read``; writing or removing the comment
``vcs.write``. The comment is inert Markdown (``inert_markdown``): no word in
it mentions anyone, references another issue or links anywhere, and no line
is a GitLab quick action. Nothing of the issue nor the token is logged.
"""

from __future__ import annotations

import re
from collections.abc import Awaitable, Callable
from typing import Any
from urllib.parse import quote

from fastapi import HTTPException
from server.authz.principal import Principal
from server.authz.scope import ProjectScope
from server.db.models import Project
from server.forges import github_repo, gitlab_project
from shared_features.forge import (
    GITHUB_API,
    _github_headers,
    guard_offline,
    project_repo,
    send,
    user_token,
)
from shared_features.tracker_link_model import Ticket
from sqlalchemy.ext.asyncio import AsyncSession

# -- the comment, inert ---------------------------------------------------------

#: A character that makes the word it is in act on a forge.
_ACTIVE = re.compile(r"[@#!~%&$]|://|^www\.|^gh-\d", re.IGNORECASE)
#: What CommonMark and GFM read as markup in running text.
_MARKUP = re.compile(r"([\\`*_\[\]<>|])")
#: A line start that makes a block: heading, list, quote, rule, quick action.
_BLOCK_START = re.compile(r"^[-+>=/]")
_ORDERED_START = re.compile(r"^(\d+)([.)])")
_BACKTICKS = re.compile(r"`+")
_SPACES = re.compile(r"(\s+)")
_LINES = re.compile(r"\r?\n")


def _code_span(word: str) -> str:
    """``word`` as a code span: delimited by more backticks than it holds in a row."""
    longest = max((len(run) for run in _BACKTICKS.findall(word)), default=0)
    fence = "`" * (longest + 1)
    pad = " " if word.startswith("`") or word.endswith("`") else ""
    return f"{fence}{pad}{word}{pad}{fence}"


def _inert_word(word: str) -> str:
    return _code_span(word) if _ACTIVE.search(word) else _MARKUP.sub(r"\\\1", word)


def _inert_line(line: str) -> str:
    parts = _SPACES.split(line)
    text = "".join(
        part if index % 2 == 1 or not part else _inert_word(part)
        for index, part in enumerate(parts)
    )
    if _BLOCK_START.match(text):
        return f"\\{text}"
    return _ORDERED_START.sub(r"\1\\\2", text, count=1)


def inert_markdown(text: str) -> str:
    """``text`` as Markdown that shows it as written, without mention,
    reference, link or markup (``forge-comment.ts``'s ``inertMarkdown``)."""
    return "\n".join(_inert_line(line) for line in _LINES.split(text))


# -- the forges' answers -------------------------------------------------------

_FORGE_NUMBER = re.compile(r"\d{1,20}")
_WEB_ADDRESS = re.compile(r"^https?://\S+$", re.IGNORECASE)
_MAX_SAFE_INTEGER = 2**53 - 1


def _fail(status: int, code: str) -> HTTPException:
    return HTTPException(status_code=status, detail={"code": code, "message": code})


def _number(value: str) -> str:
    """A ticket number or comment id a forge path may take: digits only."""
    if not _FORGE_NUMBER.fullmatch(value):
        raise _fail(422, "TRACKER_INVALID_KEY")
    return value


def _comment_id(answer: Any) -> str:
    """The id the forge gave the comment it wrote."""
    found = answer.get("id") if isinstance(answer, dict) else None
    if isinstance(found, int) and not isinstance(found, bool):
        if 0 < found <= _MAX_SAFE_INTEGER:
            return str(found)
    elif isinstance(found, str) and _FORGE_NUMBER.fullmatch(found):
        return found
    raise ValueError("TRACKER_SAVE_FAILED")


def _web(value: Any) -> str:
    """An http(s) address, else nothing: a card only opens a web page."""
    return value if isinstance(value, str) and _WEB_ADDRESS.match(value) else ""


def _optional(value: Any) -> str | None:
    return value if isinstance(value, str) and value else None


def _gone(status: int) -> bool:
    return status in (404, 410)


def _refused(status: int) -> HTTPException:
    """A forge's refusal, as a code the screens translate."""
    if status in (401, 403):
        return _fail(403, "TRACKER_FORBIDDEN")
    return _fail(502, "TRACKER_UNREACHABLE")


async def _token(db: AsyncSession, principal: Principal, kind: str, forge: str) -> str:
    try:
        return await user_token(db, principal, kind, forge)
    except HTTPException as e:
        if e.status_code == 412:
            raise _fail(412, "TRACKER_TOKEN_MISSING") from e
        raise


class _ForgeAdapter:
    """What both forges share; each says where its calls go."""

    kind: str
    #: Reading the issue, as the forge's views read it.
    permission = "vcs.read"
    #: Writing or removing the comment, as the views' comments are.
    comment_permission = "vcs.write"

    #: Where the comments of an issue are written, and one of them removed.
    _comments: str
    _comment: str
    #: One call on the project's repository (``path`` relative to it): the
    #: forge's status and body.
    _call: Callable[..., Awaitable[dict[str, Any]]]
    #: The issue as the model's ticket; None when the number names no issue.
    _ticket: Callable[[Any, str], Ticket | None]

    async def lookup(
        self, db: AsyncSession, scope: ProjectScope, principal: Principal, key: str
    ) -> Ticket:
        number = _number(key)
        answer = await self._call(db, scope, principal, "GET", f"/issues/{number}")
        status = answer["status"]
        if _gone(status):
            raise _fail(404, "TRACKER_TICKET_NOT_FOUND")
        if not 200 <= status < 300:
            raise _refused(status)
        ticket = self._ticket(answer.get("body"), number)
        if ticket is None:
            raise _fail(404, "TRACKER_TICKET_NOT_FOUND")
        return ticket

    async def add_comment(
        self,
        db: AsyncSession,
        scope: ProjectScope,
        principal: Principal,
        key: str,
        text: str,
    ) -> str:
        answer = await self._call(
            db,
            scope,
            principal,
            "POST",
            self._comments.format(number=_number(key)),
            {"body": inert_markdown(text)},
        )
        if not 200 <= answer["status"] < 300:
            raise _refused(answer["status"])
        return _comment_id(answer.get("body"))

    async def delete_comment(
        self,
        db: AsyncSession,
        scope: ProjectScope,
        principal: Principal,
        key: str,
        comment_id: str,
    ) -> None:
        # Only an id this app could have written becomes part of a path.
        if not _FORGE_NUMBER.fullmatch(comment_id):
            return
        answer = await self._call(
            db,
            scope,
            principal,
            "DELETE",
            self._comment.format(number=_number(key), comment=comment_id),
        )
        status = answer["status"]
        if not (200 <= status < 300 or _gone(status)):
            raise _refused(status)


class GitHubTrackerAdapter(_ForgeAdapter):
    """The project's GitHub repository, with the caller's own GitHub token."""

    kind = "github"
    _comments = "/issues/{number}/comments"
    # GitHub names an issue comment by its id alone.
    _comment = "/issues/comments/{comment}"

    async def available(self, db: AsyncSession, scope: ProjectScope) -> bool:
        project = await db.get(Project, scope.project_id)
        return project is not None and github_repo(project.repo_url) is not None

    async def _call(
        self,
        db: AsyncSession,
        scope: ProjectScope,
        principal: Principal,
        method: str,
        path: str,
        body: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        repo = await project_repo(db, scope)
        guard_offline(scope)
        token = await _token(db, principal, "github_token", "GitHub")
        return await send(
            method,
            f"{GITHUB_API}/repos/{repo}{path}",
            _github_headers(token),
            json=body,
        )

    def _ticket(self, issue: Any, number: str) -> Ticket | None:
        if not isinstance(issue, dict) or issue.get("pull_request"):
            return None
        kind = issue.get("type")
        return Ticket(
            tracker=self.kind,
            key=number,
            url=_web(issue.get("html_url")),
            title=_optional(issue.get("title")) or "",
            state=_optional(issue.get("state")),
            type=_optional(kind.get("name")) if isinstance(kind, dict) else None,
        )


class GitLabTrackerAdapter(_ForgeAdapter):
    """The project's GitLab project, on a host the operator named, with the
    caller's own GitLab token."""

    kind = "gitlab"
    _comments = "/issues/{number}/notes"
    _comment = "/issues/{number}/notes/{comment}"

    async def available(self, db: AsyncSession, scope: ProjectScope) -> bool:
        project = await db.get(Project, scope.project_id)
        return project is not None and gitlab_project(project.repo_url) is not None

    async def _call(
        self,
        db: AsyncSession,
        scope: ProjectScope,
        principal: Principal,
        method: str,
        path: str,
        body: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        project = await db.get(Project, scope.project_id)
        found = gitlab_project(project.repo_url) if project is not None else None
        if found is None:
            raise _fail(409, "TRACKER_NOT_CONFIGURED")
        host, project_path = found
        guard_offline(scope)
        token = await _token(db, principal, "gitlab_token", "GitLab")
        return await send(
            method,
            f"https://{host}/api/v4/projects/{quote(project_path, safe='')}{path}",
            {
                "Content-Type": "application/json",
                "PRIVATE-TOKEN": token,
                "User-Agent": "WorkPilot-AI",
            },
            json=body,
        )

    def _ticket(self, issue: Any, number: str) -> Ticket | None:
        if not isinstance(issue, dict):
            return None
        return Ticket(
            tracker=self.kind,
            key=number,
            url=_web(issue.get("web_url")),
            title=_optional(issue.get("title")) or "",
            state=_optional(issue.get("state")),
            type=_optional(issue.get("issue_type")),
        )
