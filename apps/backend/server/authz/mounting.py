"""Guarded mounting of the legacy feature routers.

``provider_api`` mounts ~34 routers that were written for a single-user desktop
app and carry no authorization of their own. Rather than edit ~150 endpoint
signatures, the permission is attached where the router is mounted:
``include_router(dependencies=[...])`` applies the dependency to every path
operation in the router. That matters here because seven of those routers
declare absolute paths (``@router.get("/api/dashboard/stats")``) with no
``prefix=``, so any policy table keyed on ``router.prefix`` would miss them —
whereas ``dependencies=`` does not care how the path was spelled.

The required permission is derived from the HTTP method:

* ``GET`` / ``HEAD`` / ``OPTIONS`` → ``<domain>.read``
* everything else                 → ``<domain>.write``

Method-derivation is a floor, not a ceiling. A route whose blast radius exceeds
its verb — ``POST /api/verify/run`` launches the task's app and may run fixer
sessions with file and network tools — is listed in :data:`ROUTE_OVERRIDES` and checked against the
route *template*, which FastAPI exposes as ``request.scope["route"].path`` by
the time dependencies run.
"""

from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request
from server.authz.catalog import (
    PERMISSIONS,
    domain_for_feature,
    served_in_server_mode,
)
from server.authz.principal import Principal, get_principal

logger = logging.getLogger(__name__)

_READ_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})

# (method, route template) → permission required instead of the derived one.
# The template is the path as declared, including the prefix the router was
# mounted with and FastAPI's ``{param}`` placeholders.
ROUTE_OVERRIDES: dict[tuple[str, str], str] = {
    # Launches the task's app and may run fixer and verifier sessions.
    ("POST", "/api/verify/run"): "agent.execute",
    # Launches the task's app twice, on its base branch and on the task.
    ("POST", "/api/verify/compare"): "agent.execute",
    # Opens a red team session and runs the project's tests on its attacks.
    ("POST", "/api/red-team/run"): "agent.execute",
    # Executes arbitrary submitted code in the playground sandbox.
    ("POST", "/api/code-playground/run"): "agent.execute",
    # Starts and stops orchestration sessions.
    ("POST", "/api/mission-control/session/start"): "ops.execute",
    ("POST", "/api/mission-control/session/stop"): "ops.execute",
    # Runs the reviewer agent.
    ("POST", "/api/virtual-reviewer/run"): "agent.execute",
    # Generates and writes test files.
    ("POST", "/api/test-generation/generate"): "agent.execute",
    # Fires a real outbound notification.
    ("POST", "/api/notifications/test"): "integration.write",
    # A card of the shared board: deleting it and approving its spec are
    # their own permissions, not the board's plain write.
    ("DELETE", "/api/board/cards/{card_id}"): "task.delete",
    ("POST", "/api/board/cards/{card_id}/approve"): "review.approve",
    # Sending a card's work back is the other answer to the same review.
    ("POST", "/api/board/cards/{card_id}/request-changes"): "review.approve",
    # How critical a card is sets how many approve it; lending one's
    # approval, or ending that, is the approver's.
    ("PUT", "/api/board/cards/{card_id}/criticality"): "review.approve",
    ("POST", "/api/board/delegations"): "review.approve",
    ("DELETE", "/api/board/delegations/{delegation_id}"): "review.approve",
    # Publishing a card's captures in its pull request, or withdrawing them,
    # answers the team's review of those images (``CAPTURES_PUBLISH=review``).
    ("POST", "/api/board/cards/{card_id}/captures/publish"): "review.approve",
    ("POST", "/api/board/cards/{card_id}/captures/withdraw"): "review.approve",
    # Asking the board a question (« Interroger le tableau ») reads it: who
    # may see the cards may ask about them, and stop their own question.
    ("POST", "/api/board/ask"): "task.read",
    ("POST", "/api/board/ask/jobs/{job_id}/cancel"): "task.read",
    # A message to a running card's agent changes what the agent does.
    ("POST", "/api/board/cards/{card_id}/steering"): "agent.execute",
    # A shared feature's job runs its agent on the project's clone; stopping
    # one is the same right as stopping a run. Turning a roadmap feature or
    # an idea into a card writes a card.
    ("POST", "/api/features/roadmap/jobs"): "agent.execute",
    ("POST", "/api/features/roadmap/jobs/{job_id}/cancel"): "agent.cancel",
    ("POST", "/api/features/roadmap/features/{feature_id}/convert"): "task.write",
    ("POST", "/api/features/ideation/jobs"): "agent.execute",
    ("POST", "/api/features/ideation/jobs/{job_id}/cancel"): "agent.cancel",
    ("POST", "/api/features/ideation/ideas/{idea_id}/convert"): "task.write",
    # The boards over MCP: reading is the floor; each tool then asks for its
    # own permission (``shared_board/mcp_http.py``).
    ("POST", "/mcp"): "task.read",
    ("POST", "/api/features/context/jobs"): "agent.execute",
    ("POST", "/api/features/context/jobs/{job_id}/cancel"): "agent.cancel",
    # The forge relays: a read and a query are reads, whatever their verb.
    ("POST", "/api/features/forge/github/read"): "vcs.read",
    ("POST", "/api/features/forge/github/pulls"): "vcs.read",
    ("POST", "/api/features/forge/gitlab/read"): "vcs.read",
    # The AI review of a pull or merge request runs the reviewer agent on the clone.
    ("POST", "/api/features/forge/github/reviews/jobs"): "agent.execute",
    ("POST", "/api/features/forge/github/reviews/jobs/{job_id}/cancel"): "agent.cancel",
    ("POST", "/api/features/forge/gitlab/reviews/jobs"): "agent.execute",
    ("POST", "/api/features/forge/gitlab/reviews/jobs/{job_id}/cancel"): "agent.cancel",
    # An analysis runs its runner on the clone, as a job.
    ("POST", "/api/features/analyses/{kind}/jobs"): "agent.execute",
    ("POST", "/api/features/analyses/{kind}/jobs/{job_id}/cancel"): "agent.cancel",
    # A question to Insights runs the insights agent on the clone.
    ("POST", "/api/features/insights/sessions/{session_id}/messages"): "agent.execute",
    ("POST", "/api/features/insights/jobs/{job_id}/cancel"): "agent.cancel",
    # Opening a shared replay reads it; the POST carries its link's token in
    # the body, out of the URL.
    ("POST", "/api/features/replay-shares/{share_id}/open"): "lab.read",
    # Saying yes or no to showing one's own name on Pixel Office's leaderboard
    # writes only the caller's consent: whoever may read the board decides it.
    ("PUT", "/api/features/pixel-office/consent"): "analytics.read",
    # A server project's governance: the export of its policy trail names
    # people; answering an agent's request is a review; its kill switch is
    # the right to stop a run.
    ("GET", "/api/features/governance/audit"): "audit.export",
    ("POST", "/api/features/governance/approvals/{request_id}"): "review.approve",
    ("POST", "/api/features/governance/stop"): "agent.cancel",
    # "Execute in optimal order" starts the cards of a wave as the caller.
    ("POST", "/api/features/execution-waves/run"): "agent.execute",
    ("POST", "/api/features/execution-waves/run/step"): "agent.execute",
    # A server project's Jira: testing the connection and listing its issues
    # read Jira with the caller's token; importing an issue writes a card
    # (the route also asks for ``integration.read``).
    ("POST", "/api/features/jira/test"): "integration.read",
    ("POST", "/api/features/jira/issues"): "integration.read",
    ("POST", "/api/features/jira/import"): "task.write",
    # Reading a ticket before linking a card to it reads the board (the
    # route also asks for the tracker's own permission).
    ("POST", "/api/board/tracker-links/{tracker}/lookup"): "task.read",
    # Audit trail is append-only and its exports carry personal data.
    ("GET", "/api/audit-trail/export/soc2"): "audit.export",
    ("GET", "/api/audit-trail/export/gdpr"): "audit.export",
}


#: The routes an approval lent by a delegation reaches (``server/authz/
#: delegation.py``): the two answers to a card's review, on the project the
#: delegation names. Lending it on or setting a criticality stays the
#: approver's.
DELEGATED_ROUTES: frozenset[tuple[str, str]] = frozenset(
    {
        ("POST", "/api/board/cards/{card_id}/approve"),
        ("POST", "/api/board/cards/{card_id}/request-changes"),
    }
)


def _delegated(request: Request, principal: Principal, route_path: str) -> bool:
    if (request.method.upper(), route_path) not in DELEGATED_ROUTES:
        return False
    return principal.acting_for(request.query_params.get("project_id")) is not None


def permission_for(method: str, route_path: str, domain: str) -> str:
    """The permission a request to this route requires."""
    override = ROUTE_OVERRIDES.get((method.upper(), route_path))
    if override:
        return override
    action = "read" if method.upper() in _READ_METHODS else "write"
    return f"{domain}.{action}"


def _feature_guard(feature: str):
    """Build the dependency enforcing `feature`'s domain permission."""
    domain = domain_for_feature(feature)

    # Fail at import rather than at request time if the domain is missing the
    # read/write pair the derivation needs.
    for action in ("read", "write"):
        key = f"{domain}.{action}"
        if key not in PERMISSIONS:
            raise ValueError(
                f"Feature {feature!r} maps to domain {domain!r}, which has no "
                f"{key!r} permission. Add it to server.authz.catalog."
            )

    def _check(
        request: Request, principal: Principal = Depends(get_principal)
    ) -> Principal:
        route = request.scope.get("route")
        route_path = getattr(route, "path", request.url.path)
        needed = permission_for(request.method, route_path, domain)
        if not principal.has(needed) and not _delegated(request, principal, route_path):
            raise HTTPException(status_code=403, detail=f"Missing permission: {needed}")
        return principal

    return _check


def mount_guarded(
    app: FastAPI,
    router: APIRouter,
    feature: str,
    *,
    enabled: bool = True,
    **include_kwargs,
) -> None:
    """``app.include_router`` with the feature's permission attached.

    ``enabled=False`` (local mode) mounts the router untouched, so the desktop
    app pays nothing for a check that would always pass.
    """
    if not enabled:
        app.include_router(router, **include_kwargs)
        return

    guard = _feature_guard(feature)
    dependencies = list(include_kwargs.pop("dependencies", []) or [])
    dependencies.append(Depends(guard))
    app.include_router(router, dependencies=dependencies, **include_kwargs)
    logger.debug(
        "Mounted %s router guarded by %s.*", feature, domain_for_feature(feature)
    )


def mount_served(app: FastAPI, router: APIRouter, feature: str) -> bool:
    """Mount `feature` on a server, guarded, when a server serves it.

    Server mode serves only what an organization's projects own; machine-local
    tools stay with the desktop app's local backend
    (:data:`server.authz.catalog.SERVER_FEATURES`). A feature outside that set
    is not mounted, so its routes answer 404. An unknown name still raises, as
    it does for :func:`mount_guarded`. Returns whether the router was mounted.
    """
    domain_for_feature(feature)
    if not served_in_server_mode(feature):
        logger.debug(
            "Not mounting %s on a server: it stays with the local app", feature
        )
        return False
    mount_guarded(app, router, feature)
    return True
