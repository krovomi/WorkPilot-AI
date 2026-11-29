"""The platform role a request acts with is the account's, as it is now.

An access token lives for minutes and carries the role its account had when
it was minted; the server reads the account on each request instead, as it
already does for deactivation, so a changed role bites on the next request
and a token naming no account opens nothing.
"""

from __future__ import annotations

import pytest
from starlette.requests import Request

from tests.backend import test_admin_api as _admin_fixtures
from tests.backend.test_admin_api import _settings  # noqa: F401  (fixture)

env = _admin_fixtures.env

pytestmark = pytest.mark.asyncio


def _request(headers: list[tuple[bytes, bytes]] | None = None) -> Request:
    return Request({"type": "http", "headers": headers or [], "state": {}})


async def _set_role(user_id: str, role: str) -> None:
    from server.db.engine import get_session_factory
    from server.db.models import User

    async with get_session_factory()() as db:
        (await db.get(User, user_id)).role = role
        await db.commit()


async def test_a_demoted_administrator_acts_as_a_member(env) -> None:
    from server import integration

    user_id = env["users"]["platform"]
    claims = {"sub": user_id, "role": "admin"}
    request = _request()
    assert await integration._attach_principal(request, claims) is True
    assert request.state.principal.is_platform_admin

    await _set_role(user_id, "member")
    request = _request()
    assert await integration._attach_principal(request, claims) is True
    assert not request.state.principal.is_platform_admin
    assert request.state.user_role == "member"


async def test_a_member_made_administrator_is_one_on_the_next_request(env) -> None:
    from server import integration

    user_id = env["users"]["viewer"]
    await _set_role(user_id, "admin")
    request = _request()
    assert await integration._attach_principal(
        request, {"sub": user_id, "role": "member"}
    )
    assert request.state.principal.is_platform_admin


@pytest.mark.parametrize("subject", ["service:agent", "service:api", "gone-account"])
async def test_a_token_naming_no_account_opens_nothing(env, subject: str) -> None:
    from server import integration

    request = _request()
    claims = {"sub": subject, "role": "admin"}
    assert await integration._attach_principal(request, claims) is False
    assert getattr(request.state, "principal", None) is None


async def test_the_route_user_carries_the_account_role(env) -> None:
    from types import SimpleNamespace

    from server import integration
    from server.auth.deps import get_current_user
    from server.auth.jwt_tokens import create_access_token

    user_id = env["users"]["platform"]
    token, _ = create_access_token(
        SimpleNamespace(id=user_id, email="x@test", display_name="X", role="admin")
    )
    await _set_role(user_id, "member")
    request = _request([(b"authorization", f"Bearer {token}".encode())])
    assert await integration._attach_principal(
        request, {"sub": user_id, "role": "admin"}
    )
    user = await get_current_user(request)
    assert user.role == "member"
    assert not user.is_admin


async def test_without_a_principal_the_token_role_stands(env) -> None:
    from types import SimpleNamespace

    from server.auth.deps import get_current_user
    from server.auth.jwt_tokens import create_access_token

    token, _ = create_access_token(
        SimpleNamespace(id="u1", email="x@test", display_name="X", role="viewer")
    )
    request = _request([(b"authorization", f"Bearer {token}".encode())])
    assert (await get_current_user(request)).role == "viewer"


async def test_a_demoted_administrator_opens_no_channel_of_a_project(env) -> None:
    from server.authz.ws_channels import PROJECT_PREFIX, authorize_channel
    from server.db.engine import get_session_factory
    from server.db.models import Project

    async with get_session_factory()() as db:
        project = Project(
            org_id=env["acme"],
            name="P",
            repo_url="https://example.invalid/p.git",
            server_path="/tmp/p",
        )
        db.add(project)
        await db.commit()
        project_id = project.id

    user_id = env["users"]["platform"]
    claims = {"sub": user_id, "role": "admin"}
    async with get_session_factory()() as db:
        assert await authorize_channel(
            db, claims, f"{PROJECT_PREFIX}{project_id}", org_hint=env["acme"]
        )
    await _set_role(user_id, "member")
    async with get_session_factory()() as db:
        assert (
            await authorize_channel(
                db, claims, f"{PROJECT_PREFIX}{project_id}", org_hint=env["acme"]
            )
            is None
        )
