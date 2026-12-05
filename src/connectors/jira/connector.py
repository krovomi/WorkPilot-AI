"""Jira connector — High-level interface for issue tracking integration.

Provides methods for listing projects, importing/creating issues,
synchronizing statuses bidirectionally, and managing transitions
with Jira Cloud.

Example:
    >>> from src.connectors.jira import JiraConnector
    >>> connector = JiraConnector.from_env()
    >>> projects = connector.list_projects()
    >>> issues = connector.search_issues("PROJ", "status = 'To Do'")
"""

import logging
from typing import Any

from src.connectors.jira.agile_fields import (
    AgileFieldIds,
    detect_field_ids,
    is_epic,
    read_sprints,
    read_story_points,
)
from src.connectors.jira.client import JiraClient
from src.connectors.jira.exceptions import JiraIssueNotFoundError
from src.connectors.jira.jql import quote
from src.connectors.jira.models import (
    JiraComment,
    JiraIssue,
    JiraProject,
    JiraStatus,
    JiraTransition,
    _extract_adf_text,
)

logger = logging.getLogger(__name__)

# Default fields to retrieve for issues
DEFAULT_FIELDS = [
    "summary",
    "description",
    "status",
    "priority",
    "assignee",
    "reporter",
    "issuetype",
    "labels",
    "created",
    "updated",
    "project",
    "components",
    "parent",
]

# Mapping from WorkPilot statuses to Jira status categories
STATUS_MAPPING_TO_JIRA = {
    "todo": "To Do",
    "in_progress": "In Progress",
    "review": "In Review",
    "done": "Done",
}

STATUS_MAPPING_FROM_JIRA = {
    "new": "todo",
    "indeterminate": "in_progress",
    "done": "done",
}


class JiraConnector:
    """Unified connector for Jira Cloud issue tracking integration.

    Provides high-level methods for interacting with Jira including
    project listing, issue import/creation, bidirectional status sync,
    and transition management.

    Attributes:
        _client: The underlying Jira HTTP client.

    Example:
        >>> connector = JiraConnector.from_env()
        >>> projects = connector.list_projects()
        >>> for p in projects:
        ...     print(f"{p.key}: {p.name}")
    """

    def __init__(self, client: JiraClient) -> None:
        """Initialize the Jira connector.

        Args:
            client: A JiraClient instance. Does not need to be
                connected yet — call ``connect()`` to authenticate.
        """
        self._client = client
        self._field_ids: AgileFieldIds | None = None

    @classmethod
    def from_env(cls) -> "JiraConnector":
        """Create a connector from environment variables and connect.

        Reads ``JIRA_URL``, ``JIRA_EMAIL``, and ``JIRA_API_TOKEN``
        from the environment, creates and connects the client.

        Returns:
            A connected JiraConnector instance.

        Raises:
            JiraConfigurationError: If required env vars are missing.
            JiraAuthenticationError: If authentication fails.
        """
        client = JiraClient.from_env()
        return cls(client)

    def connect(self) -> None:
        """Establish an authenticated connection to Jira.

        Raises:
            JiraAuthenticationError: If the credentials are invalid.
            JiraAPIError: If the server is unreachable.
        """
        self._client.connect()

    def disconnect(self) -> None:
        """Close the connection to Jira."""
        self._client.disconnect()

    @property
    def is_connected(self) -> bool:
        """Check whether the connector has an active connection."""
        return self._client.is_connected

    def get_connection_info(self) -> dict[str, str]:
        """Get information about the current connection."""
        return self._client.get_connection_info()

    # ── Project operations ───────────────────────────────────────────

    def list_projects(self) -> list[JiraProject]:
        """List all projects visible to the authenticated user.

        Returns:
            A list of JiraProject objects.

        Raises:
            JiraAPIError: If the API call fails.
        """
        logger.info("Listing Jira projects.")

        data = self._client.get(f"{self._client.api}/project")

        # Jira returns a list directly for this endpoint
        if isinstance(data, list):
            projects = [JiraProject.from_api_response(p) for p in data]
        else:
            projects = []

        logger.info("Found %d projects.", len(projects))
        return projects

    def get_project(self, project_key: str) -> JiraProject:
        """Get details of a single project.

        Args:
            project_key: The unique project key (e.g., ``'PROJ'``).

        Returns:
            A JiraProject object.

        Raises:
            JiraProjectNotFoundError: If the project does not exist.
            JiraAPIError: If the API call fails.
        """
        logger.info("Getting project '%s'.", project_key)

        data = self._client.get(f"{self._client.api}/project/{project_key}")
        return JiraProject.from_api_response(data)

    # ── Custom fields: acceptance criteria, story points, sprint, epic ──

    def _agile_field_ids(self) -> AgileFieldIds:
        """The site's custom field ids (`agile_fields.py`), read once per connector.

        A site whose field list cannot be read has none: the issues come
        without their criteria, points, sprint and epic link.
        """
        if self._field_ids is not None:
            return self._field_ids
        try:
            fields = self._client.get(f"{self._client.api}/field")
        except Exception as exc:  # noqa: BLE001 — autodetection is best-effort
            logger.warning("Failed to list Jira fields for autodetection: %s", exc)
            fields = None
        self._field_ids = detect_field_ids(fields)
        return self._field_ids

    def _get_acceptance_criteria_field_id(self) -> str | None:
        """The custom-field id matching "Acceptance Criteria", or None."""
        return self._agile_field_ids().acceptance_criteria

    def _requested_fields(self, fields: list[str] | None) -> list[str]:
        """The fields a search asks for: these (or the defaults), then the custom ones."""
        requested = list(fields or DEFAULT_FIELDS)
        for field_id in self._agile_field_ids().requested():
            if field_id not in requested:
                requested.append(field_id)
        return requested

    def _populate_acceptance_criteria(self, issue: JiraIssue) -> None:
        """Fill the issue's criteria, points, sprints and epic from its custom fields."""
        ids = self._agile_field_ids()
        values = issue.custom_fields
        if ids.acceptance_criteria:
            raw = values.get(ids.acceptance_criteria)
            if isinstance(raw, str):
                issue.acceptance_criteria = raw.strip()
            elif isinstance(raw, dict):
                issue.acceptance_criteria = _extract_adf_text(raw)
        issue.story_points = read_story_points(
            [values.get(field_id) for field_id in ids.story_points]
        )
        if ids.sprint:
            issue.sprints = read_sprints(values.get(ids.sprint))
        if is_epic(issue.parent):
            parent = issue.parent or {}
            issue.epic = {"key": parent["key"], "summary": parent.get("summary", "")}
        elif ids.epic_link and isinstance(values.get(ids.epic_link), str):
            issue.epic = {"key": values[ids.epic_link], "summary": ""}

    def _name_epics(self, issues: list[JiraIssue]) -> None:
        """Data Center's epic link names a key only: one search gives the summaries."""
        keys = sorted(
            {i.epic["key"] for i in issues if i.epic and not i.epic.get("summary")}
        )
        if not keys:
            return
        try:
            data = self._client.get(
                f"{self._client.api}/search",
                params={
                    "jql": f"key in ({', '.join(quote(k) for k in keys)})",
                    "fields": "summary",
                    "maxResults": len(keys),
                    "validateQuery": "warn",
                },
            )
        except Exception as exc:  # noqa: BLE001 — the keys stay when the names fail
            logger.warning("Failed to read Jira epic names: %s", exc)
            return
        summaries = {
            str(raw.get("key")): str((raw.get("fields") or {}).get("summary") or "")
            for raw in data.get("issues", [])
            if isinstance(raw, dict)
        }
        for issue in issues:
            if issue.epic and issue.epic["key"] in summaries:
                issue.epic["summary"] = summaries[issue.epic["key"]]

    # ── Issue operations ─────────────────────────────────────────────

    #: Issues one ``/search/jql`` page asks for: Jira Cloud gives at most 100
    #: when fields beyond ``id`` are requested.
    SEARCH_PAGE_SIZE = 100

    def search_issues(
        self,
        project_key: str,
        jql_filter: str | None = None,
        max_results: int = 50,
        fields: list[str] | None = None,
    ) -> list[JiraIssue]:
        """Search for issues using JQL (Jira Query Language).

        Jira Cloud's ``/search/jql`` pages with ``nextPageToken`` (it has no
        ``startAt`` and no ``total``): pages are read until ``max_results``
        issues are in hand or Jira says the last page was reached.

        Args:
            project_key: The project key to filter by.
            jql_filter: Additional JQL filter conditions. If None,
                returns all issues in the project.
            max_results: Maximum number of issues to return.
            fields: List of fields to include. Defaults to
                ``DEFAULT_FIELDS``.

        Returns:
            A list of JiraIssue objects matching the query.

        Raises:
            JiraAPIError: If the API call fails.
        """
        # Quoted: a project key that is also a JQL word stays a value.
        jql = f'project = "{project_key}"'
        if jql_filter:
            jql = f"{jql} AND {jql_filter}"
        # No issuetype restriction is applied so every issue type — including
        # sub-tasks and custom types — stays findable. Order by newest first
        # so recently created issues (e.g. a bug just added to a story) fall
        # within the result window. Skip if the caller already ordered.
        if "order by" not in jql.lower():
            jql = f"{jql} ORDER BY created DESC"

        logger.info("Searching Jira issues: %s (max=%d).", jql, max_results)

        # The custom fields found on this site (criteria, points, sprint,
        # epic link) are asked for too, so Jira returns them.
        requested_fields = self._requested_fields(fields)

        issues = (
            self._search_cloud(jql, requested_fields, max_results)
            if self._client.deployment == "cloud"
            else self._search_datacenter(jql, requested_fields, max_results)
        )
        issues = issues[:max_results]
        for issue in issues:
            self._populate_acceptance_criteria(issue)
        if self._client.deployment != "cloud":
            self._name_epics(issues)

        logger.info(
            "Found %d issues for project '%s'.",
            len(issues),
            project_key,
        )
        return issues

    def _search_cloud(
        self, jql: str, requested_fields: list[str], max_results: int
    ) -> list[JiraIssue]:
        """Jira Cloud: ``/search/jql`` pages with ``nextPageToken``."""
        issues: list[JiraIssue] = []
        token: str | None = None
        while len(issues) < max_results:
            params: dict[str, Any] = {
                "jql": jql,
                "maxResults": min(self.SEARCH_PAGE_SIZE, max_results - len(issues)),
                "fields": ",".join(requested_fields),
            }
            if token:
                params["nextPageToken"] = token
            data = self._client.get(f"{self._client.api}/search/jql", params=params)
            page = [JiraIssue.from_api_response(i) for i in data.get("issues", [])]
            issues.extend(page)
            token = data.get("nextPageToken")
            if not page or not token or data.get("isLast", False):
                break
        return issues

    def _search_datacenter(
        self, jql: str, requested_fields: list[str], max_results: int
    ) -> list[JiraIssue]:
        """Jira Data Center / Server: ``/rest/api/2/search`` pages with ``startAt``."""
        issues: list[JiraIssue] = []
        while len(issues) < max_results:
            params: dict[str, Any] = {
                "jql": jql,
                "startAt": len(issues),
                "maxResults": min(self.SEARCH_PAGE_SIZE, max_results - len(issues)),
                "fields": ",".join(requested_fields),
            }
            data = self._client.get(f"{self._client.api}/search", params=params)
            page = [JiraIssue.from_api_response(i) for i in data.get("issues", [])]
            issues.extend(page)
            total = data.get("total")
            if not page or (isinstance(total, int) and len(issues) >= total):
                break
        return issues

    def search_page(
        self, jql: str, max_results: int = 50, cursor: str | None = None
    ) -> tuple[list[JiraIssue], str | None]:
        """One page of a search and where the next one starts (None: no more).

        The cursor is Jira Cloud's ``nextPageToken``, or the ``startAt`` of
        the next page on Data Center, as text.
        """
        requested = ",".join(self._requested_fields(None))
        size = max(1, min(max_results, self.SEARCH_PAGE_SIZE))
        if self._client.deployment == "cloud":
            params: dict[str, Any] = {
                "jql": jql,
                "maxResults": size,
                "fields": requested,
            }
            if cursor:
                params["nextPageToken"] = cursor
            data = self._client.get(f"{self._client.api}/search/jql", params=params)
            issues = [JiraIssue.from_api_response(i) for i in data.get("issues", [])]
            token = data.get("nextPageToken")
            following = (
                str(token)
                if token and issues and not data.get("isLast", False)
                else None
            )
        else:
            start = int(cursor) if cursor and cursor.isdigit() else 0
            data = self._client.get(
                f"{self._client.api}/search",
                params={
                    "jql": jql,
                    "startAt": start,
                    "maxResults": size,
                    "fields": requested,
                },
            )
            issues = [JiraIssue.from_api_response(i) for i in data.get("issues", [])]
            total = data.get("total")
            end = start + len(issues)
            following = (
                str(end) if issues and isinstance(total, int) and end < total else None
            )
        for issue in issues:
            self._populate_acceptance_criteria(issue)
        if self._client.deployment != "cloud":
            self._name_epics(issues)
        return issues, following

    def get_issues(self, issue_keys: list[str]) -> tuple[list[JiraIssue], list[str]]:
        """These issues as Jira has them now, and the keys Jira no longer knows."""
        found: list[JiraIssue] = []
        missing: list[str] = []
        for key in issue_keys:
            try:
                found.append(self.get_issue(key))
            except JiraIssueNotFoundError:
                missing.append(key)
        if self._client.deployment != "cloud":
            self._name_epics(found)
        return found, missing

    def project_meta(self, project_key: str) -> dict[str, list[dict[str, str]]]:
        """The project's issue types and statuses (``/project/{key}/statuses``).

        Each status is given once (``id``, ``name``, ``category``) though
        several types share it; sub-task types are listed with the others.
        """
        data = self._client.get(f"{self._client.api}/project/{project_key}/statuses")
        types: list[dict[str, str]] = []
        statuses: dict[str, dict[str, str]] = {}
        for entry in data if isinstance(data, list) else []:
            if not isinstance(entry, dict) or not entry.get("name"):
                continue
            types.append({"id": str(entry.get("id") or ""), "name": str(entry["name"])})
            for status in entry.get("statuses") or []:
                if not isinstance(status, dict) or not status.get("name"):
                    continue
                status_id = str(status.get("id") or status["name"])
                category = status.get("statusCategory") or {}
                statuses.setdefault(
                    status_id,
                    {
                        "id": status_id,
                        "name": str(status["name"]),
                        "category": str(category.get("key") or ""),
                    },
                )
        return {"issueTypes": types, "statuses": list(statuses.values())}

    def get_issue(self, issue_key: str) -> JiraIssue:
        """Get a single issue by its key.

        Args:
            issue_key: The issue key (e.g., ``'PROJ-123'``).

        Returns:
            A JiraIssue object.

        Raises:
            JiraIssueNotFoundError: If the issue does not exist.
            JiraAPIError: If the API call fails.
        """
        logger.info("Getting issue '%s'.", issue_key)

        data = self._client.get(f"{self._client.api}/issue/{issue_key}")
        issue = JiraIssue.from_api_response(data)
        self._populate_acceptance_criteria(issue)
        return issue

    def get_attachments(self, issue_key: str) -> list[dict[str, Any]]:
        """The attachment records of an issue (``filename``, ``mimeType``, ``size``, ``content``)."""
        data = self._client.get(
            f"{self._client.api}/issue/{issue_key}", params={"fields": "attachment"}
        )
        raw = (data.get("fields") or {}).get("attachment")
        return (
            [entry for entry in raw if isinstance(entry, dict)]
            if isinstance(raw, list)
            else []
        )

    def download_attachment(self, url: str, max_bytes: int) -> bytes | None:
        """An attachment's bytes, or None when the link leaves this Jira or is too large."""
        return self._client.download(url, max_bytes)

    def create_issue(
        self,
        project_key: str,
        summary: str,
        issue_type: str = "Task",
        description: str = "",
        priority: str | None = None,
        labels: list[str] | None = None,
        assignee_account_id: str | None = None,
        custom_fields: dict[str, Any] | None = None,
    ) -> JiraIssue:
        """Create a new issue in Jira.

        Args:
            project_key: The project key.
            summary: The issue title/summary.
            issue_type: The issue type (``'Bug'``, ``'Task'``, ``'Story'``, etc.).
            description: The issue description (plain text).
            priority: The priority name (``'Highest'``, ``'High'``, etc.).
            labels: List of labels/tags.
            assignee_account_id: Jira account ID for assignee.
            custom_fields: Custom fields as ``{'customfield_XXXXX': value}``.

        Returns:
            The created JiraIssue object.

        Raises:
            JiraAPIError: If the API call fails.
        """
        logger.info(
            "Creating %s in project '%s': %s",
            issue_type,
            project_key,
            summary,
        )

        fields: dict[str, Any] = {
            "project": {"key": project_key},
            "summary": summary,
            "issuetype": {"name": issue_type},
        }

        if description:
            fields["description"] = self._client.rich_text(description)

        if priority:
            fields["priority"] = {"name": priority}
        if labels:
            fields["labels"] = labels
        if assignee_account_id:
            fields["assignee"] = (
                {"accountId": assignee_account_id}
                if self._client.deployment == "cloud"
                else {"name": assignee_account_id}
            )
        if custom_fields:
            fields.update(custom_fields)

        data = self._client.post(
            f"{self._client.api}/issue",
            json_data={"fields": fields},
        )

        issue_key = data.get("key", "")
        logger.info("Created issue '%s'.", issue_key)

        return self.get_issue(issue_key)

    def update_issue(
        self,
        issue_key: str,
        fields: dict[str, Any],
    ) -> None:
        """Update an issue's fields.

        Args:
            issue_key: The issue key (e.g., ``'PROJ-123'``).
            fields: Dictionary of field names to new values.

        Raises:
            JiraIssueNotFoundError: If the issue does not exist.
            JiraAPIError: If the API call fails.
        """
        logger.info("Updating issue '%s'.", issue_key)

        self._client.put(
            f"{self._client.api}/issue/{issue_key}",
            json_data={"fields": fields},
        )

        logger.info("Updated issue '%s'.", issue_key)

    # ── Transition / Status sync operations ──────────────────────────

    def get_transitions(self, issue_key: str) -> list[JiraTransition]:
        """Get available transitions for an issue.

        Args:
            issue_key: The issue key.

        Returns:
            A list of JiraTransition objects.

        Raises:
            JiraIssueNotFoundError: If the issue does not exist.
            JiraAPIError: If the API call fails.
        """
        logger.info("Getting transitions for '%s'.", issue_key)

        data = self._client.get(f"{self._client.api}/issue/{issue_key}/transitions")
        transitions = [
            JiraTransition.from_api_response(t) for t in data.get("transitions", [])
        ]

        logger.info("Found %d transitions for '%s'.", len(transitions), issue_key)
        return transitions

    def transition_issue(
        self,
        issue_key: str,
        transition_id: str,
        comment: str | None = None,
    ) -> None:
        """Execute a transition on an issue (change status).

        Args:
            issue_key: The issue key.
            transition_id: The transition ID to execute.
            comment: Optional comment to add with the transition.

        Raises:
            JiraIssueNotFoundError: If the issue does not exist.
            JiraAPIError: If the transition fails.
        """
        logger.info(
            "Transitioning issue '%s' via transition '%s'.",
            issue_key,
            transition_id,
        )

        payload: dict[str, Any] = {
            "transition": {"id": transition_id},
        }

        if comment:
            payload["update"] = {
                "comment": [{"add": {"body": self._client.rich_text(comment)}}]
            }

        self._client.post(
            f"{self._client.api}/issue/{issue_key}/transitions",
            json_data=payload,
        )

        logger.info("Transitioned issue '%s'.", issue_key)

    def sync_status_to_jira(
        self,
        issue_key: str,
        workpilot_status: str,
    ) -> bool:
        """Synchronize a WorkPilot status to the corresponding Jira status.

        Finds the appropriate transition to move the Jira issue to the
        target status based on the WorkPilot status mapping.

        Args:
            issue_key: The Jira issue key.
            workpilot_status: The WorkPilot status (``'todo'``,
                ``'in_progress'``, ``'review'``, ``'done'``).

        Returns:
            True if the transition was executed, False if no matching
            transition was found.

        Raises:
            JiraIssueNotFoundError: If the issue does not exist.
            JiraAPIError: If the API call fails.
        """
        target_status = STATUS_MAPPING_TO_JIRA.get(workpilot_status)
        if not target_status:
            logger.warning(
                "No Jira status mapping for WorkPilot status '%s'.",
                workpilot_status,
            )
            return False

        transitions = self.get_transitions(issue_key)
        for transition in transitions:
            if transition.to_status.name.lower() == target_status.lower():
                self.transition_issue(
                    issue_key,
                    transition.transition_id,
                    comment=f"Status synced from WorkPilot AI: {workpilot_status}",
                )
                return True

        logger.warning(
            "No transition found to move '%s' to '%s'.",
            issue_key,
            target_status,
        )
        return False

    def map_jira_status_to_workpilot(self, jira_status: str) -> str:
        """Map a Jira status category to a WorkPilot status.

        Args:
            jira_status: The Jira status category key
                (``'new'``, ``'indeterminate'``, ``'done'``).

        Returns:
            The corresponding WorkPilot status string.
        """
        return STATUS_MAPPING_FROM_JIRA.get(jira_status, "todo")

    # ── Write-back: statuses, PR links, moves ────────────────────────

    def list_statuses(self, project_key: str) -> list[JiraStatus]:
        """The statuses a project's workflows use, each once, in Jira's order.

        ``/project/{key}/statuses`` answers them per issue type; a status
        shared by several types is kept once.
        """
        data = self._client.get(f"{self._client.api}/project/{project_key}/statuses")
        statuses: list[JiraStatus] = []
        seen: set[str] = set()
        for issue_type in data if isinstance(data, list) else []:
            for raw in (
                issue_type.get("statuses", []) if isinstance(issue_type, dict) else []
            ):
                status = JiraStatus.from_api_response(raw)
                if status.status_id and status.status_id not in seen:
                    seen.add(status.status_id)
                    statuses.append(status)
        return statuses

    def add_remote_link(self, issue_key: str, url: str, title: str) -> None:
        """Links ``url`` from the issue ("Web links"). Jira updates the link
        that has the same ``globalId`` instead of adding a second one."""
        self._client.post(
            f"{self._client.api}/issue/{issue_key}/remotelink",
            json_data={
                "globalId": f"workpilot-pr={url}"[:255],
                "relationship": "pull request",
                "object": {"url": url, "title": title[:255]},
            },
        )

    def add_link_comment(self, issue_key: str, text: str, url: str) -> None:
        """Comments ``text`` followed by ``url`` as a link the issue page opens."""
        if self._client.api == "/rest/api/2":
            body: Any = f"{text} [{url}]"
        else:
            body = {
                "type": "doc",
                "version": 1,
                "content": [
                    {
                        "type": "paragraph",
                        "content": [
                            {"type": "text", "text": f"{text} "},
                            {
                                "type": "text",
                                "text": url,
                                "marks": [{"type": "link", "attrs": {"href": url}}],
                            },
                        ],
                    }
                ],
            }
        self._client.post(
            f"{self._client.api}/issue/{issue_key}/comment", json_data={"body": body}
        )

    def move_to_status(self, issue_key: str, status_id: str) -> dict[str, Any]:
        """Moves the issue to the status ``status_id`` by the transition that
        leads there. Nothing happens when it is there already or when its
        workflow has no transition to it from where it is."""
        issue = self._client.get(
            f"{self._client.api}/issue/{issue_key}", params={"fields": "status"}
        )
        current = JiraStatus.from_api_response(
            (issue.get("fields") or {}).get("status")
        )
        if current.status_id == status_id:
            return {"moved": False, "status": current.name, "reason": "already"}
        for transition in self.get_transitions(issue_key):
            if transition.to_status.status_id == status_id:
                self.transition_issue(issue_key, transition.transition_id)
                return {"moved": True, "status": transition.to_status.name}
        return {"moved": False, "status": current.name, "reason": "no_transition"}

    # ── Comment operations ───────────────────────────────────────────

    def add_comment(
        self,
        issue_key: str,
        body: str,
    ) -> JiraComment:
        """Add a comment to an issue.

        Args:
            issue_key: The issue key.
            body: The comment text.

        Returns:
            The created JiraComment object.

        Raises:
            JiraIssueNotFoundError: If the issue does not exist.
            JiraAPIError: If the API call fails.
        """
        logger.info("Adding comment to '%s'.", issue_key)

        data = self._client.post(
            f"{self._client.api}/issue/{issue_key}/comment",
            json_data={"body": self._client.rich_text(body)},
        )

        return JiraComment.from_api_response(data)

    # ── QA integration ───────────────────────────────────────────────

    def create_bug_from_qa(
        self,
        project_key: str,
        qa_result: dict[str, Any],
    ) -> JiraIssue:
        """Create a Jira Bug from QA agent results.

        Automatically formats the QA failure details into a Jira Bug
        with appropriate fields.

        Args:
            project_key: The project key.
            qa_result: Dictionary with QA results containing keys:
                ``'title'``, ``'description'``, ``'severity'``, ``'steps'``.

        Returns:
            The created JiraIssue (Bug).

        Raises:
            JiraAPIError: If the API call fails.
        """
        title = qa_result.get("title", "QA Failure")
        description_parts = [
            "**QA Failure Report**",
            "",
            qa_result.get("description", ""),
        ]

        steps = qa_result.get("steps", [])
        if steps:
            description_parts.append("\n**Steps to Reproduce:**")
            for i, step in enumerate(steps, 1):
                description_parts.append(f"{i}. {step}")

        severity = qa_result.get("severity", "Medium")
        priority_map = {
            "critical": "Highest",
            "high": "High",
            "medium": "Medium",
            "low": "Low",
        }
        priority = priority_map.get(severity.lower(), "Medium")

        return self.create_issue(
            project_key=project_key,
            summary=f"[QA] {title}",
            issue_type="Bug",
            description="\n".join(description_parts),
            priority=priority,
            labels=["workpilot-qa", "auto-generated"],
        )

    # ── Import / Kanban integration ──────────────────────────────────

    def import_issues_for_kanban(
        self,
        project_key: str,
        jql_filter: str | None = None,
        max_results: int = 50,
    ) -> list[dict[str, Any]]:
        """Import Jira issues formatted for the WorkPilot Kanban board.

        Converts Jira issues into a format compatible with the WorkPilot
        Kanban store.

        Args:
            project_key: The project key.
            jql_filter: Optional JQL filter.
            max_results: Maximum number of issues.

        Returns:
            A list of dictionaries formatted for the Kanban board.

        Raises:
            JiraAPIError: If the API call fails.
        """
        logger.info("Importing issues from '%s' for Kanban.", project_key)

        issues = self.search_issues(project_key, jql_filter, max_results)

        kanban_items = []
        for issue in issues:
            status_category = issue.status.category
            workpilot_status = self.map_jira_status_to_workpilot(status_category)

            kanban_items.append(
                {
                    "id": issue.key,
                    "title": issue.summary,
                    "description": issue.description,
                    "status": workpilot_status,
                    "priority": issue.priority.lower(),
                    "labels": issue.labels,
                    "source": "jira",
                    "source_key": issue.key,
                    "assignee": (
                        issue.assignee.display_name if issue.assignee else None
                    ),
                }
            )

        logger.info("Imported %d issues for Kanban.", len(kanban_items))
        return kanban_items
