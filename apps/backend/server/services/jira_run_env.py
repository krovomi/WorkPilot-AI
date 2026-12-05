"""Where a run's Jira is: the project's site, read with the starter's token.

A run already receives its starter's Jira token (``RUN_INTEGRATIONS``,
``JIRA_API_TOKEN``). With the server project's Jira configuration
(``project_jira_configs``) it also gets the site, its kind, the project key
and the Atlassian e-mail the token goes with, under the names the desktop
writes in a project's ``.env``: the agents' Jira MCP server and the Jira
connector then work in a server run as on the desktop. A site the operator
no longer allows (``server.forges.jira_site``) gives the run nothing.
"""

from __future__ import annotations

from server.db.models import ProjectJiraConfig, User
from server.forges import jira_site
from server.services.secrets import get_user_secret
from sqlalchemy.ext.asyncio import AsyncSession


async def jira_run_env(
    db: AsyncSession, project_id: str, user_id: str
) -> dict[str, str]:
    """``JIRA_URL``, ``JIRA_DEPLOYMENT``, ``JIRA_PROJECT_KEY`` and
    ``JIRA_EMAIL`` for a run of ``user_id`` on the project; empty without a
    usable configuration."""
    row = await db.get(ProjectJiraConfig, project_id)
    site = jira_site(row.site_url) if row is not None else None
    if row is None or site is None:
        return {}
    env = {"JIRA_URL": site, "JIRA_DEPLOYMENT": row.deployment}
    if row.project_key:
        env["JIRA_PROJECT_KEY"] = row.project_key
    email = await get_user_secret(db, user_id, "jira_email")
    if not email:
        user = await db.get(User, user_id)
        email = user.email if user is not None else ""
    if email:
        env["JIRA_EMAIL"] = email
    return env
