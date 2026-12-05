"""The permission catalog.

The catalog lives in **code, not in the database**. A permission the code does
not know about cannot gate anything, so storing the list in a table would only
create a second source of truth free to drift from the one that matters. What
*is* data is the assignment of permissions to roles (``roles.permissions``),
and that list is validated against this catalog on every write.

Naming is ``<domain>.<action>``, with ``<domain>.<subject>.<action>`` where a
domain has several distinct objects (``org.member.write`` vs ``org.role.write``).
Two actions are conventional and load-bearing, because
:mod:`server.authz.mounting` derives them from the HTTP method when a route
declares no explicit permission:

* ``read``  — GET/HEAD/OPTIONS
* ``write`` — POST/PUT/PATCH/DELETE

``privileged=True`` marks an action whose blast radius exceeds the data it
touches: it runs code, moves money, rewrites credentials, or hands out access.
Those are never granted by a default role below admin, the admin console shows
them apart, and :mod:`server.authz.stepup` can require a fresh authentication
before one is exercised.
"""

from __future__ import annotations

from dataclasses import dataclass
from types import MappingProxyType

READ = "read"
WRITE = "write"


@dataclass(frozen=True, slots=True)
class Permission:
    """One grantable capability."""

    key: str
    domain: str
    action: str
    label_key: str
    privileged: bool = False
    description_key: str = ""

    def __post_init__(self) -> None:
        expected = f"{self.domain}.{self.action}"
        if self.key != expected:
            raise ValueError(f"Permission key {self.key!r} does not match {expected!r}")


def _p(domain: str, action: str, *, privileged: bool = False) -> Permission:
    key = f"{domain}.{action}"
    return Permission(
        key=key,
        domain=domain,
        action=action,
        label_key=f"administration:permissions.{key}.label",
        description_key=f"administration:permissions.{key}.description",
        privileged=privileged,
    )


# --------------------------------------------------------------------------
# Domains
# --------------------------------------------------------------------------
# Each domain is a product surface a role can be granted or denied wholesale.
# The ~72 sidebar views and 34 backend routers collapse onto these; the mapping
# is FEATURE_DOMAINS below.

DOMAINS: dict[str, str] = {
    "platform": "Cross-tenant operation of the deployment itself",
    "org": "One organization: its members, roles, settings and quotas",
    "project": "Projects and their membership",
    "task": "Specs and the Kanban board",
    "agent": "Running AI agents and terminals",
    "qa": "QA review, fixes and promotion",
    "review": "Human review and approval",
    "vcs": "GitHub / GitLab issues and pull requests",
    "integration": "Jira, Azure DevOps, Teams, webhooks",
    "insight": "Insights, ideation, roadmap, context, architecture",
    "analytics": "Dashboards, analytics, learning loop, cost",
    "ops": "Mission control, self-healing, scheduler, hooks",
    "security": "Guardrails, sandbox, injection guard, compliance",
    "audit": "The audit trail",
    "settings": "Provider credentials, models, MCP servers, agent tools",
    "marketplace": "MCP and plugin marketplaces",
    "lab": "Arena, playground, replay, parallel variations, pair programming",
    "usage": "Who used the server and how much, per person; what is collected",
}


# --------------------------------------------------------------------------
# The catalog
# --------------------------------------------------------------------------

_ALL: tuple[Permission, ...] = (
    # -- platform: the super-admin surface, above any single tenant ---------
    _p("platform", "read"),
    _p("platform", "org.write", privileged=True),
    _p("platform", "org.delete", privileged=True),
    _p("platform", "impersonate", privileged=True),
    # -- org ---------------------------------------------------------------
    _p("org", "read"),
    _p("org", "write"),
    _p("org", "member.read"),
    _p("org", "member.write", privileged=True),
    _p("org", "role.read"),
    _p("org", "role.write", privileged=True),
    _p("org", "invitation.read"),
    _p("org", "invitation.write", privileged=True),
    _p("org", "quota.read"),
    _p("org", "quota.write", privileged=True),
    _p("org", "session.read"),
    _p("org", "session.revoke", privileged=True),
    # -- project -----------------------------------------------------------
    _p("project", "read"),
    _p("project", "write"),
    _p("project", "create"),
    _p("project", "delete", privileged=True),
    _p("project", "member.read"),
    _p("project", "member.write", privileged=True),
    # -- task (specs + Kanban) ---------------------------------------------
    _p("task", "read"),
    _p("task", "write"),
    _p("task", "claim"),
    _p("task", "delete"),
    _p("task", "merge", privileged=True),
    # -- agent -------------------------------------------------------------
    _p("agent", "read"),
    _p("agent", "write"),
    _p("agent", "execute", privileged=True),
    _p("agent", "cancel"),
    _p("agent", "terminal", privileged=True),
    # -- qa ----------------------------------------------------------------
    _p("qa", "read"),
    _p("qa", "write"),
    _p("qa", "promote"),
    # -- review ------------------------------------------------------------
    _p("review", "read"),
    _p("review", "write"),
    _p("review", "comment"),
    _p("review", "approve"),
    # -- vcs ---------------------------------------------------------------
    _p("vcs", "read"),
    _p("vcs", "write"),
    _p("vcs", "pr.create"),
    _p("vcs", "pr.merge", privileged=True),
    # -- integration -------------------------------------------------------
    _p("integration", "read"),
    _p("integration", "write", privileged=True),
    # -- insight -----------------------------------------------------------
    _p("insight", "read"),
    _p("insight", "write"),
    # -- analytics ---------------------------------------------------------
    _p("analytics", "read"),
    _p("analytics", "write"),
    # -- usage -------------------------------------------------------------
    # Who used the server and how much, per person: privileged, so a viewer
    # or an analyst does not read it unless a role grants it by name.
    _p("usage", "read", privileged=True),
    _p("usage", "write", privileged=True),
    # -- ops ---------------------------------------------------------------
    _p("ops", "read"),
    _p("ops", "write"),
    _p("ops", "execute", privileged=True),
    # -- security ----------------------------------------------------------
    _p("security", "read"),
    _p("security", "write", privileged=True),
    # -- audit -------------------------------------------------------------
    _p("audit", "read"),
    # The trail is append-only; a "write" here is an append, never an edit.
    _p("audit", "write"),
    _p("audit", "export"),
    # -- settings ----------------------------------------------------------
    _p("settings", "read"),
    _p("settings", "write"),
    _p("settings", "provider.read", privileged=True),
    _p("settings", "provider.write", privileged=True),
    # A person's own AI accounts (``/users/me/ai-accounts``): their keys,
    # used by their own runs only, never the deployment's.
    _p("settings", "account.read"),
    _p("settings", "account.write"),
    # -- marketplace -------------------------------------------------------
    _p("marketplace", "read"),
    # A review of a catalogue server shared within the organization (#369
    # lots 5 and 6): text, never code, so not privileged; maintainers and
    # administrators hold it.
    _p("marketplace", "write"),
    _p("marketplace", "install", privileged=True),
    # -- lab ---------------------------------------------------------------
    _p("lab", "read"),
    _p("lab", "write"),
)

PERMISSIONS: MappingProxyType[str, Permission] = MappingProxyType(
    {p.key: p for p in _ALL}
)

ALL_PERMISSION_KEYS: frozenset[str] = frozenset(PERMISSIONS)

PRIVILEGED_PERMISSION_KEYS: frozenset[str] = frozenset(
    key for key, p in PERMISSIONS.items() if p.privileged
)


def is_valid(key: str) -> bool:
    return key in PERMISSIONS


def validate_keys(keys: object) -> list[str]:
    """Normalize and validate a role's permission list.

    Raises ``ValueError`` naming every unknown key — a role referencing a
    permission the code does not implement is silently powerless, which is a
    far worse failure than a rejected write.
    """
    if not isinstance(keys, (list, tuple, set, frozenset)):
        raise ValueError("permissions must be a list of permission keys")
    cleaned = []
    for k in keys:
        if not isinstance(k, str):
            raise ValueError("permissions must be a list of strings")
        cleaned.append(k.strip())
    unknown = sorted({k for k in cleaned if k not in PERMISSIONS})
    if unknown:
        raise ValueError(f"Unknown permission keys: {', '.join(unknown)}")
    return sorted(set(cleaned))


def expand_domain(domain: str) -> frozenset[str]:
    """Every permission in a domain. Handy for building roles."""
    return frozenset(k for k, p in PERMISSIONS.items() if p.domain == domain)


def catalog_payload() -> list[dict]:
    """Serializable catalog, for the admin console's permission matrix."""
    return [
        {
            "key": p.key,
            "domain": p.domain,
            "action": p.action,
            "labelKey": p.label_key,
            "descriptionKey": p.description_key,
            "privileged": p.privileged,
        }
        for p in sorted(_ALL, key=lambda x: (x.domain, x.action))
    ]


# --------------------------------------------------------------------------
# Feature → domain map
# --------------------------------------------------------------------------
# Keys are the ``feature`` argument passed to
# :func:`server.authz.mounting.mount_guarded` at each ``include_router`` site
# in ``provider_api``. Keeping the map here rather than beside each router is
# what lets a test assert that every mounted router is covered.

FEATURE_DOMAINS: MappingProxyType[str, str] = MappingProxyType(
    {
        "mission_control": "ops",
        "replay": "lab",
        "model_router": "settings",
        "longevity": "analytics",
        "architecture_drift": "insight",
        "generational_tests": "qa",
        "cognitive_context": "insight",
        "agent_health": "ops",
        "cicd_anomaly": "ops",
        "license_governance": "security",
        "domain_agents": "agent",
        "i18n_scaler": "insight",
        "audit_trail": "audit",
        "pair_realtime": "lab",
        "code_playground": "lab",
        "cost_estimator": "analytics",
        "restart_planner": "ops",
        "prompt_preview": "agent",
        "timeline": "analytics",
        "progress_indicator": "task",
        "qa_promotion": "qa",
        "hermes": "agent",
        # The shared brain lives in the home directory of the machine running
        # the backend; the router refuses server mode, and this entry keeps a
        # mounted router from being permission-less.
        "brain": "agent",
        "mcp_pins": "settings",
        # rtk reports whether the output-condensing proxy works on this machine
        # and what it has saved. Both are facts about the agent tooling this
        # deployment is configured with, which is what the `settings` domain
        # covers — the router is desktop-only and refuses server mode outright,
        # but a mounted router without a permission is what this map exists to
        # make impossible, not something to argue is harmless case by case.
        "rtk": "settings",
        # Same reasoning as rtk, and the same desktop-only router: whether the
        # generated-file cleaner is wired up here, and what it has stripped,
        # are facts about how this deployment's agent tooling is configured.
        "spec_traceability": "task",
        # The cards of a server-mode project's shared board (shared_board/).
        "board": "task",
        # A server project's shared features (shared_features/): their files
        # and their jobs. Each answers to the domain its view belongs to.
        "roadmap": "insight",
        "ideation": "insight",
        "insights": "insight",
        # The Context view: the project's index and its brain's memories.
        "context": "insight",
        # GitHub for a server project, relayed with the caller's own token.
        "forge": "vcs",
        # The analyses of a server project (accessibility, i18n, drift of the
        # docs, flaky tests, technical debt) and their shared reports.
        "analyses": "insight",
        # A server project's dashboard, analytics, sessions and costs, read
        # from its runs, jobs and the ledgers in its clone.
        "workspace": "analytics",
        # A recorded agent session left with a server project's team, behind
        # a link that expires and can be revoked (replay is lab, like it).
        "replay_shares": "lab",
        # Pixel Office's team leaderboard and each person's badges, computed
        # from a server project's runs and approvals (analytics, like the
        # workspace views it sits beside).
        "pixel_office": "analytics",
        # A server project's workpilot.policy.yaml, the audit trail its agents
        # write in the clone, the approvals they wait on and its kill switch
        # (shared_features/governance.py): reading it is the audit domain.
        "governance": "audit",
        # A server project's execution waves (shared_features/execution_waves.py):
        # the plan of its backlog and the run that starts it wave after wave.
        "execution_waves": "task",
        # What a task's attachments and the project's ADRs say. Read-only and
        # addressed like spec_traceability, so it answers to the same domain.
        "docintel": "task",
        # Whether a task touches the interface, and the override a person sets
        # on it. Addressed like docintel, so it answers to the same domain.
        "uiux": "task",
        # The verification loop's record and its re-run. Desktop-only like
        # docintel; the re-run launches the app and agents (`agent.execute`).
        "verify": "qa",
        # The red team's record and a fresh attack. Desktop-only like verify;
        # the run opens an agent session (`agent.execute`).
        "red_team": "qa",
        "workflow_profile": "task",
        "slash_commands": "agent",
        "virtual_reviewer": "review",
        "test_generation": "qa",
        "github": "vcs",
        "dashboard": "analytics",
        "event_hooks": "ops",
        "notifications": "integration",
        # How a task's worktree is prepared (setup commands, ports) is the
        # project's machine-local tooling; the router is desktop-only.
        "worktree_recipe": "settings",
        "providers": "settings",
        # The schema guard's record and a re-check of the task's migrations.
        # Desktop-only like verify; files and git only, no agent.
        "schema_guard": "qa",
        # A server project team's security reviews of catalogue MCP servers
        # (shared_features/mcp_reviews.py).
        "mcp_reviews": "marketplace",
        # A server project's Jira (shared_features/jira.py): its configuration,
        # and its issues read with the caller's own token.
        "jira": "integration",
    }
)


# --------------------------------------------------------------------------
# What a server serves
# --------------------------------------------------------------------------
# Server mode serves only what an organization's projects own: each feature in
# SERVER_FEATURES addresses a project by its ``project_id``, resolved through
# the server's database to that project's clone. Machine-local tools stay with
# the desktop app's local backend: a router that keeps its state on the machine
# (the home directory, a global file or database, the process itself), takes a
# directory from the caller, or acts with the backend process's own identity
# and environment is not mounted on a server, so its routes answer 404 there.
#
# The list is the allowlist: a feature it does not name is not mounted on a
# server. Every feature of FEATURE_DOMAINS is in exactly one of the two sets
# (tests/backend/test_server_served_features.py), so a new feature chooses.

SERVER_FEATURES: frozenset[str] = frozenset(
    {
        "board",
        "roadmap",
        "ideation",
        "insights",
        "context",
        "forge",
        "analyses",
        "workspace",
        "replay_shares",
        "pixel_office",
        "governance",
        "mcp_reviews",
        "execution_waves",
        "jira",
    }
)

LOCAL_ONLY_FEATURES: frozenset[str] = frozenset(
    {
        "providers",
        "mission_control",
        "replay",
        "model_router",
        "longevity",
        "architecture_drift",
        "generational_tests",
        "cognitive_context",
        "agent_health",
        "cicd_anomaly",
        "license_governance",
        "domain_agents",
        "i18n_scaler",
        "audit_trail",
        "pair_realtime",
        "code_playground",
        "cost_estimator",
        "restart_planner",
        "prompt_preview",
        "timeline",
        "progress_indicator",
        "qa_promotion",
        "hermes",
        "brain",
        "mcp_pins",
        "rtk",
        "spec_traceability",
        "docintel",
        "uiux",
        "verify",
        "red_team",
        "workflow_profile",
        "slash_commands",
        "virtual_reviewer",
        "test_generation",
        "github",
        "dashboard",
        "event_hooks",
        "notifications",
        "worktree_recipe",
        "schema_guard",
    }
)


def served_in_server_mode(feature: str) -> bool:
    """Whether a server mounts `feature` (see SERVER_FEATURES)."""
    return feature in SERVER_FEATURES


def domain_for_feature(feature: str) -> str:
    try:
        return FEATURE_DOMAINS[feature]
    except KeyError:  # pragma: no cover - guarded by test_authz_catalog
        raise KeyError(
            f"Unknown feature {feature!r}. Add it to catalog.FEATURE_DOMAINS so "
            "its routes are covered by an explicit permission domain."
        ) from None
