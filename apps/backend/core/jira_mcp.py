"""The Jira MCP server an agent gets, built from the project's Jira settings.

A project adds ``jira`` to an agent (``AGENT_MCP_<agent>_ADD``, the Agent
Tools screen); the server is then built from what the Jira settings already
hold, nothing typed twice:

* **Jira Cloud** (an ``*.atlassian.net`` site, or ``JIRA_DEPLOYMENT=cloud``):
  Atlassian's own remote server, ``https://mcp.atlassian.com/v2/mcp``, with
  the e-mail and API token in an ``Authorization: Basic`` header. Atlassian
  only takes a token **with scopes** there (``read:jira-work``…), and only
  once an organisation admin has allowed API-token authentication.
* **Jira Data Center / Server**: the community server ``mcp-atlassian``
  (sooperset, PyPI), pinned, run by ``uvx`` with the personal access token.
  It also serves Cloud when the official one is refused
  (``JIRA_MCP_SERVER=community``).

``JIRA_MCP_SERVER`` (``auto`` by default, ``official``, ``community``,
``off``) chooses. The server is **read-only** unless the project allows
writes (``JIRA_MCP_WRITE=true``): a ticket is outside content (rule S2), so
an agent that read one is not let to change Jira on its own. The community
server enforces it itself (``READ_ONLY_MODE``); for the official one only
the reading tools below are let through, on every path that can filter
them (the Claude SDK's allowed tools, the WorkPilot loop's bridge). A CLI
agent opens its servers itself and cannot be filtered: it gets the official
server only when writes are allowed.

The server receives only the variables it needs, never the backend's
environment. See docs/architecture/jira-integration.md.
"""

from __future__ import annotations

import base64
import logging
import os
from collections.abc import Mapping
from urllib.parse import urlparse

from foundation.platform import find_executable

logger = logging.getLogger(__name__)

SERVER_ID = "jira"
OFFICIAL_URL = "https://mcp.atlassian.com/v2/mcp"
#: The community server, pinned: a new release is a reviewed change here.
COMMUNITY_PACKAGE = "mcp-atlassian==0.24.8"
MODES = ("auto", "official", "community", "off")
#: The mark a bridged entry carries: not a custom server, so not pinned
#: (`mcp_pins`) but filtered by `allowed_tool`.
BUILTIN_MARK = "workpilot_builtin"

_CLOUD_HOST_SUFFIXES = (".atlassian.net", ".jira.com", ".jira-dev.com")

#: The official server's tools that only read (Atlassian's « Supported
#: tools », December 2026, and the names it used before). A tool it adds
#: later stays out until it is named here.
OFFICIAL_READ_TOOLS = frozenset(
    {
        "atlassianUserInfo",
        "getAccessibleAtlassianResources",
        "search",
        "fetch",
        "discover",
        "executeRead",
        "getJiraIssue",
        "searchJiraIssuesUsingJql",
        "listJiraProjects",
        "getVisibleJiraProjects",
        "listJiraProjectIssueTypesMetadata",
        "getJiraProjectIssueTypesMetadata",
        "getJiraIssueTypeMetaWithFields",
        "listJiraIssueTransitions",
        "getTransitionsForJiraIssue",
        "listJiraIssueLinkTypes",
        "getIssueLinkTypes",
        "listJiraIssueRemoteIssueLinks",
        "getJiraIssueRemoteIssueLinks",
        "listJiraIssueComments",
        "listJiraIssueChangelogs",
        "listJiraIssueWorklogs",
        "lookupJiraAccountId",
        "getJiraCurrentUser",
        "getJiraUser",
        "listJiraStatuses",
        "listJiraProjectComponents",
        "getJiraProjectVersions",
        "listJiraBoards",
        "getJiraBoardConfig",
        "getJiraBoardIssueData",
        "getJiraBoardSprintData",
        "listJiraBoardSprints",
        "listJiraFilters",
        "downloadJiraIssueAttachment",
    }
)


def is_cloud_address(url: str) -> bool:
    """Whether an address is a site Atlassian hosts (the connector's own rule,
    ``src/connectors/jira/client.py``, which this layer cannot import)."""
    host = (urlparse(url).hostname or "").lower()
    return host.endswith(_CLOUD_HOST_SUFFIXES)


def _env(env: Mapping[str, str] | None) -> Mapping[str, str]:
    return os.environ if env is None else env


def _on(value: str | None) -> bool:
    return str(value or "").strip().lower() in ("1", "true", "yes", "on")


def _flavour(env: Mapping[str, str]) -> tuple[str, str, bool] | None:
    """(url, server, cloud) for a configured Jira, or None."""
    mode = str(env.get("JIRA_MCP_SERVER") or "auto").strip().lower()
    if mode not in MODES:
        mode = "auto"
    if mode == "off" or str(env.get("JIRA_ENABLED", "")).strip().lower() == "false":
        return None
    url = (
        str(env.get("JIRA_URL") or env.get("JIRA_INSTANCE_URL") or "")
        .strip()
        .rstrip("/")
    )
    if urlparse(url).scheme not in ("http", "https") or not urlparse(url).hostname:
        return None
    if not env.get("JIRA_API_TOKEN"):
        return None
    deployment = str(env.get("JIRA_DEPLOYMENT") or "auto").strip().lower()
    cloud = deployment == "cloud" or (
        deployment != "datacenter" and is_cloud_address(url)
    )
    if cloud and not str(env.get("JIRA_EMAIL") or "").strip():
        return None
    if mode == "auto":
        mode = "official" if cloud else "community"
    if mode == "official" and not cloud:
        logger.warning("[jira-mcp] Atlassian's MCP server serves Jira Cloud only")
        return None
    return url, mode, cloud


def writes_allowed(env: Mapping[str, str] | None = None) -> bool:
    return _on(_env(env).get("JIRA_MCP_WRITE"))


def server_kind(env: Mapping[str, str] | None = None) -> str | None:
    """``official``, ``community``, or None when no server is built."""
    flavour = _flavour(_env(env))
    return flavour[1] if flavour else None


def sdk_server(env: Mapping[str, str] | None = None) -> dict | None:
    """The server as the Claude SDK starts it, or None (not configured, off,
    or ``uvx`` missing for the community server)."""
    values = _env(env)
    flavour = _flavour(values)
    if not flavour:
        return None
    url, mode, cloud = flavour
    token = str(values.get("JIRA_API_TOKEN"))
    if mode == "official":
        email = str(values.get("JIRA_EMAIL")).strip()
        basic = base64.b64encode(f"{email}:{token}".encode()).decode("ascii")
        return {
            "type": "http",
            "url": OFFICIAL_URL,
            "headers": {"Authorization": f"Basic {basic}"},
        }
    if not find_executable("uvx"):
        logger.warning("[jira-mcp] mcp-atlassian needs uv (uvx): Jira MCP not started")
        return None
    server_env = {
        "JIRA_URL": url,
        "TOOLSETS": "default",
        "READ_ONLY_MODE": "false" if writes_allowed(values) else "true",
    }
    if cloud:
        server_env["JIRA_USERNAME"] = str(values.get("JIRA_EMAIL")).strip()
        server_env["JIRA_API_TOKEN"] = token
    else:
        server_env["JIRA_PERSONAL_TOKEN"] = token
    if key := str(values.get("JIRA_PROJECT_KEY") or "").strip():
        server_env["JIRA_PROJECTS_FILTER"] = key
    return {"command": "uvx", "args": [COMMUNITY_PACKAGE], "env": server_env}


def sdk_allowed_tools(env: Mapping[str, str] | None = None) -> list[str]:
    """The Claude SDK allow rules for the server's tools."""
    kind = server_kind(env)
    if kind is None:
        return []
    if kind == "community" or writes_allowed(env):
        return [f"mcp__{SERVER_ID}__*"]
    return sorted(f"mcp__{SERVER_ID}__{name}" for name in OFFICIAL_READ_TOOLS)


def bridge_entry(env: Mapping[str, str] | None = None) -> dict | None:
    """The server as a ``CUSTOM_MCP_SERVERS``-shaped entry, for the WorkPilot
    loop and the CLI agents, marked as WorkPilot's own (`BUILTIN_MARK`)."""
    server = sdk_server(env)
    if server is None:
        return None
    entry = {"id": SERVER_ID, "name": "Jira", BUILTIN_MARK: True, **server}
    if "url" in server:
        entry["type"] = "http"
    else:
        entry["type"] = "command"
    return entry


def is_builtin(entry: Mapping[str, object]) -> bool:
    return entry.get(BUILTIN_MARK) is True and entry.get("id") == SERVER_ID


def allowed_tool(
    name: str, entry: Mapping[str, object], env: Mapping[str, str] | None = None
) -> bool:
    """Whether the bridge may hand one of the server's tools to the model."""
    if entry.get("type") == "command" or writes_allowed(env):
        # The community server holds READ_ONLY_MODE itself.
        return True
    return name in OFFICIAL_READ_TOOLS


def cli_safe(entry: Mapping[str, object], env: Mapping[str, str] | None = None) -> bool:
    """Whether a CLI agent, which no one can filter, may open the server."""
    return entry.get("type") == "command" or writes_allowed(env)
