"""Server-side agent run execution.

Replaces the Electron AgentManager in server mode: runs are queued and
executed on the server as subprocesses (``runners/spec_runner.py`` for the
``spec`` phase, ``run.py`` for the others; see :func:`build_command`), never
interactive, tracked in the ``agent_runs`` table, and
streamed to clients through the existing WebSocket pipeline (the agent's
streaming wrapper authenticates with the injected WORKPILOT_WS_TOKEN).

Concurrency model:
- Global semaphore: at most ``MAX_CONCURRENT_RUNS`` agent processes.
- Per-spec exclusivity is enforced upstream by the claim model; the run
  manager additionally refuses two simultaneous runs on the same spec.
- A run survives client disconnections — it belongs to the server.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import sys
import tempfile
from collections.abc import Callable, Coroutine
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path

from server.authz.groups import project_group_names
from server.config import get_settings
from server.db.engine import get_session_factory
from server.db.models import AgentRun, SpecIndex, User
from server.services import ai_accounts
from server.services.events import emit_board_event
from server.services.jira_run_env import jira_run_env
from server.services.needs_you import notify_needs_you
from server.services.push import notify_run_finished
from server.services.run_env import run_environment
from server.services.run_isolation import (
    OFF,
    isolation_mode,
    prepare_run,
    project_brain_env,
)
from server.services.secrets import SecretsVaultError, get_user_secret
from server.services.status_history import follow_status, stop_following
from server.services.usage_records import finish_collecting, usage_channel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

logger = logging.getLogger(__name__)

#: The groups of the person who started a run, a JSON list of names: the run
#: recalls the ``team:`` memories of those groups, and of no other
#: (``brain.lifecycle.scopes.TEAMS_ENV``).
RECALL_TEAMS_ENV = "WORKPILOT_RECALL_TEAMS"

#: Error of a run the server was running when it stopped.
INTERRUPTED = "Interrupted: the server stopped while the run was queued or running"
#: Status of such a run: it did not fail, and its card offers to resume it
#: (``server/services/interrupted_runs.py``).
INTERRUPTED_STATUS = "interrupted"

BACKEND_DIR = Path(__file__).resolve().parents[2]

#: Extra ``run.py`` args per phase, mirroring what the Electron AgentManager
#: passes. A run is never interactive (stdin is closed): ``--auto-continue``
#: answers the build's own prompts, and the spec approval the build checks is
#: given on the card (``shared_board``) or by spec creation when the card asks
#: for no review, never by ``--force``.
PHASE_ARGS: dict[str, list[str]] = {
    "build": ["--auto-continue"],
    "qa": ["--qa"],
    "merge": ["--merge"],
    "pr": ["--create-pr"],
}

#: Writes the spec (and its plan) from the card's description, then stops:
#: ``runners/spec_runner.py --no-build``.
SPEC_PHASE = "spec"
#: Puts the card's published captures in its pull request, or takes them out,
#: once the team's review answered (``runners/pr_captures_runner.py sync``).
#: No agent runs; the forge is written with the starter's token.
CAPTURES_PHASE = "captures"
PHASES: tuple[str, ...] = (SPEC_PHASE, *PHASE_ARGS, CAPTURES_PHASE)


def _json_file(path: Path) -> dict:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


#: Read by ``mobile.prompt`` (the desktop sets it in ``agent/env-utils.ts``).
MOBILE_TARGETS_ENV = "WORKPILOT_MOBILE_TARGETS"


def card_environment(server_path: str, spec_name: str) -> dict[str, str]:
    """What a card's own settings add to its run, as the desktop does.

    Today the phone targets of the task form: without them a server run of
    an "Android only" card built every platform the app has.
    """
    metadata = _json_file(
        Path(server_path) / ".workpilot" / "specs" / spec_name / "task_metadata.json"
    )
    raw = metadata.get("mobileTargets")
    chosen = raw if isinstance(raw, list) else []
    targets = [p for p in ("android", "ios") if p in chosen]
    return {MOBILE_TARGETS_ENV: ",".join(targets)}


#: Where a ``pr`` run writes its result (``run.py --pr-result-file``), in its
#: scratch directory: the server learns the PR's address from it.
PR_RESULT_FILE = "pr_result.json"


def created_pr_url(scratch: Path) -> str:
    """The address of the PR a ``pr`` run created, or "".

    The file is the run's: only an https address of a sane length is kept.
    """
    try:
        result = json.loads((scratch / PR_RESULT_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return ""
    url = result.get("pr_url") if isinstance(result, dict) else None
    if not isinstance(url, str) or not url.startswith("https://") or len(url) > 500:
        return ""
    if any(c.isspace() or ord(c) < 32 for c in url):
        return ""
    return url


def pr_arguments(options: dict | None, scratch: Path) -> list[str]:
    """``run.py --create-pr`` arguments for the PR dialog's edits.

    The body is a person's long text: it goes through a file in the run's
    scratch directory, never argv. Fields were validated by
    ``PullRequestOptions``.
    """
    if not options:
        return []
    args: list[str] = []
    if options.get("title"):
        # One token: a title starting with "-" is not read as an option.
        args.append(f"--pr-title={options['title']}")
    if options.get("body") is not None:
        body_file = scratch / "pr_body.md"
        body_file.write_text(str(options["body"]), encoding="utf-8")
        args += ["--pr-body-file", str(body_file)]
    if options.get("target_branch"):
        args += ["--pr-target", str(options["target_branch"])]
    if options.get("draft"):
        args.append("--pr-draft")
    if options.get("ignore_cross_review"):
        args.append("--pr-ignore-cross-review")
    return args


def build_command(
    phase: str,
    spec_name: str,
    server_path: str,
    model: str | None,
    scratch: Path,
    pr: dict | None = None,
    may_skip_review: bool = False,
) -> list[str]:
    """The argv of one run. `scratch` is a private directory the run may use.

    ``may_skip_review`` is whether the person who starts the run holds the
    approval right (``review.approve``): only then does a card that asks for
    no review go on to its build.
    """
    if phase == SPEC_PHASE:
        spec_dir = Path(server_path) / ".workpilot" / "specs" / spec_name
        requirements = _json_file(spec_dir / "requirements.json")
        metadata = _json_file(spec_dir / "task_metadata.json")
        plan = _json_file(spec_dir / "implementation_plan.json")
        task = str(
            requirements.get("task_description")
            or plan.get("description")
            or plan.get("feature")
            or spec_name
        )
        # A file, not argv: the description is long and written by a person.
        task_file = scratch / "task.txt"
        task_file.write_text(task, encoding="utf-8")
        cmd = [
            sys.executable,
            str(BACKEND_DIR / "runners" / "spec_runner.py"),
            "--task-file",
            str(task_file),
            "--project-dir",
            server_path,
            "--spec-dir",
            str(spec_dir),
        ]
        # As in the app: a card that asks for no review goes on to its build
        # once its spec is written, when the person starting it may approve;
        # otherwise it waits for a member's approval.
        skip_review = metadata.get("requireReviewBeforeCoding", True) is False
        if skip_review and may_skip_review:
            cmd.append("--auto-approve")
        else:
            target = spec_dir / "task_metadata.json"
            if skip_review and not target.is_symlink():
                # The card now waits for a review: say so where the board and
                # the notifications read it (never through a link).
                metadata["requireReviewBeforeCoding"] = True
                target.write_text(json.dumps(metadata, indent=2), encoding="utf-8")
            cmd.append("--no-build")
    elif phase == CAPTURES_PHASE:
        # The runner takes no model: no agent runs.
        return [
            sys.executable,
            str(BACKEND_DIR / "runners" / "pr_captures_runner.py"),
            "sync",
            "--project-dir",
            server_path,
            "--spec-name",
            spec_name,
        ]
    else:
        cmd = [
            sys.executable,
            str(BACKEND_DIR / "run.py"),
            "--spec",
            spec_name,
            "--project-dir",
            server_path,
            *PHASE_ARGS[phase],
        ]
        if phase == "pr":
            cmd += pr_arguments(pr, scratch)
            cmd += ["--pr-result-file", str(scratch / PR_RESULT_FILE)]
    if model:
        cmd += ["--model", model]
    return cmd


@dataclass(frozen=True)
class RunIntegration:
    """An integration whose personal token a run receives from its launcher.

    ``label`` is the name an operator reads in a log; ``kind`` is the stored
    secret's kind and ``env_name`` the variable the run gets it in.
    """

    label: str
    kind: str
    env_name: str


#: Injected into the run env when the launching user configured them.
RUN_INTEGRATIONS: tuple[RunIntegration, ...] = (
    RunIntegration("Azure DevOps", "azure_pat", "AZURE_DEVOPS_PAT"),
    RunIntegration("Jira", "jira_token", "JIRA_API_TOKEN"),
    RunIntegration("Linear", "linear_api_key", "LINEAR_API_KEY"),
    RunIntegration("GitHub", "github_token", "GITHUB_TOKEN"),
    RunIntegration("GitLab", "gitlab_token", "GITLAB_TOKEN"),
)


class RunManagerError(RuntimeError):
    pass


async def _account_keys(db: AsyncSession, user_id: str) -> dict[str, str]:
    """The keys of the starter's default AI accounts (``services/ai_accounts``).

    They replace what the deployment set for the same provider: the run is
    the starter's, so it spends on their account. A key the vault cannot
    decrypt leaves every provider on the deployment's credentials, logged
    without the key.
    """
    try:
        return await ai_accounts.run_env(db, user_id)
    except SecretsVaultError as e:
        logger.warning("Could not read the AI accounts of a run: %s", type(e).__name__)
        return {}


#: How to read and keep a spec's approval around a build: installed by the
#: board (``shared_board.review``), since the server imports no feature unit
#: (``tests/test_import_contracts.py``) and the approval lives in ``review``.
_approval_holds: Callable[[Path], bool] | None = None
_carry_approval: Callable[[Path], None] | None = None


def set_approval_carry(
    holds: Callable[[Path], bool] | None, carry: Callable[[Path], None] | None
) -> None:
    """Install the approval check a build starts with, and the carry-over
    that keeps that approval over the plan the build wrote.

    Without the carry-over every build left the approval stale (it covers the
    plan, and a build writes its progress there), so a retry, a resume or the
    build a request for changes starts stopped at "review required"."""
    global _approval_holds, _carry_approval
    _approval_holds, _carry_approval = holds, carry


@dataclass(frozen=True)
class RunEnded:
    """A run the manager let go of: its project, card, phase and outcome,
    who started it and, for a ``pr`` run that succeeded, the PR's address."""

    project_id: str
    spec_name: str
    phase: str
    status: str
    user_id: str = ""
    pr_url: str = ""


#: Told of every run that ended, once the manager let go of it, for the same
#: reason as the approval carry: the execution waves
#: (``shared_features.waves.driver``) take their next step and time merge
#: conflicts; the Jira write-back (``shared_features.jira_write_back``)
#: links the PR and moves the issue.
_run_ended: list[Callable[[RunEnded], None]] = []


def add_run_ended_listener(listener: Callable[[RunEnded], None]) -> None:
    """Add what hears that a run of a project ended (once)."""
    if listener not in _run_ended:
        _run_ended.append(listener)


def remove_run_ended_listener(listener: Callable[[RunEnded], None]) -> None:
    """Stop telling ``listener`` (a test's)."""
    if listener in _run_ended:
        _run_ended.remove(listener)


#: What a run starts beside its agent, with the clone, the project and the
#: card, and cancels when it ends: the board's live changes
#: (``shared_board.live_changes``), set by the board that serves them, as
#: the server reaches nothing above it.
RunFollower = Callable[[Path, str, str], Coroutine[None, None, None]]
_run_followers: list[RunFollower] = []


def add_run_follower(follower: RunFollower) -> None:
    """Start ``follower`` beside every run from now on (once)."""
    if follower not in _run_followers:
        _run_followers.append(follower)


def remove_run_follower(follower: RunFollower) -> None:
    if follower in _run_followers:
        _run_followers.remove(follower)


def _tell_run_ended(event: RunEnded) -> None:
    # A listener only schedules its work (a task with its own failure
    # callback): it returns at once and never raises.
    for listener in tuple(_run_ended):
        listener(event)


def _approved_before_build(phase: str, spec_dir: Path) -> bool:
    return (
        phase == "build" and _approval_holds is not None and _approval_holds(spec_dir)
    )


def _keep_approval(spec_dir: Path) -> None:
    if _carry_approval is None:
        return
    try:
        _carry_approval(spec_dir)
    except OSError as exc:
        logger.warning("Approval of %s not carried over: %s", spec_dir.name, exc)


def keep_approval(spec_dir: Path) -> None:
    """Carry a build's approval over the plan it wrote, as a build that ended
    does: for the resume of a build a restart interrupted, which started
    approved (``AgentRun.started_approved``) and never got to keep it."""
    _keep_approval(spec_dir)


def _mint_ws_token(run_id: str, hours: int = 12) -> str:
    """Service token for the agent's streaming connection.

    It names its run: the streaming server opens that run's channel for it and
    nothing else (``server.authz.ws_channels``), and the REST API grants it no
    permission at all.
    """
    import jwt as pyjwt

    settings = get_settings()
    now = datetime.now(UTC)
    return pyjwt.encode(
        {
            "iss": settings.jwt_issuer,
            "sub": "service:agent",
            "name": "WorkPilot Agent",
            "role": "service",
            "run": run_id,
            "iat": int(now.timestamp()),
            "exp": int((now + timedelta(hours=hours)).timestamp()),
        },
        settings.jwt_secret,
        algorithm="HS256",
    )


#: Each operator warning is logged once per process, not once per run.
_WARNED: set[str] = set()


def _warn_once(key: str, message: str) -> None:
    if key not in _WARNED:
        _WARNED.add(key)
        logger.warning(message)


def confine(
    cmd: list[str], project_id: str, server_path: str, scratch: Path, env: dict
) -> list[str]:
    """The run's argv, started confined to its own project unless the
    operator turned isolation off (``server.services.run_isolation``). Either
    way its brain is its project's."""
    settings = get_settings()
    env.update(project_brain_env(settings.repos_root, project_id))
    if isolation_mode() == OFF:
        _warn_once(
            "off",
            "WORKPILOT_RUN_ISOLATION=off: runs can read every project on this server",
        )
        return cmd
    if getattr(os, "geteuid", lambda: -1)() == 0:
        _warn_once(
            "root",
            "The server runs as root: CAP_SYS_PTRACE lets a run read other "
            "processes' environment despite its isolation; run it unprivileged",
        )
    prefix = prepare_run(
        project_id=project_id,
        clone=Path(server_path),
        scratch=scratch,
        repos_root=settings.repos_root,
        database_url=settings.database_url,
        env=env,
    )
    return [*prefix, *cmd]


#: How long a project delete waits for its runs to end once stopped.
STOP_TIMEOUT_SECONDS = 15.0


async def wait_until_ended(alive: Callable[[], bool], timeout: float) -> None:
    """Wait while ``alive()`` holds, at most ``timeout`` seconds."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while alive() and loop.time() < deadline:
        await asyncio.sleep(0.05)


class RunManager:
    """Singleton orchestrating server-side agent subprocesses."""

    def __init__(self) -> None:
        self._semaphore: asyncio.Semaphore | None = None
        self._active: dict[str, asyncio.subprocess.Process] = {}  # run_id -> proc
        self._running_specs: set[str] = set()
        self._cancelled: set[str] = set()  # run_ids terminated on request
        # run_ids this process queued and has not finished: what a restart loses.
        self._tracked: set[str] = set()
        # run_id -> project_id of the runs above: what a project delete stops.
        self._projects: dict[str, str] = {}
        # run_id -> who started it: what "stop my agents" stops.
        self._starters: dict[str, str] = {}

    def _get_semaphore(self) -> asyncio.Semaphore:
        if self._semaphore is None:
            self._semaphore = asyncio.Semaphore(get_settings().max_concurrent_runs)
        return self._semaphore

    def admission(self) -> asyncio.Semaphore:
        """The deployment-wide ceiling every agent process waits on, project
        jobs (``server.services.project_jobs``) included."""
        return self._get_semaphore()

    async def run_env(
        self, user_id: str, run_id: str, project_id: str | None = None
    ) -> dict[str, str]:
        """The environment of one agent process, as :meth:`_build_env`."""
        return await self._build_env(user_id, run_id, project_id)

    async def start_run(
        self,
        spec: SpecIndex,
        project_id: str,
        server_path: str,
        phase: str,
        user_id: str,
        model: str | None = None,
        org_id: str | None = None,
        pr: dict | None = None,
        may_skip_review: bool = False,
    ) -> AgentRun:
        """Queue a run and return its DB row immediately (status=queued).

        ``org_id`` applies the tenant's own concurrency and budget ceiling on
        top of the deployment-wide semaphore. Without it one organization
        queueing twenty builds would own the server, since the global semaphore
        cannot tell whose work it is admitting.
        """
        if phase not in PHASES:
            raise RunManagerError(f"Unknown phase: {phase}")
        if spec.id in self._running_specs:
            raise RunManagerError("A run is already in progress for this spec")

        if org_id:
            from server.services.quotas import enforce_run_quota

            async with get_session_factory()() as quota_db:
                # Raises HTTPException(429/402) — checked before the spec is
                # reserved, so a refused run leaves no reservation behind.
                await enforce_run_quota(quota_db, org_id, user_id, project_id)

        # Reserve the spec BEFORE the first await. The reservation used to
        # happen after the DB round-trip below, so two concurrent requests
        # could both pass the check above and launch two agent processes on
        # the same worktree.
        self._running_specs.add(spec.id)
        try:
            async with get_session_factory()() as db:
                run = AgentRun(
                    spec_id=spec.id,
                    phase=phase,
                    started_by=user_id,
                    model=model,
                    status="queued",
                )
                db.add(run)
                await db.commit()
                run_id = run.id
        except Exception:
            self._running_specs.discard(spec.id)
            raise
        self._tracked.add(run_id)
        self._projects[run_id] = project_id
        self._starters[run_id] = user_id

        asyncio.get_running_loop().create_task(
            self._execute(
                run_id=run_id,
                spec_id=spec.id,
                spec_name=spec.spec_name,
                project_id=project_id,
                server_path=server_path,
                phase=phase,
                user_id=user_id,
                model=model,
                pr=pr,
                may_skip_review=may_skip_review,
            )
        )
        return run

    def is_running(self, spec_id: str) -> bool:
        """Whether a run is queued or active on this spec."""
        return spec_id in self._running_specs

    async def cancel_run(self, run_id: str) -> bool:
        """Stop a run this process holds, whether it runs or still waits.

        A queued run (waiting for a free slot, or building its environment)
        has no process yet: it is marked, and :meth:`_execute` ends it as
        cancelled instead of starting the agent. It used to answer False, so
        Stop did nothing and the run started later anyway.
        """
        if run_id not in self._tracked:
            return False
        self._cancelled.add(run_id)
        proc = self._active.get(run_id)
        if proc is not None:
            try:
                proc.terminate()
            except ProcessLookupError:
                # It ended on its own and is not reaped yet: nothing to stop.
                # Windows reports it here; elsewhere asyncio ignores it.
                pass
        return True

    async def stop_project(
        self, project_id: str, timeout: float = STOP_TIMEOUT_SECONDS
    ) -> int:
        """Stop every run of a project and wait until they have ended.

        Called before a project is deleted: its clone is removed right after,
        and an agent still running in it would write into a directory that no
        longer exists, then record its end on a row that is gone. Returns how
        many runs were stopped; gives up waiting after ``timeout`` seconds.
        """
        held = self.active_runs(project_id)
        runs = await self.stop_runs(project_id)
        await wait_until_ended(
            lambda: any(run in self._tracked for run in held), timeout
        )
        return len(runs)

    def active_runs(self, project_id: str, started_by: str | None = None) -> list[str]:
        """The runs of a project this process holds, only ``started_by``'s when given."""
        return [
            run
            for run, owner in self._projects.items()
            if owner == project_id
            and (started_by is None or self._starters.get(run) == started_by)
        ]

    async def stop_runs(
        self, project_id: str, started_by: str | None = None
    ) -> list[str]:
        """Stop the project's runs (only those ``started_by`` started, when
        given) without waiting for them to end; the ids stopped.

        A run already stopped and still winding down is not stopped again,
        nor counted: a second Stop right after the first one names only the
        runs it stopped itself.
        """
        runs = [
            run
            for run in self.active_runs(project_id, started_by)
            if run not in self._cancelled
        ]
        for run_id in runs:
            await self.cancel_run(run_id)
        return runs

    async def settle_orphans(self) -> int:
        """Mark interrupted the runs left queued or running by a server that stopped.

        Nothing will ever finish them: they showed as running forever and
        counted against the organization's run quota, so every new run got a
        429 after a restart during builds. They used to be marked failed; an
        interrupted run did not fail, and the person who started it (or an
        owner of the project) is offered to resume it from where it stopped
        (``server/services/interrupted_runs.py``). Returns how many were settled.
        """
        async with get_session_factory()() as db:
            runs = await db.scalars(
                select(AgentRun).where(AgentRun.status.in_(("queued", "running")))
            )
            settled = 0
            for run in runs:
                if run.id in self._tracked:
                    continue
                run.status = INTERRUPTED_STATUS
                run.error = INTERRUPTED
                run.finished_at = datetime.now(UTC)
                settled += 1
            if settled:
                await db.commit()
        if settled:
            logger.info("Settled %d run(s) interrupted by a server stop", settled)
        return settled

    async def _build_env(
        self, user_id: str, run_id: str, project_id: str | None = None
    ) -> dict[str, str]:
        """Run env: the server env without its own secrets, the run's WS token,
        the launcher's integration secrets (``server.services.run_env``) and
        their groups in the project's organization (`RECALL_TEAMS_ENV`)."""

        env = run_environment(
            os.environ,
            {
                "WORKPILOT_WS_TOKEN": _mint_ws_token(run_id),
                "WORKPILOT_RUN_USER_ID": user_id,
            },
        )
        async with get_session_factory()() as db:
            teams = (
                await project_group_names(db, user_id, project_id) if project_id else []
            )
            env[RECALL_TEAMS_ENV] = json.dumps(teams, ensure_ascii=False)
            for integration in RUN_INTEGRATIONS:
                try:
                    value = await get_user_secret(db, user_id, integration.kind)
                except Exception as e:  # vault misconfig must not block runs
                    # The integration's display name and the error type only:
                    # the backend that raised may quote the value it handled,
                    # and the operator still learns which integration to fix.
                    logger.warning(
                        "Could not load the %s token for a run: %s",
                        integration.label,
                        type(e).__name__,
                    )
                    continue
                if value:
                    env[integration.env_name] = value
            if project_id and env.get("JIRA_API_TOKEN"):
                try:
                    env.update(await jira_run_env(db, project_id, user_id))
                except SecretsVaultError as e:
                    logger.warning(
                        "Could not load the Jira e-mail for a run: %s", type(e).__name__
                    )
            env.update(await _account_keys(db, user_id))
        return env

    async def _execute(
        self,
        run_id: str,
        spec_id: str,
        spec_name: str,
        project_id: str,
        server_path: str,
        phase: str,
        user_id: str,
        model: str | None,
        pr: dict | None = None,
        may_skip_review: bool = False,
    ) -> None:
        status = "failed"
        pr_url = ""
        follower: asyncio.Task[None] | None = None
        followers: list[asyncio.Task[None]] = []
        try:
            async with self._get_semaphore():
                if run_id in self._cancelled:
                    # Stopped while it waited for a slot: never start the agent.
                    status = "cancelled"
                    await self._set_run_status(run_id, "cancelled")
                    await self._notify(
                        project_id,
                        spec_id,
                        spec_name,
                        run_id,
                        phase,
                        user_id,
                        "cancelled",
                    )
                    return
                spec_dir = Path(server_path) / ".workpilot" / "specs" / spec_name
                approved = _approved_before_build(phase, spec_dir)
                await self._set_run_status(run_id, "running", started_approved=approved)
                await self._notify(
                    project_id, spec_id, spec_name, run_id, phase, user_id, "running"
                )
                # Each status the run's agents give the card, in its history.
                follower = asyncio.create_task(
                    follow_status(Path(server_path), spec_name, user_id)
                )
                followers = [
                    asyncio.create_task(
                        follow(Path(server_path), project_id, spec_name)
                    )
                    for follow in _run_followers
                ]
                with tempfile.TemporaryDirectory(prefix="workpilot-run-") as scratch:
                    cmd = build_command(
                        phase,
                        spec_name,
                        server_path,
                        model,
                        Path(scratch),
                        pr,
                        may_skip_review,
                    )
                    env = await self._build_env(user_id, run_id, project_id)
                    # Always set, empty for "every platform": the server's own
                    # environment must not choose for a card.
                    env.update(card_environment(server_path, spec_name))
                    cmd = confine(cmd, project_id, server_path, Path(scratch), env)
                    channel = await usage_channel(project_id, user_id, run_id=run_id)
                    env.update(channel.env)
                    logger.info("Run %s starting: %s", run_id, " ".join(cmd[:6]))
                    spawned = False
                    try:
                        proc = await asyncio.create_subprocess_exec(
                            *cmd,
                            cwd=str(BACKEND_DIR),
                            env=env,
                            # Never interactive: a prompt would wait forever.
                            stdin=asyncio.subprocess.DEVNULL,
                            stdout=asyncio.subprocess.DEVNULL,  # agents log to task_logs/WS
                            stderr=asyncio.subprocess.PIPE,
                            pass_fds=channel.pass_fds,
                        )
                        spawned = True
                    finally:
                        if not spawned:
                            # No process holds the pipe: release both ends.
                            channel.close()
                    channel.started()
                    counting = asyncio.create_task(channel.collect())
                    self._active[run_id] = proc
                    if run_id in self._cancelled:
                        # Stop arrived while the environment was being built.
                        proc.terminate()
                    _, stderr = await proc.communicate()
                    await finish_collecting(counting)
                    if phase == "pr" and proc.returncode == 0:
                        pr_url = created_pr_url(Path(scratch))
                await stop_following(follower)
                for task in followers:
                    await stop_following(task)
                if approved:
                    _keep_approval(spec_dir)

                if run_id in self._cancelled:
                    # terminate() makes the process exit non-zero; that is a
                    # cancellation, not a failure.
                    await self._set_run_status(run_id, "cancelled")
                    status = "cancelled"
                elif proc.returncode == 0:
                    await self._set_run_status(run_id, "succeeded")
                    status = "succeeded"
                else:
                    tail = (stderr or b"").decode(errors="replace")[-2000:]
                    await self._set_run_status(run_id, "failed", error=tail)
                    status = "failed"
                await self._notify(
                    project_id, spec_id, spec_name, run_id, phase, user_id, status
                )
        except Exception as e:
            logger.exception("Run %s crashed in the manager", run_id)
            await self._set_run_status(run_id, "failed", error=str(e)[:2000])
        finally:
            await stop_following(follower)
            for task in followers:
                await stop_following(task)
            self._active.pop(run_id, None)
            self._running_specs.discard(spec_id)
            self._cancelled.discard(run_id)
            self._tracked.discard(run_id)
            self._projects.pop(run_id, None)
            self._starters.pop(run_id, None)
            _tell_run_ended(
                RunEnded(project_id, spec_name, phase, status, user_id, pr_url)
            )

    async def _set_run_status(
        self,
        run_id: str,
        status: str,
        error: str | None = None,
        started_approved: bool = False,
    ) -> None:
        async with get_session_factory()() as db:
            run = await db.get(AgentRun, run_id)
            if run is None:
                return
            run.status = status
            run.error = error
            if started_approved:
                run.started_approved = True
            if status in {"succeeded", "failed", "cancelled"}:
                run.finished_at = datetime.now(UTC)
            await db.commit()

    async def _notify(
        self,
        project_id: str,
        spec_id: str,
        spec_name: str,
        run_id: str,
        phase: str,
        user_id: str,
        status: str,
    ) -> None:
        async with get_session_factory()() as db:
            user_name = await db.scalar(
                select(User.display_name).where(User.id == user_id)
            )
        notify_run_finished(project_id, spec_name, phase, status, user_id, spec_id)
        notify_needs_you(project_id, spec_name, phase, status, user_id)
        emit_board_event(
            project_id,
            "spec_status_changed",
            {
                "spec_id": spec_id,
                "spec_name": spec_name,
                "run_id": run_id,
                "phase": phase,
                "run_status": status,
                "user_id": user_id,
                "user_name": user_name or "",
            },
        )


_run_manager: RunManager | None = None


def get_run_manager() -> RunManager:
    global _run_manager
    if _run_manager is None:
        _run_manager = RunManager()
    return _run_manager
