"""Jira's side of a server card linked to an issue (``tracker_links.py``).

The issue is read by its key (``get_issue``) and the comment that names the
card written and removed (``add_comment``, ``delete_comment``): the runner's
operations, run in this process with the project's Jira
(``project_jira_configs``) and the token of the person asking, as every other
Jira call of a server project (``shared_features/jira.py``). A site the
operator no longer allows is no Jira; a strict offline project calls none.
"""

from __future__ import annotations

import re
from typing import Any

from server.authz.principal import Principal
from server.authz.scope import ProjectScope
from server.db.models import ProjectJiraConfig
from server.forges import jira_site
from shared_features.forge import guard_offline
from shared_features.jira import call_settings, run_operation
from shared_features.tracker_link_model import Ticket
from sqlalchemy.ext.asyncio import AsyncSession

_WEB_ADDRESS = re.compile(r"^https?://\S+$", re.IGNORECASE)


def _web(value: Any) -> str:
    """An http(s) address, else nothing: a card only opens a web page."""
    return value if isinstance(value, str) and _WEB_ADDRESS.match(value) else ""


def _optional(value: Any) -> str | None:
    return value if isinstance(value, str) and value else None


class JiraTrackerAdapter:
    """The project's Jira, with the caller's own token."""

    kind = "jira"
    #: Reading the issue and writing on it are the integration's, as the
    #: import's reading is (``shared_features/jira.py``).
    permission = "integration.read"
    comment_permission = "integration.read"

    async def available(self, db: AsyncSession, scope: ProjectScope) -> bool:
        row = await db.get(ProjectJiraConfig, scope.project_id)
        return row is not None and jira_site(row.site_url) is not None

    async def _call(
        self,
        db: AsyncSession,
        scope: ProjectScope,
        principal: Principal,
        operation: str,
        params: dict[str, Any],
    ) -> Any:
        settings = await call_settings(db, scope.project_id, principal)
        guard_offline(scope)
        return await run_operation(settings, operation, params)

    async def lookup(
        self, db: AsyncSession, scope: ProjectScope, principal: Principal, key: str
    ) -> Ticket:
        item = await self._call(db, scope, principal, "get_issue", {"issue_key": key})
        item = item if isinstance(item, dict) else {}
        found = item.get("id")
        return Ticket(
            tracker=self.kind,
            key=found.upper() if isinstance(found, str) and found else key,
            url=_web(item.get("url")),
            title=item.get("title") if isinstance(item.get("title"), str) else "",
            state=_optional(item.get("state")),
            type=_optional(item.get("workItemType")),
        )

    async def add_comment(
        self,
        db: AsyncSession,
        scope: ProjectScope,
        principal: Principal,
        key: str,
        text: str,
    ) -> str:
        answer = await self._call(
            db, scope, principal, "add_comment", {"issue_key": key, "text": text}
        )
        comment = answer.get("id") if isinstance(answer, dict) else None
        if not isinstance(comment, str) or not comment:
            raise ValueError("TRACKER_SAVE_FAILED")
        return comment

    async def delete_comment(
        self,
        db: AsyncSession,
        scope: ProjectScope,
        principal: Principal,
        key: str,
        comment_id: str,
    ) -> None:
        await self._call(
            db,
            scope,
            principal,
            "delete_comment",
            {"issue_key": key, "comment_id": comment_id},
        )
