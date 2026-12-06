"""
Jira connector calls made by the desktop app
============================================

One call per run, its answer printed as one JSON line: ``{"data": ...}``, or
``{"error": "...", "code": "..."}`` with exit code 1. The app passes every
value as an argument, never as part of a script:

    python connector_call.py <connectors_root> <operation> <params_json>

``connectors_root`` holds the shared ``src/connectors`` package. The
credentials come from the environment only (``JIRA_URL``, ``JIRA_EMAIL``,
``JIRA_API_TOKEN``, ``JIRA_DEPLOYMENT`` and ``JIRA_CLOUD_ID``), with the
project's default key in ``JIRA_PROJECT_KEY``. Jira Data Center needs no
e-mail: its personal access token is enough.

Besides reading (``test_connection``, ``list_issues``, ``search_issues``,
``get_issue``, ``get_issues``, ``get_image_attachments``, ``project_meta``),
it writes a card's progress back to its issue:
``list_statuses`` (the choices the settings offer), ``link_pull_request``
(the PR linked from the issue, commented once when asked) and ``move_issue``
(the transition that leads to a status id). A card linked to an issue by
hand names itself there by one comment: ``add_comment`` (plain text, written
as is) and ``delete_comment`` when the card is unlinked.

The team server calls the same operations in its own process, with a
project's settings and the member's own token instead of the environment
(``call_with``): every ``JIRA_*`` value is read through ``_setting``.

``code`` names what went wrong in words the app translates
(``JIRA_AUTH_FAILED``, ``JIRA_UNREACHABLE``…); ``JIRA_API_ERROR`` carries
Jira's own message.
"""

from __future__ import annotations

import base64
import json
import os
import re
import sys
from collections.abc import Mapping
from contextvars import ContextVar
from pathlib import Path
from typing import Any

BACKEND_DIR = Path(__file__).resolve().parent.parent.parent

OPERATIONS = (
    "test_connection",
    "list_issues",
    "get_issue",
    "get_image_attachments",
    "list_statuses",
    "link_pull_request",
    "move_issue",
    "search_issues",
    "get_issues",
    "project_meta",
    "add_comment",
    "delete_comment",
)

#: A Jira project key: a letter, then letters, digits or underscores.
PROJECT_KEY = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,254}$")
#: An issue key: a project key, a dash, the issue number.
ISSUE_KEY = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,254}-\d{1,18}$")
#: More issues than one list reads.
MAX_ISSUES = 1000
#: Issues one search page holds, and keys one refresh reads.
MAX_PAGE = 100
MAX_KEYS = 100
#: A page cursor: Jira Cloud's ``nextPageToken`` or a Data Center offset.
CURSOR = re.compile(r"^[\x21-\x7e]{1,4096}$")
#: Image attachments copied into an imported task: the types the app writes,
#: the size cap of the Azure DevOps inlined attachments, at most ten.
IMAGE_TYPES = frozenset(
    {"image/png", "image/jpeg", "image/jpg", "image/gif", "image/webp", "image/svg+xml"}
)
MAX_IMAGE_BYTES = 5 * 1024 * 1024
MAX_IMAGES = 10
#: A pull request address: http(s), no space, nothing that ends a wiki-markup
#: link (``[``, ``]``, ``|``) or an HTML attribute.
PR_URL = re.compile(r"^https?://[^\s\[\]|<>\"'`\\]{1,2000}$")
#: A Jira status id.
STATUS_ID = re.compile(r"^\d{1,18}$")
#: A Jira comment id.
COMMENT_ID = re.compile(r"^\d{1,18}$")
#: The longest comment the app writes.
MAX_COMMENT = 4000
#: Control characters other than the line feed.
_CONTROL = re.compile(r"[\x00-\x09\x0b-\x1f\x7f]")
#: The comment under the PR link, in the app's language.
PR_COMMENT = {
    "en": "Pull request opened by WorkPilot AI:",
    "fr": "Pull request ouverte par WorkPilot AI :",
}


#: The settings of the call in progress when the server makes it; None reads
#: the environment (the desktop app's run of this script).
_SETTINGS: ContextVar[Mapping[str, str] | None] = ContextVar(
    "jira_settings", default=None
)


def _setting(name: str) -> str:
    """A ``JIRA_*`` value: from the server's settings for this call, else the
    environment. With server settings the environment is never read."""
    settings = _SETTINGS.get()
    value = settings.get(name) if settings is not None else os.environ.get(name)
    return value if isinstance(value, str) else ""


class CallError(Exception):
    """An answer the app shows, by its code."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def _project_key(value: Any) -> str | None:
    """The key, upper case, or None when there is none; a malformed one is refused."""
    if value in (None, ""):
        return None
    key = str(value).strip()
    if not PROJECT_KEY.match(key):
        raise CallError("JIRA_INVALID_PROJECT_KEY", f"Invalid Jira project key: {key}")
    return key.upper()


def _issue_key(value: Any) -> str:
    key = str(value or "").strip()
    if not ISSUE_KEY.match(key):
        raise CallError("JIRA_INVALID_ISSUE_KEY", f"Invalid Jira issue key: {key}")
    return key.upper()


def _pr_url(value: Any) -> str:
    url = str(value or "").strip()
    if not PR_URL.match(url):
        raise CallError("JIRA_API_ERROR", "Invalid pull request address")
    return url


def _status_id(value: Any) -> str:
    status = str(value or "").strip()
    if not STATUS_ID.match(status):
        raise CallError("JIRA_API_ERROR", "Invalid Jira status")
    return status


def _comment_text(value: Any) -> str:
    text = _CONTROL.sub(" ", str(value or "")).strip()
    if not text or len(text) > MAX_COMMENT:
        raise CallError("JIRA_API_ERROR", "Invalid comment")
    return text


def _comment_id(value: Any) -> str:
    comment = str(value or "").strip()
    if not COMMENT_ID.match(comment):
        raise CallError("JIRA_API_ERROR", "Invalid Jira comment")
    return comment


def _link_pull_request(connector: Any, issue_key: str, params: dict[str, Any]) -> Any:
    """Links the PR from the issue; comments it once when asked."""
    url = _pr_url(params.get("pr_url"))
    title = " ".join(str(params.get("title") or "").split())[:200] or url
    connector.add_remote_link(issue_key, url, title)
    commented = params.get("comment") is True
    if commented:
        language = "fr" if params.get("language") == "fr" else "en"
        connector.add_link_comment(issue_key, PR_COMMENT[language], url)
    return {"linked": True, "commented": commented}


def _connector() -> tuple[Any, str]:
    """A connected connector and the site address its links point to."""
    from src.connectors.jira.client import DEPLOYMENTS, JiraClient, is_cloud_address
    from src.connectors.jira.connector import JiraConnector

    url = _setting("JIRA_URL").strip().rstrip("/")
    email = _setting("JIRA_EMAIL").strip()
    token = _setting("JIRA_API_TOKEN")
    deployment = _setting("JIRA_DEPLOYMENT").strip().lower() or "auto"
    if deployment not in DEPLOYMENTS:
        deployment = "auto"
    cloud = deployment == "cloud" or (deployment == "auto" and is_cloud_address(url))
    if not url or not token or (cloud and not email):
        raise CallError("JIRA_NOT_CONFIGURED", "Jira not configured")

    client = JiraClient(
        base_url=url,
        email=email,
        token=token,
        deployment=deployment,
        cloud_id=_setting("JIRA_CLOUD_ID").strip() or None,
    )
    client.connect()
    return JiraConnector(client), client.site_url


def _image_attachments(connector: Any, issue_key: str) -> list[dict[str, Any]]:
    """The issue's images, base64. An image that does not download is skipped."""
    images: list[dict[str, Any]] = []
    for entry in connector.get_attachments(issue_key):
        mime_type = str(entry.get("mimeType") or "").lower()
        filename = str(entry.get("filename") or "")
        content = str(entry.get("content") or "")
        try:
            size = int(entry.get("size") or 0)
        except (TypeError, ValueError):
            continue
        if mime_type not in IMAGE_TYPES or not filename or not content:
            continue
        if size <= 0 or size > MAX_IMAGE_BYTES:
            continue
        data = connector.download_attachment(content, MAX_IMAGE_BYTES)
        if not data:
            continue
        images.append(
            {
                "filename": filename,
                "mimeType": "image/jpeg" if mime_type == "image/jpg" else mime_type,
                "size": len(data),
                "data": base64.b64encode(data).decode("ascii"),
            }
        )
        if len(images) >= MAX_IMAGES:
            break
    return images


def _work_item(issue: Any, url: str) -> dict[str, Any]:
    parent = (
        {key: issue.parent[key] for key in ("key", "summary", "type")}
        if issue.parent
        else None
    )
    return {
        "id": issue.key,
        "title": issue.summary,
        "description": issue.description,
        "state": issue.status.name,
        "stateCategory": issue.status.category or None,
        "workItemType": issue.issue_type,
        "assignedTo": issue.assignee.display_name if issue.assignee else None,
        "tags": issue.labels,
        "priority": issue.priority,
        "createdDate": issue.created.isoformat() if issue.created else None,
        "projectKey": issue.project_key,
        "url": f"{url}/browse/{issue.key}",
        "acceptanceCriteria": issue.acceptance_criteria or None,
        "updatedDate": issue.updated.isoformat() if issue.updated else None,
        "components": issue.components,
        "storyPoints": issue.story_points,
        "sprints": issue.sprints,
        "parent": parent,
        "epic": issue.epic,
        "timeSpentSeconds": issue.time_spent_seconds,
    }


def _wanted(value: Any) -> int:
    try:
        wanted = int(value if value is not None else 100)
    except (TypeError, ValueError) as error:
        raise CallError("JIRA_API_ERROR", "max_results must be a number") from error
    return max(1, min(wanted, MAX_ISSUES))


def _flag(params: dict[str, Any], name: str) -> bool:
    value = params.get(name, False)
    if not isinstance(value, bool):
        raise CallError("JIRA_INVALID_QUERY", f"{name} must be true or false")
    return value


def _texts(params: dict[str, Any], name: str) -> list[str]:
    value = params.get(name) or []
    if not isinstance(value, list) or not all(isinstance(v, str) for v in value):
        raise CallError("JIRA_INVALID_QUERY", f"{name} must be a list of names")
    return value


def _text_param(params: dict[str, Any], name: str) -> str:
    value = params.get(name) or ""
    if not isinstance(value, str):
        raise CallError("JIRA_INVALID_QUERY", f"{name} must be text")
    return value


def _search(params: dict[str, Any], default_key: str | None) -> dict[str, Any]:
    """One page of the import panel's search (`src/connectors/jira/jql.py`)."""
    from src.connectors.jira.jql import InvalidSearch, Search, build_jql

    key = _project_key(params.get("project_key")) or default_key
    if not key:
        raise CallError("JIRA_PROJECT_KEY_REQUIRED", "Jira project key is required")
    cursor = params.get("cursor")
    if cursor is not None and (not isinstance(cursor, str) or not CURSOR.match(cursor)):
        raise CallError("JIRA_INVALID_QUERY", "Invalid page cursor")
    search = Search(
        text=_text_param(params, "text"),
        jql=_text_param(params, "jql"),
        mine=_flag(params, "mine"),
        current_sprint=_flag(params, "current_sprint"),
        open_only=_flag(params, "open_only"),
        types=_texts(params, "types"),
        statuses=_texts(params, "statuses"),
    )
    try:
        jql = build_jql(key, search)
    except InvalidSearch as error:
        raise CallError("JIRA_INVALID_QUERY", str(error)) from error
    size = max(1, min(_wanted(params.get("max_results")), MAX_PAGE))
    connector, url = _connector()
    issues, following = connector.search_page(jql, size, cursor)
    return {"items": [_work_item(i, url) for i in issues], "next": following}


def _issue_keys(value: Any) -> list[str]:
    if not isinstance(value, list) or not value or len(value) > MAX_KEYS:
        raise CallError("JIRA_INVALID_ISSUE_KEY", f"1 to {MAX_KEYS} issue keys")
    keys: list[str] = []
    for raw in value:
        key = _issue_key(raw)
        if key not in keys:
            keys.append(key)
    return keys


def call(operation: str, params: dict[str, Any]) -> Any:
    """Runs one operation and gives its data; a `CallError` is the answer.

    Every value is checked before Jira is contacted.
    """
    if operation not in OPERATIONS:
        raise CallError("JIRA_API_ERROR", f"Unknown operation: {operation}")
    default_key = _project_key(_setting("JIRA_PROJECT_KEY"))

    if operation == "test_connection":
        connector, url = _connector()
        if default_key:
            # The settings name a project: it must be one this account sees.
            connector.get_project(default_key)
        return {"instanceUrl": url, "projectKey": default_key}

    if operation == "get_issue":
        issue_key = _issue_key(params.get("issue_key"))
        connector, url = _connector()
        return _work_item(connector.get_issue(issue_key), url)

    if operation == "get_image_attachments":
        issue_key = _issue_key(params.get("issue_key"))
        connector, _url = _connector()
        return _image_attachments(connector, issue_key)

    if operation == "link_pull_request":
        issue_key = _issue_key(params.get("issue_key"))
        _pr_url(params.get("pr_url"))
        connector, _url = _connector()
        return _link_pull_request(connector, issue_key, params)

    if operation == "add_comment":
        issue_key = _issue_key(params.get("issue_key"))
        text = _comment_text(params.get("text"))
        connector, _url = _connector()
        return {"id": connector.add_text_comment(issue_key, text)}

    if operation == "delete_comment":
        issue_key = _issue_key(params.get("issue_key"))
        comment_id = _comment_id(params.get("comment_id"))
        connector, _url = _connector()
        return {"deleted": connector.delete_comment(issue_key, comment_id)}

    if operation == "move_issue":
        issue_key = _issue_key(params.get("issue_key"))
        status_id = _status_id(params.get("status_id"))
        connector, _url = _connector()
        return connector.move_to_status(issue_key, status_id)

    if operation == "search_issues":
        return _search(params, default_key)

    if operation == "get_issues":
        issue_keys = _issue_keys(params.get("issue_keys"))
        connector, url = _connector()
        found, missing = connector.get_issues(issue_keys)
        return {"items": [_work_item(i, url) for i in found], "missing": missing}

    key = _project_key(params.get("project_key")) or default_key
    if not key:
        raise CallError("JIRA_PROJECT_KEY_REQUIRED", "Jira project key is required")

    if operation == "list_statuses":
        connector, _url = _connector()
        return [
            {"id": s.status_id, "name": s.name, "category": s.category or None}
            for s in connector.list_statuses(key)
        ]

    if operation == "project_meta":
        connector, _url = _connector()
        return connector.project_meta(key)

    wanted = _wanted(params.get("max_results"))
    connector, url = _connector()
    return [
        _work_item(issue, url)
        for issue in connector.search_issues(key, max_results=wanted)
    ]


def call_with(
    settings: Mapping[str, str], operation: str, params: dict[str, Any]
) -> Any:
    """``call`` with ``settings`` in place of the environment: the team
    server's way in, one project's Jira and one member's token per call."""
    token = _SETTINGS.set(dict(settings))
    try:
        return call(operation, params)
    finally:
        _SETTINGS.reset(token)


def code_of(error: BaseException) -> str:
    """The code the app translates for an error a call raised."""
    return _code_of(error)


def answerable_errors() -> tuple[type[BaseException], ...]:
    """What a call can fail with that is answered by its code."""
    return _answerable_errors()


def _code_of(error: BaseException) -> str:
    from src.connectors.jira.exceptions import (
        JiraAPIError,
        JiraAuthenticationError,
        JiraIssueNotFoundError,
        JiraProjectNotFoundError,
    )

    if isinstance(error, CallError):
        return error.code
    if isinstance(error, JiraAuthenticationError):
        return "JIRA_AUTH_FAILED"
    if isinstance(error, JiraIssueNotFoundError):
        return "JIRA_ISSUE_NOT_FOUND"
    if isinstance(error, JiraProjectNotFoundError):
        return "JIRA_PROJECT_NOT_FOUND"
    if isinstance(error, JiraAPIError):
        if not error.status_code:
            return "JIRA_UNREACHABLE"
        # A search on a key Jira does not know: "The value 'X' does not exist
        # for the field 'project'."
        if error.status_code == 400 and "field 'project'" in str(error):
            return "JIRA_PROJECT_NOT_FOUND"
    return "JIRA_API_ERROR"


def _answerable_errors() -> tuple[type[BaseException], ...]:
    """What a call can fail with that the app shows as a message (anything else is a traceback)."""
    from src.connectors.jira.exceptions import JiraError

    return (CallError, JiraError, ValueError, KeyError, OSError)


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        print(
            json.dumps(
                {
                    "error": "usage: connector_call.py <connectors_root> <operation> <params_json>",
                    "code": "JIRA_API_ERROR",
                }
            )
        )
        return 1
    connectors_root, operation, params_json = argv
    sys.path.insert(0, connectors_root)
    try:
        params = json.loads(params_json)
        if not isinstance(params, dict):
            raise CallError("JIRA_API_ERROR", "params must be a JSON object")
        data = call(operation, params)
    except _answerable_errors() as error:
        print(json.dumps({"error": str(error), "code": _code_of(error)}))
        return 1
    print(json.dumps({"data": data}))
    return 0


if __name__ == "__main__":
    sys.path.append(str(BACKEND_DIR))
    from foundation.log_redaction import install_global_redaction

    install_global_redaction()
    sys.exit(main(sys.argv[1:]))
