"""Server routes and services at their edges: a token past the per-person cap,
an invitation emailed or not, a group renamed, regranted or deleted with its
people and projects, and ids that name nothing. The main paths are in the
other files of this folder.
"""

from __future__ import annotations

import logging

import pytest

from tests.server_routes.world import World


async def _db():
    from server.db.engine import get_session_factory

    return get_session_factory()()


# -- access tokens -----------------------------------------------------------------------


async def test_a_token_past_the_cap_is_refused(world: World) -> None:
    from server.auth.access_tokens import MAX_TOKENS_PER_USER

    for n in range(MAX_TOKENS_PER_USER):
        await world.ok(
            "contributor_a", "POST", "/users/me/access-tokens", json={"name": f"k{n}"}
        )

    answer = await world.call(
        "contributor_a", "POST", "/users/me/access-tokens", json={"name": "one more"}
    )

    assert answer.status_code == 422
    assert f"at most {MAX_TOKENS_PER_USER} tokens" in answer.json()["detail"]


@pytest.mark.parametrize(
    ("changes", "says"),
    [({"scope": "admin"}, "scope must be one of"), ({"ttl_days": 0}, "between 1 and")],
)
async def test_a_token_of_an_unknown_scope_or_lifetime_is_refused(
    world: World, changes, says
) -> None:
    from server.auth.access_tokens import create_token

    arguments = {
        "user_id": world.users["contributor_a"],
        "org_id": world.orgs["a"],
        "name": "k",
        "scope": "read",
        **changes,
    }
    async with await _db() as db:
        with pytest.raises(ValueError, match=says):
            await create_token(db, **arguments)


@pytest.mark.parametrize(
    ("changes", "says"),
    [
        ({"scope": "admin"}, "scope must be one of"),
        ({"ttl_hours": 0}, "a task token lasts between 1 and"),
    ],
)
async def test_a_task_token_of_an_unknown_scope_or_lifetime_is_refused(
    world: World, changes, says
) -> None:
    from server.auth.access_tokens import create_task_token

    arguments = {
        "user_id": world.users["contributor_a"],
        "org_id": world.orgs["a"],
        "project_id": world.projects["a"],
        "card_id": "001-x",
        "scope": "write",
        **changes,
    }
    async with await _db() as db:
        with pytest.raises(ValueError, match=says):
            await create_task_token(db, **arguments)


async def test_a_task_token_past_the_cap_is_refused(world: World) -> None:
    from server.auth.access_tokens import MAX_TASK_TOKENS_PER_USER, create_task_token

    arguments = {
        "user_id": world.users["contributor_a"],
        "org_id": world.orgs["a"],
        "project_id": world.projects["a"],
        "scope": "write",
    }
    async with await _db() as db:
        for n in range(MAX_TASK_TOKENS_PER_USER):
            await create_task_token(db, card_id=f"{n:03d}-x", **arguments)

        with pytest.raises(ValueError, match="let a task end first"):
            await create_task_token(db, card_id="999-x", **arguments)


# -- invitations -------------------------------------------------------------------------


@pytest.fixture
def smtp(monkeypatch):
    from server import config as server_config

    monkeypatch.setenv("WORKPILOT_SMTP_HOST", "smtp.example.test")
    monkeypatch.setenv("WORKPILOT_SMTP_FROM", "WorkPilot <noreply@example.test>")
    monkeypatch.setenv("WORKPILOT_PUBLIC_BASE_URL", "https://wp.example.test")
    server_config.reset_settings_cache()


async def test_an_invitation_is_emailed_with_its_full_link(
    world: World, smtp, monkeypatch
) -> None:
    import server.routers.invitations as invitations

    sent = []

    async def send(email, link, inviter, role) -> None:
        sent.append((email, link, role))

    monkeypatch.setattr(invitations, "send_invitation_email", send)

    made = await world.ok(
        "admin_a", "POST", "/auth/invitations", json={"email": "new@example.com"}
    )

    assert made["email_sent"] is True
    ((email, link, role),) = sent
    assert email == "new@example.com" and role == "member"
    assert link == made["invite_link"]
    assert link.startswith("https://wp.example.test/invite?token=")


async def test_an_invitation_whose_email_fails_still_gives_its_link(
    world: World, smtp, monkeypatch, caplog
) -> None:
    import server.routers.invitations as invitations
    from server.services.email import EmailError

    async def refuse(*args) -> None:
        raise EmailError("relay refused")

    monkeypatch.setattr(invitations, "send_invitation_email", refuse)

    with caplog.at_level(logging.WARNING, logger=invitations.logger.name):
        made = await world.ok(
            "admin_a", "POST", "/auth/invitations", json={"email": "new@example.com"}
        )

    assert made["email_sent"] is False and "token=" in made["invite_link"]
    assert "Invitation email not sent to new@example.com" in caplog.text
    assert "token=" not in caplog.text


async def test_an_invitation_to_no_address_is_refused(world: World) -> None:
    from server.auth.invitations import InvitationError, create_invitation

    async with await _db() as db:
        with pytest.raises(InvitationError, match="Invalid email address"):
            await create_invitation(
                db,
                email="  ",
                role="member",
                invited_by=world.users["admin_a"],
                org_id=world.orgs["a"],
            )


async def test_an_empty_token_names_no_invitation(world: World) -> None:
    from server.auth.invitations import _fetch_by_token

    async with await _db() as db:
        assert await _fetch_by_token(db, "") is None


# -- groups ------------------------------------------------------------------------------


async def test_a_group_is_renamed_and_described(world: World) -> None:
    updated = await world.ok(
        "admin_a",
        "PATCH",
        f"/admin/groups/{world.group}",
        json={"name": "  Night shift  ", "description": "Covers the nights."},
    )

    assert updated["name"] == "Night shift"
    assert updated["description"] == "Covers the nights."


async def test_a_group_project_role_is_changed_in_place(world: World) -> None:
    path = f"/admin/groups/{world.group}/projects/{world.projects['a']}"
    await world.ok("admin_a", "PUT", path, json={"role": "viewer"})

    changed = await world.ok("admin_a", "PUT", path, json={"role": "member"})

    roles = {p["project_id"]: p["role"] for p in changed["projects"]}
    assert roles[world.projects["a"]] == "member"


async def test_a_deleted_group_takes_its_people_and_projects(world: World) -> None:
    from server.db.models import GroupMember, ProjectGroup
    from sqlalchemy import select

    await world.ok(
        "admin_a",
        "PUT",
        f"/admin/groups/{world.group}/projects/{world.projects['a']}",
        json={"role": "viewer"},
    )

    await world.ok("admin_a", "DELETE", f"/admin/groups/{world.group}")

    async with await _db() as db:
        for model in (GroupMember, ProjectGroup):
            left = await db.scalars(select(model).where(model.group_id == world.group))
            assert list(left) == []


# -- ids that name nothing -----------------------------------------------------------------


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", "/projects/no-such-project"),
        ("DELETE", "/projects/no-such-project"),
        ("GET", "/projects/no-such-project/specs"),
    ],
)
async def test_a_project_that_does_not_exist_is_not_found(
    world: World, method, path
) -> None:
    answer = await world.call("platform", method, path)

    assert answer.status_code == 404
    assert answer.json()["detail"] == "Project not found"


async def test_a_project_of_another_organization_reads_as_missing(
    world: World,
) -> None:
    """The route's own check, behind the project-role guard: a principal of
    organization A asking for B's project learns nothing of it."""
    from types import SimpleNamespace

    from fastapi import HTTPException
    from server.authz.principal import Principal
    from server.routers.projects import get_project

    request = SimpleNamespace(
        state=SimpleNamespace(
            principal=Principal(id=world.users["owner_a"], org_id=world.orgs["a"])
        )
    )
    async with await _db() as db:
        with pytest.raises(HTTPException) as refused:
            await get_project(world.projects["b"], request, user=None, db=db)

    assert refused.value.status_code == 404


async def test_the_overview_of_an_organization_gone_is_not_found(
    world: World,
) -> None:
    from fastapi import HTTPException
    from server.routers.admin.overview import overview

    async with await _db() as db:
        with pytest.raises(HTTPException) as refused:
            await overview(org_id="gone", _=None, db=db)

    assert refused.value.status_code == 404
    assert refused.value.detail == "Organization not found"


# -- the server's gate at its edges --------------------------------------------------------


async def test_a_form_that_does_not_parse_is_left_to_the_route(world: World) -> None:
    answer = await world.call(
        "owner_a",
        "POST",
        "/projects",
        content=b"--x\r\nnot a part",
        headers={"Content-Type": "multipart/form-data; boundary=x"},
    )

    # Not the gate's path refusal (400), nor a crash: the route's own refusal.
    assert answer.status_code == 422


async def test_a_principal_that_cannot_be_resolved_answers_500(
    world: World, monkeypatch, caplog
) -> None:
    from server import integration

    async def broken(request, claims):
        raise RuntimeError("roles table unreadable")

    monkeypatch.setattr(integration, "_attach_principal", broken)

    with caplog.at_level(logging.ERROR, logger=integration.logger.name):
        answer = await world.call("owner_a", "GET", "/projects")

    assert answer.status_code == 500
    assert answer.json() == {"detail": "Authorization unavailable"}
    assert "Failed to resolve the principal" in caplog.text


async def test_runs_that_cannot_be_settled_at_start_do_not_stop_it(
    world: World, monkeypatch, caplog
) -> None:
    from server import integration
    from server.services import run_manager
    from sqlalchemy.exc import OperationalError

    class _Manager:
        async def settle_orphans(self) -> int:
            raise OperationalError("UPDATE agent_runs", {}, Exception("locked"))

    monkeypatch.setattr(run_manager, "get_run_manager", lambda: _Manager())
    monkeypatch.setattr(integration, "_db_ready", False)

    with caplog.at_level(logging.ERROR, logger=integration.logger.name):
        await integration._ensure_db_ready()

    assert integration._db_ready is True
    assert "Could not settle runs interrupted by a restart" in caplog.text


def test_a_router_that_cannot_be_imported_is_left_out(
    world: World, monkeypatch, caplog
) -> None:
    from fastapi import FastAPI
    from server import integration

    real = integration.import_module

    def without_usage(name: str):
        if name == "server.routers.usage":
            raise ImportError("usage extra not installed")
        return real(name)

    monkeypatch.setattr(integration, "import_module", without_usage)
    app = FastAPI()

    with caplog.at_level(logging.WARNING, logger=integration.logger.name):
        assert integration.mount_server_mode(app) is True

    mounted = app.openapi()["paths"]
    assert "/projects" in mounted
    assert "/users/me/page-activity" not in mounted
    assert "Server mode: usage router unavailable" in caplog.text


# -- an account gone between its token and its route ----------------------------------------


def _gone_user():
    from server.auth.deps import CurrentUser

    return CurrentUser(
        id="no-such-user", email="gone@example.com", display_name="Gone", role="member"
    )


async def test_me_for_an_account_gone_is_unauthorized(world: World) -> None:
    from fastapi import HTTPException
    from server.routers.auth import me

    async with await _db() as db:
        with pytest.raises(HTTPException) as refused:
            await me(user=_gone_user(), db=db)

    assert refused.value.status_code == 401
    assert refused.value.detail == "Account is disabled or gone"


async def test_switching_organization_for_an_account_gone_is_unauthorized(
    world: World,
) -> None:
    from fastapi import HTTPException
    from server.routers.auth import SwitchOrgRequest, switch_org

    async with await _db() as db:
        with pytest.raises(HTTPException) as refused:
            await switch_org(
                SwitchOrgRequest(org_id=world.orgs["a"]),
                request=None,
                user=_gone_user(),
                db=db,
            )

    assert refused.value.status_code == 401


async def test_a_password_change_for_an_account_gone_is_unauthorized(
    world: World,
) -> None:
    from fastapi import HTTPException
    from server.routers.auth import ChangePasswordRequest, update_password

    body = ChangePasswordRequest(
        current_password="pw-test-0000-long-enough",
        new_password="pw-test-0001-long-enough",
    )
    async with await _db() as db:
        with pytest.raises(HTTPException) as refused:
            await update_password.__wrapped__(
                body, request=None, user=_gone_user(), db=db
            )

    assert refused.value.status_code == 401
    assert refused.value.detail == "Unknown user"


# -- clones -------------------------------------------------------------------------------


async def test_a_clone_never_overwrites_a_folder_in_place(world: World) -> None:
    from server.services.repos import RepoError, clone_project

    with pytest.raises(RepoError, match="Clone destination already exists"):
        await clone_project(
            world.projects["a"], "https://example.invalid/team/app.git", "main"
        )

    assert (world.clone("a") / ".git").exists()


async def test_a_git_command_past_its_time_is_stopped(tmp_path) -> None:
    from server.services.repos import RepoError, _run_git

    with pytest.raises(RepoError, match=r"git --version timed out after 0s"):
        await _run_git(["--version"], cwd=tmp_path, timeout=0)


async def test_a_git_command_that_ends_as_its_time_runs_out_is_a_timeout(
    tmp_path, monkeypatch
) -> None:
    """The kill finds no process (it ended meanwhile): still a RepoError."""
    import asyncio

    from server.services import repos

    class _Ended:
        async def communicate(self):
            await asyncio.sleep(3600)

        def kill(self) -> None:
            raise ProcessLookupError

    async def spawn(*_args, **_kwargs):
        return _Ended()

    monkeypatch.setattr(repos.asyncio, "create_subprocess_exec", spawn)

    with pytest.raises(
        repos.RepoError, match=r"git fetch origin timed out after 0.01s"
    ):
        await repos._run_git(["fetch", "origin"], cwd=tmp_path, timeout=0.01)


# -- the principal in local mode -------------------------------------------------------------


def test_local_mode_without_a_principal_is_the_local_user(monkeypatch) -> None:
    from types import SimpleNamespace

    import server.config as config
    from server.authz.principal import LOCAL_PRINCIPAL, get_principal

    monkeypatch.setattr(
        config, "get_settings", lambda: SimpleNamespace(server_mode=False)
    )

    assert get_principal(SimpleNamespace(state=SimpleNamespace())) is LOCAL_PRINCIPAL
