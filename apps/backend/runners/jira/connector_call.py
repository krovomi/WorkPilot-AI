"""
Jira connector calls made by the desktop app
============================================

One call per run, its answer printed as one JSON line: ``{"data": ...}``, or
``{"error": "...", "code": "..."}`` with exit code 1. The app passes every
value as an argument, never as part of a script:

    python connector_call.py <connectors_root> <operation> <params_json>

``connectors_root`` holds the shared ``src/connectors`` package. The
credentials come from the environment only (``JIRA_URL``, ``JIRA_EMAIL``,
``JIRA_API_TOKEN``), with the project's default key in ``JIRA_PROJECT_KEY``.

``code`` names what went wrong in words the app translates
(``JIRA_AUTH_FAILED``, ``JIRA_UNREACHABLE``…); ``JIRA_API_ERROR`` carries
Jira's own message.
"""

from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path
from typing import Any

BACKEND_DIR = Path(__file__).resolve().parent.parent.parent

OPERATIONS = ("test_connection", "list_issues", "get_issue")

#: A Jira project key: a letter, then letters, digits or underscores.
PROJECT_KEY = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,254}$")
#: An issue key: a project key, a dash, the issue number.
ISSUE_KEY = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,254}-\d{1,18}$")
#: More issues than one list reads.
MAX_ISSUES = 1000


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


def _connector() -> tuple[Any, str]:
    """A connected connector and the instance address it reads."""
    url = os.environ.get("JIRA_URL", "").strip().rstrip("/")
    email = os.environ.get("JIRA_EMAIL", "").strip()
    token = os.environ.get("JIRA_API_TOKEN", "")
    if not url or not email or not token:
        raise CallError("JIRA_NOT_CONFIGURED", "Jira not configured")
    from src.connectors.jira.client import JiraClient
    from src.connectors.jira.connector import JiraConnector

    client = JiraClient(base_url=url, email=email, token=token)
    client.connect()
    return JiraConnector(client), url


def _work_item(issue: Any, url: str) -> dict[str, Any]:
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
    }


def _wanted(value: Any) -> int:
    try:
        wanted = int(value if value is not None else 100)
    except (TypeError, ValueError) as error:
        raise CallError("JIRA_API_ERROR", "max_results must be a number") from error
    return max(1, min(wanted, MAX_ISSUES))


def call(operation: str, params: dict[str, Any]) -> Any:
    """Runs one operation and gives its data; a `CallError` is the answer.

    Every value is checked before Jira is contacted.
    """
    if operation not in OPERATIONS:
        raise CallError("JIRA_API_ERROR", f"Unknown operation: {operation}")
    default_key = _project_key(os.environ.get("JIRA_PROJECT_KEY"))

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

    key = _project_key(params.get("project_key")) or default_key
    if not key:
        raise CallError("JIRA_PROJECT_KEY_REQUIRED", "Jira project key is required")
    wanted = _wanted(params.get("max_results"))
    connector, url = _connector()
    return [
        _work_item(issue, url)
        for issue in connector.search_issues(key, max_results=wanted)
    ]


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
