"""ORM models for multi-user server mode.

Conventions:
- Primary keys are UUID4 stored as 36-char strings (portable across
  PostgreSQL and the SQLite fallback used in dev/tests).
- Timestamps are timezone-aware UTC.
- The filesystem (``.workpilot/`` folders in server-side clones) stays the
  source of truth for spec *content*; the DB is the source of truth for
  identity, membership, claims and audit.
"""

from __future__ import annotations

import enum
import uuid
from datetime import UTC, date, datetime

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    event,
    select,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


def _uuid() -> str:
    return str(uuid.uuid4())


def _utcnow() -> datetime:
    return datetime.now(UTC)


class Base(DeclarativeBase):
    pass


class GlobalRole(str, enum.Enum):
    """Platform-level role, stored on ``users.role``.

    Since multi-tenancy, this says what a user is to the *deployment*, not to
    an organization: ``ADMIN`` is the super-admin who operates the server
    across tenants. Business roles live in ``org_members.role_id``.

    The values are deliberately unchanged — they are baked into access-token
    claims and read by the desktop app — so an existing deployment keeps
    working across the upgrade.
    """

    ADMIN = "admin"
    MEMBER = "member"
    VIEWER = "viewer"


class ProjectRole(str, enum.Enum):
    OWNER = "owner"
    MEMBER = "member"
    VIEWER = "viewer"


class IdentityProvider(str, enum.Enum):
    LOCAL = "local"
    ENTRA = "entra"
    # Any OpenID Connect provider (``server/auth/oidc_generic.py``).
    OIDC = "oidc"


class RoleScope(str, enum.Enum):
    ORG = "org"
    PROJECT = "project"


class Organization(Base):
    """A tenant.

    Everything a tenant owns hangs off this row: its members, its projects and
    therefore its specs, runs and audit entries. Isolation is enforced by
    scoping every query on ``org_id``, never by the filesystem — server-side
    clones live under ``REPOS_ROOT/{project_id}`` and a project id alone says
    nothing about who may read it.
    """

    __tablename__ = "organizations"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    name: Mapped[str] = mapped_column(String(200))
    slug: Mapped[str] = mapped_column(String(100), unique=True, index=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    # Free-form org settings. ``disabled_permissions`` (a list of catalog keys)
    # is subtracted from every member's effective set — a licence tier or a
    # deployment-wide feature switch, expressed in the same vocabulary as roles.
    settings: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )

    members: Mapped[list[OrgMember]] = relationship(
        back_populates="organization", cascade="all, delete-orphan"
    )


class Role(Base):
    """A named bundle of permission keys.

    ``org_id IS NULL`` marks a built-in role: shared by every organization,
    seeded from :mod:`server.authz.roles`, and read-only in the console. A
    custom role belongs to exactly one organization.

    ``permissions`` holds catalog keys, validated against
    :mod:`server.authz.catalog` on write. The catalog itself is not a table:
    a permission the code does not implement cannot gate anything, so a second
    copy in the database could only ever drift.
    """

    __tablename__ = "roles"
    __table_args__ = (
        UniqueConstraint("org_id", "slug", name="uq_role_org_slug"),
        Index("ix_roles_org", "org_id"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    org_id: Mapped[str | None] = mapped_column(
        ForeignKey("organizations.id", ondelete="CASCADE"), nullable=True
    )
    slug: Mapped[str] = mapped_column(String(60))
    name: Mapped[str] = mapped_column(String(120))
    description: Mapped[str] = mapped_column(Text, default="")
    is_system: Mapped[bool] = mapped_column(Boolean, default=False)
    scope: Mapped[str] = mapped_column(String(20), default=RoleScope.ORG.value)
    permissions: Mapped[list] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )


class OrgMember(Base):
    """A user's membership of, and role in, one organization."""

    __tablename__ = "org_members"
    __table_args__ = (UniqueConstraint("org_id", "user_id", name="uq_org_member"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    org_id: Mapped[str] = mapped_column(
        ForeignKey("organizations.id", ondelete="CASCADE"), index=True
    )
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    role_id: Mapped[str] = mapped_column(ForeignKey("roles.id", ondelete="RESTRICT"))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )

    organization: Mapped[Organization] = relationship(back_populates="members")


class OrgQuota(Base):
    """Per-tenant limits.

    A shared deployment needs a ceiling per tenant or one organization's runs
    starve every other: ``max_concurrent_runs`` becomes a per-org semaphore in
    ``services.run_manager`` instead of the single global one.

    ``NULL`` means unlimited for that dimension.
    """

    __tablename__ = "org_quotas"

    org_id: Mapped[str] = mapped_column(
        ForeignKey("organizations.id", ondelete="CASCADE"), primary_key=True
    )
    max_users: Mapped[int | None] = mapped_column(Integer, nullable=True)
    max_projects: Mapped[int | None] = mapped_column(Integer, nullable=True)
    max_concurrent_runs: Mapped[int | None] = mapped_column(Integer, nullable=True)
    monthly_token_budget: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # When False a budget overrun warns; when True it refuses to start runs.
    enforce_hard_stop: Mapped[bool] = mapped_column(Boolean, default=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, onupdate=_utcnow
    )


class User(Base):
    __tablename__ = "users"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    email: Mapped[str] = mapped_column(String(320), unique=True, index=True)
    display_name: Mapped[str] = mapped_column(String(200))
    avatar_url: Mapped[str | None] = mapped_column(String(2000), nullable=True)
    role: Mapped[str] = mapped_column(String(20), default=GlobalRole.MEMBER.value)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )

    identities: Mapped[list[UserIdentity]] = relationship(
        back_populates="user", cascade="all, delete-orphan"
    )


class UserIdentity(Base):
    """One login method for a user (local password, Entra ID or OIDC subject).

    A single user may have both: e.g. an admin with a local password who
    also signs in with SSO. ``subject`` is the Entra ``oid`` claim for
    provider=entra, ``<issuer>|<sub>`` for provider=oidc, or the (lowercased)
    email for provider=local.
    """

    __tablename__ = "user_identities"
    __table_args__ = (
        UniqueConstraint("provider", "subject", name="uq_identity_provider_subject"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    provider: Mapped[str] = mapped_column(String(20))
    subject: Mapped[str] = mapped_column(String(320))
    password_hash: Mapped[str | None] = mapped_column(String(300), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )

    user: Mapped[User] = relationship(back_populates="identities")


class AuthSession(Base):
    """A refresh-token session. The refresh token itself is never stored —
    only its SHA-256 hash. Rotation: each /auth/refresh revokes the row and
    creates a new one."""

    __tablename__ = "auth_sessions"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    refresh_token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    user_agent: Mapped[str | None] = mapped_column(String(400), nullable=True)
    ip: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    # The sign-in this session comes from, kept across refreshes: what the
    # audit log names an action's session by (``jwt_tokens.LOGIN_METHODS``).
    login_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    login_method: Mapped[str | None] = mapped_column(String(16), nullable=True)


class AccessToken(Base):
    """A personal access token for the board's MCP endpoint (``/mcp``).

    Made by a person in the app, for one organization, to give an AI app
    (Claude Code, Codex, Cursor...) their access to the boards of that
    organization's projects. Only its SHA-256 hash is stored, with a short
    prefix to tell tokens apart in a list. ``scope`` is ``read`` or ``write``:
    a read token cannot create or edit a card whatever the person's role. It
    opens ``/mcp`` and nothing else (``server/auth/access_tokens.py``,
    ``shared_board/mcp_http.py``).
    """

    __tablename__ = "access_tokens"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    org_id: Mapped[str] = mapped_column(
        ForeignKey("organizations.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(80))
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    prefix: Mapped[str] = mapped_column(String(16))
    scope: Mapped[str] = mapped_column(String(10), default="read")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    last_used_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    revoked_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    #: A task token (prospective P7) reaches this project only, and lasts
    #: while ``card_id`` is not done; both are None for a personal token.
    project_id: Mapped[str | None] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), nullable=True, index=True
    )
    card_id: Mapped[str | None] = mapped_column(String(120), nullable=True)


class Project(Base):
    __tablename__ = "projects"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    # The owning tenant. Every project query is scoped on this.
    org_id: Mapped[str] = mapped_column(
        ForeignKey("organizations.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(200))
    repo_url: Mapped[str] = mapped_column(String(2000))
    default_branch: Mapped[str] = mapped_column(String(200), default="main")
    # Absolute path of the server-side clone (under REPOS_ROOT/{project_id}).
    server_path: Mapped[str] = mapped_column(String(2000))
    created_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )

    members: Mapped[list[ProjectMember]] = relationship(
        back_populates="project", cascade="all, delete-orphan"
    )


class ProjectMember(Base):
    __tablename__ = "project_members"
    __table_args__ = (
        UniqueConstraint("project_id", "user_id", name="uq_project_member"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    project_id: Mapped[str] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), index=True
    )
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    # Kept and still written alongside ``role_id``: ``require_project_role`` and
    # its tests rank these three values, and a project-scoped custom role is an
    # addition to that ladder rather than a replacement for it.
    role: Mapped[str] = mapped_column(String(20), default=ProjectRole.MEMBER.value)
    # Optional project-scoped role granting permissions on top of the org role.
    role_id: Mapped[str | None] = mapped_column(
        ForeignKey("roles.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )

    project: Mapped[Project] = relationship(back_populates="members")


class UserGroup(Base):
    """A group of people in one organization (« Front team », « QA »).

    A group carries what its members inherit: optionally an organization role
    (its permissions are added to each member's own, never removed), and a
    project role on the projects it is given (``ProjectGroup``). A member's
    effective project role is the highest of their own and their groups'.
    Only people who belong to the organization count: leaving it ends every
    group membership in it.
    """

    __tablename__ = "user_groups"
    __table_args__ = (UniqueConstraint("org_id", "name", name="uq_group_org_name"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    org_id: Mapped[str] = mapped_column(
        ForeignKey("organizations.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(120))
    description: Mapped[str] = mapped_column(Text, default="")
    # An organization role every member inherits on top of their own.
    role_id: Mapped[str | None] = mapped_column(
        ForeignKey("roles.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )


class GroupMember(Base):
    __tablename__ = "group_members"
    __table_args__ = (UniqueConstraint("group_id", "user_id", name="uq_group_member"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    group_id: Mapped[str] = mapped_column(
        ForeignKey("user_groups.id", ondelete="CASCADE"), index=True
    )
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )


class ProjectGroup(Base):
    """A group's role on a project: each of its members has at least it."""

    __tablename__ = "project_groups"
    __table_args__ = (
        UniqueConstraint("project_id", "group_id", name="uq_project_group"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    project_id: Mapped[str] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), index=True
    )
    group_id: Mapped[str] = mapped_column(
        ForeignKey("user_groups.id", ondelete="CASCADE"), index=True
    )
    role: Mapped[str] = mapped_column(String(20), default=ProjectRole.MEMBER.value)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )


class SpecIndex(Base):
    """Queryable mirror of ``.workpilot/specs/{spec_name}`` on the server FS.

    Content lives on disk; this row carries what the FS cannot: who created
    the spec, who currently holds the exclusive claim, and a status snapshot
    for board queries without touching the FS.
    """

    __tablename__ = "specs_index"
    __table_args__ = (
        UniqueConstraint("project_id", "spec_name", name="uq_spec_project_name"),
        Index("ix_specs_index_status", "status"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    project_id: Mapped[str] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), index=True
    )
    spec_name: Mapped[str] = mapped_column(String(300))
    status: Mapped[str] = mapped_column(String(40), default="backlog")
    claimed_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    claimed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    created_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, onupdate=_utcnow
    )


class SpecCriticality(Base):
    """How critical a person said a card is, which sets how many approve it.

    A card with no row takes its criticality from the spec's own assessment
    (``server/authz/approval_policy.py``), never below ``medium``.
    """

    __tablename__ = "spec_criticality"

    project_id: Mapped[str] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True
    )
    spec_name: Mapped[str] = mapped_column(String(300), primary_key=True)
    criticality: Mapped[str] = mapped_column(String(10))
    set_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    set_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class SpecApproval(Base):
    """One person's approval of a card's spec and plan, as they then stood.

    ``content_hash`` is the SHA-256 of ``spec.md`` and the plan when it was
    given: an edit afterwards voids it. ``slot_id`` is whose approval it is:
    the person's own, or the approver they stand in for (``acting_for``,
    through a delegation). The row stays when its person leaves: it is the
    record of who approved what.
    """

    __tablename__ = "spec_approvals"
    __table_args__ = (
        UniqueConstraint(
            "project_id",
            "spec_name",
            "content_hash",
            "slot_id",
            name="uq_spec_approval",
        ),
        Index("ix_spec_approvals_card", "project_id", "spec_name"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    project_id: Mapped[str] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE")
    )
    spec_name: Mapped[str] = mapped_column(String(300))
    content_hash: Mapped[str] = mapped_column(String(64))
    user_id: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    slot_id: Mapped[str] = mapped_column(String(36))
    acting_for: Mapped[str | None] = mapped_column(String(36), nullable=True)
    criticality: Mapped[str] = mapped_column(String(10))
    # The role slugs that approval was given with (the stand-in's: the
    # approver they act for), for the roles a criticality asks for.
    roles: Mapped[list] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )


class ApprovalDelegation(Base):
    """An approver's right to approve on a project, lent for a while.

    From ``starts_at`` to ``ends_at``, ``to_user_id`` approves the cards of
    ``project_id`` in the name of ``from_user_id``, as long as that person
    may still approve there. A delegate never lends it on.
    """

    __tablename__ = "approval_delegations"
    __table_args__ = (Index("ix_delegations_to_user", "to_user_id", "ends_at"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    org_id: Mapped[str] = mapped_column(
        ForeignKey("organizations.id", ondelete="CASCADE")
    )
    project_id: Mapped[str] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), index=True
    )
    from_user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE")
    )
    to_user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    ends_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )
    revoked_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )


class ApprovalEscalation(Base):
    """A card whose plan waited too long, and when the second group heard of it.

    One row per spec run whose plan waited: a later spec run starts a new
    wait, which may escalate again (``services/approval_escalation.py``).
    """

    __tablename__ = "approval_escalations"

    run_id: Mapped[str] = mapped_column(
        ForeignKey("agent_runs.id", ondelete="CASCADE"), primary_key=True
    )
    project_id: Mapped[str] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), index=True
    )
    spec_name: Mapped[str] = mapped_column(String(300))
    criticality: Mapped[str] = mapped_column(String(10))
    notified: Mapped[int] = mapped_column(Integer, default=0)
    escalated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )


class AgentRun(Base):
    __tablename__ = "agent_runs"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    spec_id: Mapped[str] = mapped_column(
        ForeignKey("specs_index.id", ondelete="CASCADE"), index=True
    )
    phase: Mapped[str] = mapped_column(
        String(40)
    )  # spec / planning / coding / qa / merge
    started_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    provider: Mapped[str | None] = mapped_column(String(40), nullable=True)
    model: Mapped[str | None] = mapped_column(String(120), nullable=True)
    status: Mapped[str] = mapped_column(String(20), default="queued")
    # queued / running / succeeded / failed / cancelled, or interrupted: the
    # server stopped while it was queued or running (``settle_orphans``).
    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )
    finished_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    # A build that started with a valid approval of its plan: resumed after an
    # interruption, it keeps that approval over the progress it wrote.
    started_approved: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default="0"
    )
    # When someone answered the offer to resume this interrupted run (resumed
    # it, or « Later »): it is not offered again.
    resume_answered_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )


class ProjectJob(Base):
    """A feature's runner launched on a project's clone (roadmap, ideation...).

    Not tied to a card, unlike ``AgentRun``: it writes the feature's own
    files under ``.workpilot/<feature>/`` (``shared_features``). Counted with
    the runs in the organization's concurrency quota.
    """

    __tablename__ = "project_jobs"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    project_id: Mapped[str] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), index=True
    )
    feature: Mapped[str] = mapped_column(String(40))
    started_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    status: Mapped[str] = mapped_column(String(20), default="queued")
    # queued / running / succeeded / failed / cancelled, or interrupted: the
    # server stopped while it was queued or running (``settle_orphans``).
    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )
    finished_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    # A build that started with a valid approval of its plan: resumed after an
    # interruption, it keeps that approval over the progress it wrote.
    started_approved: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default="0"
    )
    # When someone answered the offer to resume this interrupted run (resumed
    # it, or « Later »): it is not offered again.
    resume_answered_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )


class InsightSession(Base):
    """One person's Insights conversation on a server project.

    Its owner writes it (sends a message, renames it, deletes it); every
    member of the project reads it. Each answer is a project job running the
    insights runner on the clone (``shared_features/insights.py``).
    """

    __tablename__ = "insight_sessions"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    project_id: Mapped[str] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), index=True
    )
    owner_id: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    title: Mapped[str] = mapped_column(String(200), default="")
    #: The messages, a JSON list; the model and effort, a JSON object.
    messages: Mapped[str] = mapped_column(Text, default="[]")
    model_settings: Mapped[str | None] = mapped_column(Text, nullable=True)
    #: The job answering its last message, while it runs and after.
    job_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )


class PushDevice(Base):
    """A phone that receives a person's notifications (the mobile app).

    The token is the Expo push token the app obtained on that phone; it names
    a device, not a person, so registering it again under another account
    moves it (one phone, one signed-in person). ``locale`` picks the language
    of the text the server sends.
    """

    __tablename__ = "push_devices"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    token: Mapped[str] = mapped_column(String(200), unique=True)
    platform: Mapped[str] = mapped_column(String(10))  # ios / android
    locale: Mapped[str] = mapped_column(String(8), default="en")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )
    last_seen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )


class UserPreference(Base):
    """A person's interface choices, the same on every device they sign in on.

    ``theme`` is the mode (light, dark, system) and ``color_theme`` one of the
    desktop's colour themes; ``server.services.preferences`` holds the closed
    lists. One row per person, created on the first save.
    """

    __tablename__ = "user_preferences"

    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    theme: Mapped[str] = mapped_column(String(10))
    color_theme: Mapped[str] = mapped_column(String(20))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, onupdate=_utcnow
    )


class UserMenuLayout(Base):
    """How a person arranged the desktop's left menu, the same on every desktop.

    ``layout`` is the JSON object the desktop keeps in its sidebar preferences
    (``apps/frontend/src/shared/utils/menu-layout.ts``): the order of the
    spaces and of their pages, the pages moved to another space, the pins and
    the pages hidden. ``server.services.preferences`` checks it. One row per
    person, created on the first save.
    """

    __tablename__ = "user_menu_layouts"

    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    layout: Mapped[dict] = mapped_column(JSON, default=dict)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, onupdate=_utcnow
    )


class NeedsYouChannel(Base):
    """Where a person is told a card needs them: ntfy, Telegram or Teams.

    One row per person and channel (``services/needs_you.py``). ``settings``
    holds what is not a secret (the ntfy server, the Telegram chat id);
    ``encrypted_secrets`` the rest (the topic, a token, a webhook URL), as one
    Fernet-encrypted JSON object, never read back by any route.
    """

    __tablename__ = "needs_you_channels"
    __table_args__ = (
        UniqueConstraint("user_id", "channel", name="uq_needs_you_channel"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    channel: Mapped[str] = mapped_column(String(20))  # ntfy / telegram / teams
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    settings: Mapped[str] = mapped_column(Text, default="{}")
    encrypted_secrets: Mapped[str] = mapped_column(Text)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, onupdate=_utcnow
    )


class NeedsYouPreference(Base):
    """Which moments call a person, and in which language they are told."""

    __tablename__ = "needs_you_preferences"

    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    #: The moments turned off, a JSON list (``needs_you.EVENTS``).
    muted_events: Mapped[str] = mapped_column(Text, default="[]")
    locale: Mapped[str] = mapped_column(String(8), default="en")
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, onupdate=_utcnow
    )


class ProjectAutomation(Base):
    """A server project's automation rules and what they did
    (``shared_features/automations``).

    The rules are the desktop's (``rules.json``), shared by the team; the
    ledger is the desktop's ``ledger.json``. ``owners`` names, per rule, the
    person who saved it last: the rule reads the forge with their token.
    """

    __tablename__ = "project_automations"

    project_id: Mapped[str] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True
    )
    rules: Mapped[list] = mapped_column(JSON, default=list)
    owners: Mapped[dict] = mapped_column(JSON, default=dict)
    ledger: Mapped[dict] = mapped_column(JSON, default=dict)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, onupdate=_utcnow
    )


class UserSecret(Base):
    """Per-user integration secret (Azure PAT, Jira token...), Fernet-encrypted."""

    __tablename__ = "user_secrets"
    __table_args__ = (UniqueConstraint("user_id", "kind", name="uq_user_secret_kind"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    kind: Mapped[str] = mapped_column(String(40))  # azure_pat / jira_token / ...
    encrypted_value: Mapped[str] = mapped_column(Text)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, onupdate=_utcnow
    )


class UserAiAccount(Base):
    """One of a person's AI accounts (an API key of a provider), Fernet-encrypted.

    A person may keep several per provider (their own key, their employer's,
    a client's); the one marked ``is_default`` is the key their runs get
    (``server/services/ai_accounts.py``). The key is never read back by a
    route: only whether it is set.
    """

    __tablename__ = "user_ai_accounts"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    provider: Mapped[str] = mapped_column(String(32))
    name: Mapped[str] = mapped_column(String(80))
    encrypted_key: Mapped[str] = mapped_column(Text)
    #: An Azure OpenAI account: its resource's v1 root, the only URL its key
    #: goes to, and its deployment names, comma-joined (``0052``).
    endpoint: Mapped[str | None] = mapped_column(String(2048), nullable=True)
    deployments: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_default: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )
    key_set_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )


class Invitation(Base):
    """A single-use, expiring invitation to create a local account.

    Self-service signup is invitation-only: an admin issues an invitation
    bound to a specific email; the invitee follows the link and sets a
    password. The raw token is never stored — only its SHA-256 hash (same
    discipline as :class:`AuthSession`). ``project_id``/``project_role``
    optionally grant immediate membership on acceptance.
    """

    __tablename__ = "invitations"
    __table_args__ = (Index("ix_invitations_email", "email"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    email: Mapped[str] = mapped_column(String(320))
    role: Mapped[str] = mapped_column(String(20), default=GlobalRole.MEMBER.value)
    # The organization the invitee joins, and with which role. Both nullable so
    # a platform admin can still invite a user who belongs to no tenant yet.
    org_id: Mapped[str | None] = mapped_column(
        ForeignKey("organizations.id", ondelete="CASCADE"), nullable=True, index=True
    )
    org_role_id: Mapped[str | None] = mapped_column(
        ForeignKey("roles.id", ondelete="SET NULL"), nullable=True
    )
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    invited_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    project_id: Mapped[str | None] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), nullable=True
    )
    project_role: Mapped[str | None] = mapped_column(String(20), nullable=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    accepted_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    revoked_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )


class PasswordReset(Base):
    """A single-use, short-lived link to set a new local password.

    Asked for by the person (an email to their address) or issued by a
    platform admin. As for :class:`Invitation`, only the SHA-256 hash of the
    token is stored; a newer link, or a successful reset, closes the others.
    """

    __tablename__ = "password_resets"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    # The platform admin who issued it; None when the person asked for it.
    created_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    used_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )


class AuditLog(Base):
    """Administrative and security events.

    Distinct from ``audit_trail/`` on the filesystem, which is the
    tamper-evident hash-chained log of *agent* activity. This table answers the
    other question — who changed a role, revoked a session or deleted a project
    — and is scoped per organization so a tenant admin can read their own
    history without seeing anyone else's.
    """

    __tablename__ = "audit_log"
    __table_args__ = (
        Index("ix_audit_project_time", "project_id", "created_at"),
        Index("ix_audit_org_time", "org_id", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    user_id: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    org_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    project_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    action: Mapped[str] = mapped_column(String(80))
    payload: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    ip: Mapped[str | None] = mapped_column(String(64), nullable=True)
    user_agent: Mapped[str | None] = mapped_column(String(400), nullable=True)
    # The sign-in the actor acted under, and how they signed in (None for an
    # entry written without a signed-in session).
    login_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    login_method: Mapped[str | None] = mapped_column(String(16), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )


@event.listens_for(AuditLog, "before_insert")
def _audit_org_from_project(_mapper, connection, target: AuditLog) -> None:
    """An event about a project belongs to that project's organization.

    The organization's history (``admin/overview``) filters on ``org_id``;
    project and card routes wrote their events with only ``project_id``, so an
    organization admin never saw who deleted a project or forced a claim.
    """
    if target.org_id is None and target.project_id is not None:
        target.org_id = connection.scalar(
            select(Project.org_id).where(Project.id == target.project_id)
        )


class DeploymentMarker(Base):
    """A one-time step this deployment has already taken, by key.

    Startup code that must run once per deployment, rather than on every
    start, looks for its key here and records it when done. The row is the
    only state: what the step did lives in the tables it changed.
    """

    __tablename__ = "deployment_markers"

    key: Mapped[str] = mapped_column(String(100), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )


class TeamChatMessage(Base):
    """One message of a server project's team chat (``services/team_chat.py``).

    The members of a project write it from the app, over the project's stream;
    the WebSocket server checks who may write and stores the message here, so
    the chat outlives a restart. ``author_name`` is the name at the time of
    writing: a removed account leaves its messages, without a user.
    """

    __tablename__ = "team_chat_messages"
    __table_args__ = (Index("ix_team_chat_project_time", "project_id", "created_at"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    project_id: Mapped[str] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE")
    )
    user_id: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    author_name: Mapped[str] = mapped_column(String(200))
    body: Mapped[str] = mapped_column(Text)
    reply_to: Mapped[str | None] = mapped_column(String(36), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )


class ReplayShare(Base):
    """A recorded agent session shared with a server project's team (#347).

    ``bundle`` is the ``.wpreplay`` the sharer's app built, already masked
    there (``replay/bundle.py``) and read back once here before it is kept.
    The link that opens it holds a token the server only keeps as its
    SHA-256 (``token_hash``): the row alone cannot rebuild the link. A share
    ends at ``expires_at`` or when it is revoked, which also drops its bundle.
    """

    __tablename__ = "replay_shares"
    __table_args__ = (Index("ix_replay_shares_project", "project_id", "created_at"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    project_id: Mapped[str] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE")
    )
    created_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_by_name: Mapped[str] = mapped_column(String(200), default="")
    title: Mapped[str] = mapped_column(String(200), default="")
    steps: Mapped[int] = mapped_column(Integer, default=0)
    size_bytes: Mapped[int] = mapped_column(Integer, default=0)
    bundle: Mapped[bytes] = mapped_column(LargeBinary)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    open_count: Mapped[int] = mapped_column(Integer, default=0)
    last_opened_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    # How many bookmarks the shared session carries, for the project's usage
    # figures (``replay_share_overview.py``); unknown for a share made before
    # revision 0020.
    bookmarks: Mapped[int | None] = mapped_column(Integer, nullable=True)


class McpServerReview(Base):
    """A member's security review of a catalogue MCP server, shared within
    one organization (#369, lots 5 and 6).

    One review per person, organization and server (``server_id`` is the id
    of the app's MCP catalogue): writing again replaces it. Every project of
    the organization reads it; no other organization does. ``project_id`` is
    the project it was last written from, kept for a downgrade and never
    shown. ``verdict`` is one of a closed list (``mcp_reviews.VERDICTS``);
    ``comment`` is plain text, shown as text, never fed to a model.
    """

    __tablename__ = "mcp_server_reviews"
    __table_args__ = (
        UniqueConstraint("org_id", "server_id", "author_id", name="uq_mcp_org_review"),
        Index("ix_mcp_server_reviews_org", "org_id", "server_id"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    org_id: Mapped[str] = mapped_column(
        ForeignKey("organizations.id", ondelete="CASCADE")
    )
    project_id: Mapped[str | None] = mapped_column(
        ForeignKey("projects.id", ondelete="SET NULL"), nullable=True
    )
    server_id: Mapped[str] = mapped_column(String(100))
    author_id: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    author_name: Mapped[str] = mapped_column(String(200), default="")
    verdict: Mapped[str] = mapped_column(String(16))
    comment: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )


class LeaderboardConsent(Base):
    """Whether a person agreed to show by name on their organization's
    Pixel Office leaderboards (#350).

    No row, or ``visible`` false, is no: the leaderboard then counts the
    person's work without naming it to anyone but them
    (``shared_features/pixel_office.py``). One row per person and
    organization, written only by that person.
    """

    __tablename__ = "leaderboard_consents"

    org_id: Mapped[str] = mapped_column(
        ForeignKey("organizations.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    visible: Mapped[bool] = mapped_column(Boolean, default=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, onupdate=_utcnow
    )


class UsageRecord(Base):
    """The tokens one agent session of a server run or job used.

    Written by the server only, from the run's usage channel
    (``services/usage_records.py``): the run reports each session it ends,
    the server checks the values and stores them against the person who
    started it, its organization, its project and its run or job. Totals,
    never content: no prompt, no answer, no file name. A deleted account
    keeps its rows with ``user_id`` emptied, so the organization's totals stay
    right without naming anyone.
    """

    __tablename__ = "usage_records"
    __table_args__ = (
        Index("ix_usage_org_time", "org_id", "created_at"),
        Index("ix_usage_user_time", "user_id", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    org_id: Mapped[str] = mapped_column(
        ForeignKey("organizations.id", ondelete="CASCADE")
    )
    project_id: Mapped[str | None] = mapped_column(
        ForeignKey("projects.id", ondelete="SET NULL"), nullable=True
    )
    user_id: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    run_id: Mapped[str | None] = mapped_column(
        ForeignKey("agent_runs.id", ondelete="SET NULL"), nullable=True, index=True
    )
    job_id: Mapped[str | None] = mapped_column(
        ForeignKey("project_jobs.id", ondelete="SET NULL"), nullable=True, index=True
    )
    #: The run's phase (spec, planning, coding, qa...) or the job's feature.
    phase: Mapped[str] = mapped_column(String(40))
    agent_type: Mapped[str] = mapped_column(String(40), default="")
    provider: Mapped[str] = mapped_column(String(40), default="")
    model: Mapped[str] = mapped_column(String(120), default="")
    input_tokens: Mapped[int] = mapped_column(Integer, default=0)
    output_tokens: Mapped[int] = mapped_column(Integer, default=0)
    cache_write_tokens: Mapped[int] = mapped_column(Integer, default=0)
    cache_read_tokens: Mapped[int] = mapped_column(Integer, default=0)
    #: Millionths of a US dollar: the provider's price, or the catalog's.
    cost_micro_usd: Mapped[int] = mapped_column(Integer, default=0)
    #: True when the provider reported no count and it was estimated.
    estimated: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )


class PresenceDay(Base):
    """One person's presence in one organization on one day.

    Written by the server only, from the requests it authenticates
    (``services/presence.py``): the day, and the last moment that day the
    person made a request. That is all presence keeps: which pages, cards or
    texts never come into it. It answers who is active (per day, week, month),
    who is signed in now, and which accounts lie dormant. A deleted account
    keeps its days with ``user_id`` emptied, so the counts of past days stay
    right without naming anyone. Rows older than the retention are erased
    (``services/usage_retention.py``).
    """

    __tablename__ = "presence_days"
    __table_args__ = (
        UniqueConstraint("user_id", "org_id", "day", name="uq_presence_user_org_day"),
        Index("ix_presence_org_day", "org_id", "day"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    user_id: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    #: None for a platform administrator acting in no organization.
    org_id: Mapped[str | None] = mapped_column(
        ForeignKey("organizations.id", ondelete="CASCADE"), nullable=True
    )
    day: Mapped[date] = mapped_column(Date)
    last_seen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )


class PageVisit(Base):
    """How many times one person opened one page of one app on one day.

    Sent in batches by the desktop and the phone, only while the person's
    organization has page activity on (``services/page_activity.py``, off by
    default), and only for a name of the closed lists there: no project, card,
    path or text, only which screen and how often. Rows older than the
    organization's retention are erased (``services/usage_retention.py``);
    turning page activity off erases the organization's rows at once. A
    deleted account keeps its counts with ``user_id`` emptied.
    """

    __tablename__ = "page_visits"
    __table_args__ = (
        UniqueConstraint(
            "user_id", "org_id", "day", "client", "page", name="uq_page_visit"
        ),
        Index("ix_page_visit_org_day", "org_id", "day"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    user_id: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    org_id: Mapped[str] = mapped_column(
        ForeignKey("organizations.id", ondelete="CASCADE")
    )
    day: Mapped[date] = mapped_column(Date)
    #: ``desktop`` or ``mobile``.
    client: Mapped[str] = mapped_column(String(10))
    page: Mapped[str] = mapped_column(String(60))
    count: Mapped[int] = mapped_column(Integer, default=0)


class UsageReportSend(Base):
    """One usage report an organization was due, claimed once.

    The scheduler (``services/usage_report_schedule.py``) inserts the row
    before it sends: the unique key on the organization, the kind and the
    period makes a second send of the same report impossible, even after a
    restart or with two server processes. ``status`` says what happened
    (``sent``, ``failed``, ``no_smtp``, ``no_recipient``); only how many
    addresses it went to is kept, never which.
    """

    __tablename__ = "usage_report_sends"
    __table_args__ = (
        UniqueConstraint("org_id", "kind", "period", name="uq_usage_report_send"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    org_id: Mapped[str] = mapped_column(
        ForeignKey("organizations.id", ondelete="CASCADE")
    )
    #: ``daily``, ``weekly`` or ``monthly``.
    kind: Mapped[str] = mapped_column(String(10))
    #: The first day the report covers (``YYYY-MM-DD``).
    period: Mapped[date] = mapped_column(Date)
    status: Mapped[str] = mapped_column(String(20), default="claimed")
    recipients: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )


class UsageBudget(Base):
    """A monthly token budget for one person, group or project.

    ``target_id`` is the user's, group's or project's id, within ``org_id``;
    a target that no longer exists drops its budget the next time the budgets
    are read (``services/usage_budgets.py``), and erasing an account drops
    its budget at once. ``block`` refuses new runs and jobs once the budget
    is spent, as the organization's own budget does with its hard stop.
    """

    __tablename__ = "usage_budgets"
    __table_args__ = (
        UniqueConstraint("org_id", "scope", "target_id", name="uq_usage_budget"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    org_id: Mapped[str] = mapped_column(
        ForeignKey("organizations.id", ondelete="CASCADE"), index=True
    )
    #: ``person``, ``group`` or ``project``.
    scope: Mapped[str] = mapped_column(String(10))
    target_id: Mapped[str] = mapped_column(String(36))
    monthly_tokens: Mapped[int] = mapped_column(BigInteger)
    block: Mapped[bool] = mapped_column(Boolean, default=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, onupdate=_utcnow
    )


class UsageBudgetAlert(Base):
    """A budget that passed one of its alert thresholds, once per month.

    ``budget_key`` is the budget's id, or ``org`` for the organization's own
    monthly budget; the unique key lets one alert through per budget, month
    and threshold (80 or 100), however many servers check.
    """

    __tablename__ = "usage_budget_alerts"
    __table_args__ = (
        UniqueConstraint(
            "org_id", "budget_key", "month", "threshold", name="uq_usage_budget_alert"
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    org_id: Mapped[str] = mapped_column(
        ForeignKey("organizations.id", ondelete="CASCADE"), index=True
    )
    budget_key: Mapped[str] = mapped_column(String(36))
    scope: Mapped[str] = mapped_column(String(10))
    #: The first day of the month the alert counts in.
    month: Mapped[date] = mapped_column(Date)
    threshold: Mapped[int] = mapped_column(Integer)
    percent: Mapped[float] = mapped_column(Float)
    #: How many addresses the alert email went to (0 without SMTP).
    recipients: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )


class ProjectJiraConfig(Base):
    """Where a server project's Jira is, and what goes back to it.

    The site, its kind (Cloud or Data Center), the project key the team
    imports from, and the write-back choices of the desktop's project
    settings (a comment with the pull request's link, the status an issue
    moves to when its pull request opens and when it merges). No credential:
    each member reads and writes Jira with their own token
    (``server/services/secrets.py``, kinds ``jira_email`` and ``jira_token``).
    """

    __tablename__ = "project_jira_configs"

    project_id: Mapped[str] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True
    )
    site_url: Mapped[str] = mapped_column(String(2000))
    #: ``auto``, ``cloud`` or ``datacenter`` (``src/connectors/jira/client.py``).
    deployment: Mapped[str] = mapped_column(String(20), default="auto")
    project_key: Mapped[str | None] = mapped_column(String(255), nullable=True)
    pr_comment: Mapped[bool] = mapped_column(Boolean, default=True)
    status_on_pr: Mapped[str | None] = mapped_column(String(64), nullable=True)
    status_on_merge: Mapped[str | None] = mapped_column(String(64), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, onupdate=_utcnow
    )
