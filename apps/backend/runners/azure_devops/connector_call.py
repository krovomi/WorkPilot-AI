"""
Azure DevOps connector calls made by the desktop app
=====================================================

One call per run, its answer printed as one JSON line: ``{"data": ...}`` or
``{"error": "..."}`` (exit code 1). The app passes every value as an
argument, never as part of a script:

    python connector_call.py <connectors_root> <project_dir> <operation> <params_json>

``connectors_root`` holds the shared ``src/connectors`` package,
``project_dir`` is the project folder whose git remote names the Azure
DevOps project and repository. The credentials come from the environment
(``AZURE_DEVOPS_PAT``, ``AZURE_DEVOPS_ORG_URL``) with the configured project
(``AZURE_DEVOPS_PROJECT``) as a fallback for the remote.

A card linked to a work item by hand names itself there by one discussion
comment: ``add_comment`` (plain text, escaped by the connector so that it
renders as written) and ``delete_comment`` when the card is unlinked
(docs/architecture/tracker-links.md).
"""

from __future__ import annotations

import json
import os
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import quote

BACKEND_DIR = Path(__file__).resolve().parent.parent.parent

OPERATIONS = (
    "test_connection",
    "list_work_items",
    "get_work_item",
    "list_repositories",
    "detect_repository",
    "add_comment",
    "delete_comment",
)

#: Azure DevOps ids (work items, comments) are 32-bit.
MAX_ID = 2**31 - 1
#: The longest comment the app writes.
MAX_COMMENT = 4000
#: Control characters a comment never carries (line breaks stay).
_CONTROL = re.compile(r"[\x00-\x09\x0b-\x1f\x7f]")


class CallError(Exception):
    """An answer the app shows as is."""


@dataclass
class FallbackSettings:
    """The connector settings, when the shared package ships without them."""

    pat: str
    organization_url: str
    project: str | None = None
    repository: str | None = None


def _settings_class() -> type:
    try:
        from src.config.settings import Settings
    except ImportError:
        return FallbackSettings
    return Settings


def _web_url(item_id: Any, project: str | None) -> str | None:
    """The work item's page in Azure Boards (``url`` is its REST address)."""
    org_url = (os.environ.get("AZURE_DEVOPS_ORG_URL") or "").rstrip("/")
    if not project or not org_url or not isinstance(item_id, int):
        return None
    return f"{org_url}/{quote(project, safe='')}/_workitems/edit/{item_id}"


def _positive_id(value: Any, what: str) -> int:
    if isinstance(value, bool):
        raise CallError(f"Invalid {what}")
    try:
        number = int(str(value).strip())
    except ValueError:
        raise CallError(f"Invalid {what}") from None
    if not 0 < number <= MAX_ID:
        raise CallError(f"Invalid {what}")
    return number


def _comment_text(value: Any) -> str:
    text = _CONTROL.sub(" ", value if isinstance(value, str) else "").strip()
    if not text or len(text) > MAX_COMMENT:
        raise CallError("Invalid comment")
    return text


def _work_item(item: Any, project: str | None = None) -> dict[str, Any]:
    created = item.created_date
    return {
        "id": item.id,
        "title": item.title,
        "description": item.description,
        "state": item.state,
        "workItemType": item.work_item_type,
        "assignedTo": item.assigned_to,
        "tags": item.tags,
        "priority": item.priority,
        "createdDate": created.isoformat()
        if hasattr(created, "isoformat")
        else created,
        "areaPath": item.area_path,
        "iterationPath": item.iteration_path,
        "url": item.url,
        "webUrl": _web_url(item.id, project),
        "acceptanceCriteria": item.acceptance_criteria,
    }


def _project(project_dir: Path) -> str | None:
    """The Azure DevOps project of the git remote, else the configured one."""
    from foundation.git_provider import extract_azure_devops_project

    return (
        extract_azure_devops_project(project_dir)
        or os.environ.get("AZURE_DEVOPS_PROJECT")
        or None
    )


def _connector(project: str | None) -> Any:
    pat = os.environ.get("AZURE_DEVOPS_PAT")
    org_url = os.environ.get("AZURE_DEVOPS_ORG_URL")
    if not pat or not org_url:
        raise CallError("Azure DevOps not configured")
    from src.connectors.azure_devops import AzureDevOpsConnector

    connector = AzureDevOpsConnector(
        _settings_class()(pat=pat, organization_url=org_url, project=project)
    )
    connector.connect()
    return connector


def _test_connection(project: str | None) -> Any:
    from msrest.exceptions import ClientException

    connector = _connector(project)
    info = connector.get_connection_info()
    if project:
        try:
            core_client = connector._client._connection.clients.get_core_client()
            core_client.get_project(project)
        except ClientException as error:
            message = str(error)
            if "TF200016" in message or "does not exist" in message.lower():
                raise CallError(
                    f"Project not found: '{project}'. Verify the project name matches "
                    "exactly (case-sensitive) on your Azure DevOps organization."
                ) from error
            raise CallError(f"Cannot access project '{project}': {message}") from error
    return info


def call(project_dir: Path, operation: str, params: dict[str, Any]) -> Any:
    """Runs one operation and gives its data; a `CallError` is the answer."""
    if operation not in OPERATIONS:
        raise CallError(f"Unknown operation: {operation}")
    if operation == "detect_repository":
        from foundation.git_provider import extract_azure_devops_repository

        return {"repository": extract_azure_devops_repository(project_dir)}

    project = _project(project_dir)
    if operation == "test_connection":
        return _test_connection(project)
    if operation == "list_repositories":
        if not project:
            raise CallError("Project name is required to list repositories")
        return [
            {
                "id": repo.id,
                "name": repo.name,
                "project": repo.project,
                "defaultBranch": repo.default_branch,
                "webUrl": repo.web_url,
            }
            for repo in _connector(project).list_repositories(project)
        ]
    if operation in ("add_comment", "delete_comment"):
        return _comment_call(project, operation, params)
    connector = _connector(project)
    if operation == "get_work_item":
        item = connector.get_item(project=project, item_id=int(params["work_item_id"]))
        return _work_item(item, project)
    items = connector.list_backlog_items(
        project, params.get("item_types"), int(params.get("max_items", 100))
    )
    return [_work_item(item, project) for item in items]


def _comment_call(project: str | None, operation: str, params: dict[str, Any]) -> Any:
    """Writes or removes the comment that names a card on its work item."""
    work_item_id = _positive_id(params.get("work_item_id"), "work item")
    if operation == "add_comment":
        text = _comment_text(params.get("text"))
        comment_id = None
    else:
        text = ""
        comment_id = _positive_id(params.get("comment_id"), "comment")
    if not project:
        raise CallError("Project name is required to comment a work item")
    connector = _connector(project)
    if comment_id is None:
        return {"id": str(connector.add_text_comment(project, work_item_id, text))}
    return {"deleted": connector.delete_comment(project, work_item_id, comment_id)}


def _answerable_errors() -> tuple[type[BaseException], ...]:
    """What a call can fail with that the app shows as a message (anything else is a traceback)."""
    from msrest.exceptions import ClientException

    from src.connectors.azure_devops.exceptions import AzureDevOpsError

    return (CallError, AzureDevOpsError, ClientException, ValueError, KeyError, OSError)


def main(argv: list[str]) -> int:
    if len(argv) != 4:
        print(
            json.dumps(
                {
                    "error": "usage: connector_call.py <connectors_root> <project_dir> <operation> <params_json>"
                }
            )
        )
        return 1
    connectors_root, project_dir, operation, params_json = argv
    # The shared package first, apps/backend last (foundation.git_provider).
    sys.path.insert(0, connectors_root)
    sys.path.append(str(BACKEND_DIR))
    try:
        params = json.loads(params_json)
        if not isinstance(params, dict):
            raise CallError("params must be a JSON object")
        data = call(Path(project_dir), operation, params)
    except _answerable_errors() as error:
        print(json.dumps({"error": str(error)}))
        return 1
    print(json.dumps({"data": data}))
    return 0


if __name__ == "__main__":
    sys.path.append(str(BACKEND_DIR))
    from foundation.log_redaction import install_global_redaction

    install_global_redaction()
    sys.exit(main(sys.argv[1:]))
