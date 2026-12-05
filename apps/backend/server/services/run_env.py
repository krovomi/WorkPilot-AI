"""The environment an agent run starts with, on a shared server.

A run executes an agent that reads untrusted content (issues, tickets, the
repository it works on) and runs commands. On a shared server, the API's own
process environment holds what makes it the server: the key that signs every
user's token, the key that decrypts every user's stored secrets, the database
address and password, the mail password. Handing that environment to a run
would hand any tenant's agent the keys to every other tenant.

So the run environment is built, not inherited (docs/rules/security.md, S4):
the API environment minus every variable the server reads for itself, plus
what the run needs (its streaming token, its user, that user's own
integration secrets). Provider credentials the operator set for builds
(``CLAUDE_CODE_OAUTH_TOKEN`` and the like) stay: the run needs them, and they
are the deployment's, not a tenant's. A provider for which the starter chose
a default AI account of their own gets that key instead
(``services/ai_accounts.py``).

``tests/backend/test_run_env.py`` reads every ``WORKPILOT_*`` name the
``server`` package uses and fails when one is neither stripped here nor listed
as passed to runs, so a new server setting cannot leak by default.
"""

from __future__ import annotations

from collections.abc import Mapping

#: Read by the server for itself (``server/config.py``, ``server/scripts``,
#: the deploy files). Never given to a run.
SERVER_ONLY_ENV: frozenset[str] = frozenset(
    {
        "WORKPILOT_SERVER_MODE",
        "WORKPILOT_DATABASE_URL",
        "WORKPILOT_JWT_SECRET",
        "WORKPILOT_JWT_ISSUER",
        "WORKPILOT_SECRETS_MASTER_KEY",
        "WORKPILOT_ACCESS_TOKEN_TTL_MINUTES",
        "WORKPILOT_REFRESH_TOKEN_TTL_DAYS",
        "WORKPILOT_INVITATION_TTL_HOURS",
        "WORKPILOT_PASSWORD_RESET_TTL_MINUTES",
        "WORKPILOT_USAGE_RETENTION_DAYS",
        "WORKPILOT_PAGE_ACTIVITY_RETENTION_DAYS",
        # The Prometheus scraper's token (routers/operations.py).
        "WORKPILOT_METRICS_TOKEN",
        # The usage report's defaults (services/report_settings.py).
        "WORKPILOT_REPORT_TIMEZONE",
        "WORKPILOT_REPORT_LANGUAGE",
        "WORKPILOT_PASSWORD_MIN_LENGTH",
        "WORKPILOT_PASSWORD_HIBP_CHECK",
        "WORKPILOT_PUBLIC_BASE_URL",
        "WORKPILOT_PUBLIC_STREAM_URL",
        "WORKPILOT_GITLAB_HOSTS",
        "WORKPILOT_SENTRY_HOSTS",
        "WORKPILOT_JIRA_HOSTS",
        "WORKPILOT_PUSH_ENABLED",
        "WORKPILOT_NEEDS_YOU_ENABLED",
        "WORKPILOT_REPOS_ROOT",
        "WORKPILOT_MAX_CONCURRENT_RUNS",
        "WORKPILOT_RUN_ISOLATION",
        "WORKPILOT_ENTRA_TENANT_ID",
        "WORKPILOT_ENTRA_CLIENT_ID",
        "WORKPILOT_OIDC_ISSUER",
        "WORKPILOT_OIDC_CLIENT_ID",
        "WORKPILOT_OIDC_NAME",
        "WORKPILOT_OIDC_SCOPES",
        "WORKPILOT_SELF_APPROVAL",
        "WORKPILOT_APPROVAL_QUORUM",
        "WORKPILOT_APPROVAL_ROLES",
        "WORKPILOT_APPROVAL_ESCALATION_HOURS",
        "WORKPILOT_APPROVAL_ESCALATION_ROLES",
        "WORKPILOT_SMTP_HOST",
        "WORKPILOT_SMTP_PORT",
        "WORKPILOT_SMTP_USER",
        "WORKPILOT_SMTP_PASSWORD",
        "WORKPILOT_SMTP_FROM",
        "WORKPILOT_SMTP_USE_TLS",
        "WORKPILOT_SMTP_USE_SSL",
        "WORKPILOT_ADMIN_PASSWORD",
        "WORKPILOT_WS_ALLOWED_ORIGINS",
        # Where the server is hosted (deploy/configure.py): the deploy's.
        "WORKPILOT_HOSTING",
        "WORKPILOT_BIND_ADDRESS",
        # The PostgreSQL password of deploy/docker-compose.yml, which reaches
        # the API through the same env file.
        "POSTGRES_PASSWORD",
    }
)

#: ``WORKPILOT_*`` names the server sets *for* a run. Whatever the API
#: process had under these names is replaced, never passed through.
RUN_ENV: frozenset[str] = frozenset(
    {
        "WORKPILOT_WS_TOKEN",
        "WORKPILOT_RUN_USER_ID",
        # The run's project brain (``run_isolation.project_brain_env``): the
        # server's own value would be one brain for every tenant.
        "WORKPILOT_BRAIN_DIR",
        "WORKPILOT_BRAIN_CONFIG",
        # The card's phone targets (``run_manager.card_environment``): the
        # server's own value would choose for every card.
        "WORKPILOT_MOBILE_TARGETS",
        # The run's usage pipe (``usage_records.UsageChannel``): a value the
        # server had would point the run at a descriptor that is not its own.
        "WORKPILOT_USAGE_FD",
        # The groups of the run's starter, whose ``team:`` memories it
        # recalls (``brain.lifecycle.scopes.TEAMS_ENV``).
        "WORKPILOT_RECALL_TEAMS",
        # The run's Jira: its project's site and its starter's token and
        # e-mail (``RUN_INTEGRATIONS``, ``services/jira_run_env.py``). What
        # the API process had would be one Jira for every tenant.
        "JIRA_URL",
        "JIRA_EMAIL",
        "JIRA_API_TOKEN",
        "JIRA_DEPLOYMENT",
        "JIRA_PROJECT_KEY",
        "JIRA_CLOUD_ID",
    }
)

#: Read by the API to reach the streaming server; harmless to a run, which
#: talks to the same server.
PASSED_TO_RUNS: frozenset[str] = frozenset({"WORKPILOT_WS_URL"})


def run_environment(
    server_env: Mapping[str, str], run_values: Mapping[str, str]
) -> dict[str, str]:
    """`server_env` without the server's own variables, plus `run_values`."""
    env = {
        name: value
        for name, value in server_env.items()
        if name not in SERVER_ONLY_ENV and name not in RUN_ENV
    }
    env.update(run_values)
    return env
