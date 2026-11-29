"""FastAPI dependencies for authentication and authorization."""

from __future__ import annotations

from dataclasses import dataclass

from fastapi import Depends, HTTPException, Request
from server.auth.jwt_tokens import TokenError, decode_access_token
from server.db.engine import get_db
from server.db.models import GlobalRole, Project, ProjectMember, ProjectRole
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession


@dataclass(frozen=True)
class CurrentUser:
    """Authenticated principal, built from access-token claims only
    (no DB hit on the hot path)."""

    id: str
    email: str
    display_name: str
    role: str

    @property
    def is_admin(self) -> bool:
        return self.role == GlobalRole.ADMIN.value


def _extract_bearer_token(request: Request) -> str:
    auth = request.headers.get("Authorization", "")
    if not auth.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing bearer token")
    return auth[len("Bearer ") :].strip()


async def get_current_user(request: Request) -> CurrentUser:
    token = _extract_bearer_token(request)
    try:
        claims = decode_access_token(token)
    except TokenError as e:
        raise HTTPException(status_code=401, detail=str(e))
    # The auth middleware read the account's role as it is now; the token's
    # is the one it had when the token was minted.
    principal = getattr(request.state, "principal", None)
    role = (
        principal.platform_role
        if principal is not None and principal.id == claims["sub"]
        else claims.get("role", GlobalRole.MEMBER.value)
    )
    return CurrentUser(
        id=claims["sub"],
        email=claims.get("email", ""),
        display_name=claims.get("name", ""),
        role=role,
    )


async def require_admin(
    user: CurrentUser = Depends(get_current_user),
) -> CurrentUser:
    if not user.is_admin:
        raise HTTPException(status_code=403, detail="Admin role required")
    return user


#: What any project route takes from the organization, whatever the project role.
PROJECT_READ_PERMISSION = "task.read"

# Project-role hierarchy for membership checks.
_PROJECT_ROLE_RANK = {
    ProjectRole.VIEWER.value: 0,
    ProjectRole.MEMBER.value: 1,
    ProjectRole.OWNER.value: 2,
}


async def get_project_role(
    db: AsyncSession, user: CurrentUser, project_id: str, org_id: str | None = None
) -> str | None:
    """The user's role on a project. Platform admins are implicit owners.

    ``org_id`` is the tenant the caller is acting in. When given, a project
    belonging to any other tenant resolves to ``None`` — no role at all —
    whatever membership rows happen to exist. That check lives here rather than
    in each route so a route cannot forget it.
    """
    if org_id is not None and not user.is_admin:
        owner_org = await db.scalar(
            select(Project.org_id).where(Project.id == project_id)
        )
        if owner_org is not None and owner_org != org_id:
            return None

    if user.is_admin:
        return ProjectRole.OWNER.value
    from server.authz.groups import group_project_role, highest_role

    own = await db.scalar(
        select(ProjectMember.role).where(
            ProjectMember.project_id == project_id,
            ProjectMember.user_id == user.id,
        )
    )
    # The highest of the user's own role and the ones their groups give.
    return highest_role(own, await group_project_role(db, user.id, project_id))


def _administers_projects(request: Request) -> bool:
    """Whether the caller manages who is on the projects of the organization
    they act in (``project.member.write``, an organization administrator)."""
    principal = getattr(request.state, "principal", None)
    return principal is not None and principal.has("project.member.write")


def effective_project_role(request: Request) -> str | None:
    """The role ``require_project_role`` gave the caller on this request's
    project: their own, their groups', or owner for an administrator."""
    return getattr(request.state, "project_role", None)


def require_project_role(minimum: str = ProjectRole.VIEWER.value):
    """Dependency factory: the route must have a ``project_id`` path param.

    Usage::

        @router.get("/projects/{project_id}/specs")
        async def list_specs(
            project_id: str,
            member=Depends(require_project_role("viewer")),
        ): ...
    """

    async def _check(
        project_id: str,
        request: Request,
        user: CurrentUser = Depends(get_current_user),
        db: AsyncSession = Depends(get_db),
    ) -> CurrentUser:
        org_id = getattr(request.state, "org_id", None)
        role = await get_project_role(db, user, project_id, org_id=org_id)
        if role != ProjectRole.OWNER.value:
            owner_org = await db.scalar(
                select(Project.org_id).where(Project.id == project_id)
            )
            if owner_org is not None and owner_org == org_id:
                if _administers_projects(request):
                    # An administrator of the organization owns each of its
                    # projects, member or not, as the project list says
                    # (`visible_projects`) and the project scope of the
                    # shared features agrees (`load_project_scope`).
                    role = ProjectRole.OWNER.value
                elif role is None:
                    raise HTTPException(
                        status_code=403, detail="Not a member of this project"
                    )
            elif role is None:
                # As `server.authz.scope`: a project of another organization,
                # or one the caller acts in no organization of, is reported
                # missing like an unknown id, never as forbidden; only a
                # project of the caller's own organization says that they are
                # not a member.
                raise HTTPException(status_code=404, detail="Project not found")
        request.state.project_role = role
        # A role on the project opens it within what the organization grants:
        # reading its tasks is the least of it, as for the shared features.
        from server.authz.principal import get_principal

        if not get_principal(request).has(PROJECT_READ_PERMISSION):
            raise HTTPException(
                status_code=403,
                detail=f"Missing permission: {PROJECT_READ_PERMISSION}",
            )
        if _PROJECT_ROLE_RANK.get(role, -1) < _PROJECT_ROLE_RANK[minimum]:
            raise HTTPException(
                status_code=403, detail=f"Requires project role '{minimum}' or higher"
            )
        return user

    return _check
