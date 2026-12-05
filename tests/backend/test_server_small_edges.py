"""Small pieces of the server at their edges: an audit write that fails, a
board event with or without a loop, a secret of an unknown kind or set twice,
a setting that is not a number, permission guards that name no permission, a
request without a principal, an organization header of blanks, and an Entra
token whose keys cannot be fetched. Each fails closed or logs; none opens.
"""

from __future__ import annotations

import asyncio
import json
import logging
import sys
import types
from datetime import UTC, datetime
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from server import config as server_config


@pytest.fixture(autouse=True)
def _settings(monkeypatch, tmp_path):
    from cryptography.fernet import Fernet

    for key in list(server_config.os.environ):
        if key.startswith("WORKPILOT_"):
            monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("WORKPILOT_SERVER_MODE", "1")
    monkeypatch.setenv("WORKPILOT_JWT_SECRET", "x" * 48)
    monkeypatch.setenv("WORKPILOT_SECRETS_MASTER_KEY", Fernet.generate_key().decode())
    monkeypatch.setenv(
        "WORKPILOT_DATABASE_URL",
        "sqlite+aiosqlite:///" + str(tmp_path / "small.sqlite3").replace("\\", "/"),
    )
    server_config.reset_settings_cache()
    yield
    server_config.reset_settings_cache()


async def _fresh_db():
    from server.db import engine as db_engine

    db_engine._engine = None
    db_engine._session_factory = None
    await db_engine.init_db()
    return db_engine.get_session_factory()()


async def _user(db, email: str):
    from server.auth.local import create_local_user

    return await create_local_user(
        db, email=email, password="pw-test-0000-long-enough", display_name="P"
    )


# -- audit and events --------------------------------------------------------------------


async def test_an_audit_entry_that_cannot_be_written_is_only_logged(caplog) -> None:
    from server.services import audit

    class Broken:
        def add(self, row) -> None:
            raise RuntimeError("database gone")

    await audit.record(Broken(), action="org.group.deleted", actor_id="u-1")

    assert "Failed to write audit entry for action org.group.deleted" in caplog.text


def test_a_board_event_outside_an_event_loop_is_dropped() -> None:
    from server.services import events

    assert events.emit_board_event("p-1", "card.moved", {"id": "001"}) is None


async def test_a_board_event_joins_the_project_channel(monkeypatch) -> None:
    from server.services import events

    seen: dict = {"sent": []}

    class Socket:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc) -> None:
            return None

        async def send(self, text: str) -> None:
            seen["sent"].append(json.loads(text))

    def connect(url: str) -> Socket:
        seen["url"] = url
        return Socket()

    monkeypatch.setitem(
        sys.modules, "websockets", types.SimpleNamespace(connect=connect)
    )

    events.emit_board_event("p-1", "card.moved", {"id": "001"})
    for _ in range(5):
        await asyncio.sleep(0)

    assert seen["url"].startswith(f"{events.WS_URL}/stream/project:p-1?token=")
    init, event = seen["sent"]
    assert init == {"type": "init_session", "session_id": "project:p-1"}
    assert event["event"]["event_type"] == "card.moved"
    assert event["event"]["data"] == {"id": "001"}


# -- secrets, quotas, settings -----------------------------------------------------------


async def test_a_secret_of_an_unknown_kind_is_refused() -> None:
    from server.services.secrets import SecretsVaultError, set_user_secret

    async with await _fresh_db() as db:
        me = await _user(db, "kind@example.test")

        with pytest.raises(SecretsVaultError, match="Unknown secret kind"):
            await set_user_secret(db, me.id, "ssh_key", "tok-test-0000")


async def test_a_secret_set_twice_keeps_one_row_with_the_last_value() -> None:
    from server.db.models import UserSecret
    from server.services.secrets import decrypt_value, set_user_secret
    from sqlalchemy import select

    async with await _fresh_db() as db:
        me = await _user(db, "twice@example.test")
        await set_user_secret(db, me.id, "jira_token", "tok-test-0000")
        await set_user_secret(db, me.id, "jira_token", "tok-test-1111")

        rows = list(
            await db.scalars(select(UserSecret).where(UserSecret.user_id == me.id))
        )

    assert len(rows) == 1
    assert decrypt_value(rows[0].encrypted_value) == "tok-test-1111"


def test_the_last_day_is_counted_back_from_now() -> None:
    from server.services.quotas import last_24h

    now = datetime(2026, 12, 4, 12, tzinfo=UTC)

    assert last_24h(now) == datetime(2026, 12, 3, 12, tzinfo=UTC)
    assert last_24h() <= datetime.now(UTC)


def test_a_number_setting_that_is_not_a_number_keeps_its_default(
    monkeypatch, caplog
) -> None:
    monkeypatch.setenv("WORKPILOT_SMTP_PORT", "five-eight-seven")

    with caplog.at_level(logging.WARNING, logger=server_config.logger.name):
        assert server_config._env_int("WORKPILOT_SMTP_PORT", 587) == 587

    assert "Invalid integer for WORKPILOT_SMTP_PORT" in caplog.text


# -- permission guards -------------------------------------------------------------------


def test_a_permission_whose_key_is_not_its_domain_and_action_is_refused() -> None:
    from server.authz.catalog import Permission

    with pytest.raises(ValueError, match="does not match 'task.read'"):
        Permission(key="task.write", domain="task", action="read", label_key="l")


def test_a_permission_list_with_a_non_string_is_refused() -> None:
    from server.authz.catalog import validate_keys

    with pytest.raises(ValueError, match="list of strings"):
        validate_keys(["task.read", 3])


def test_a_route_guard_naming_an_unknown_permission_fails_at_import() -> None:
    from server.authz.deps import require_permission

    with pytest.raises(ValueError, match="Unknown permission"):
        require_permission("task.read", "task.teleport")


def test_an_unknown_system_role_is_named() -> None:
    from server.authz.roles import system_role

    with pytest.raises(KeyError, match="'janitor'"):
        system_role("janitor")


def test_a_feature_whose_domain_has_no_permissions_fails_at_mount(
    monkeypatch,
) -> None:
    from server.authz import mounting

    monkeypatch.setattr(mounting, "domain_for_feature", lambda feature: "nothing")

    with pytest.raises(ValueError, match="has no 'nothing.read' permission"):
        mounting._feature_guard("ghost")


def test_a_server_request_without_a_principal_is_an_error() -> None:
    from server.authz.principal import get_principal

    request = SimpleNamespace(state=SimpleNamespace())

    with pytest.raises(RuntimeError, match="Refusing to fall back"):
        get_principal(request)


async def test_project_scoping_is_refused_to_the_local_principal() -> None:
    from server.authz.principal import LOCAL_PRINCIPAL
    from server.authz.scope import resolve_project_scope

    with pytest.raises(HTTPException) as refused:
        await resolve_project_scope(
            SimpleNamespace(state=SimpleNamespace()), "p-1", LOCAL_PRINCIPAL, None
        )

    assert refused.value.status_code == 400


async def test_an_organization_header_of_blanks_decides_nothing() -> None:
    from server.authz.tenancy import resolve_org_id

    async with await _fresh_db() as db:
        me = await _user(db, "blank@example.test")

        org = await resolve_org_id(
            db,
            user_id=me.id,
            platform_role="member",
            header_value="   ",
            claim_value=None,
        )

    assert org is None


async def test_a_token_that_does_not_decode_is_a_401() -> None:
    from server.auth.deps import get_current_user

    request = SimpleNamespace(headers={"Authorization": "Bearer not-a-jwt"})

    with pytest.raises(HTTPException) as refused:
        await get_current_user(request)

    assert refused.value.status_code == 401


# -- Entra -------------------------------------------------------------------------------


@pytest.fixture
def entra(monkeypatch):
    from server.auth import oidc

    monkeypatch.setenv("WORKPILOT_ENTRA_TENANT_ID", "tenant-0000")
    monkeypatch.setenv("WORKPILOT_ENTRA_CLIENT_ID", "client-0000")
    server_config.reset_settings_cache()
    oidc.reset_jwk_cache()
    yield oidc
    oidc.reset_jwk_cache()


def test_the_entra_keys_come_from_the_tenant_once(entra) -> None:
    client = entra._get_jwk_client()

    assert client.uri == (
        "https://login.microsoftonline.com/tenant-0000/discovery/v2.0/keys"
    )
    assert entra._get_jwk_client() is client


def test_entra_keys_that_cannot_be_fetched_refuse_the_token(entra, monkeypatch) -> None:
    class Offline:
        def get_signing_key_from_jwt(self, token):
            raise OSError("no route to host")

    monkeypatch.setattr(entra, "_get_jwk_client", lambda: Offline())

    with pytest.raises(entra.OidcError, match="Could not validate id_token: OSError"):
        entra.validate_id_token("header.payload.signature")


# -- push --------------------------------------------------------------------------------


def test_without_an_approval_check_no_card_awaits_approval(
    tmp_path, monkeypatch
) -> None:
    from server.services import push

    # The board installs the check once, at import: put it back afterwards, or
    # every later test of the approval escalation sees no card waiting.
    monkeypatch.setattr(push, "_approval_pending", push._approval_pending)
    push.set_approval_check(None)

    assert push.awaits_approval(str(tmp_path), "001-x") is False


async def test_push_opens_and_closes_its_own_client(monkeypatch) -> None:
    import httpx
    from server.services import push

    clients = []

    def answer(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"data": [{"status": "ok"}]})

    class Client(httpx.AsyncClient):
        def __init__(self, **kwargs) -> None:
            super().__init__(transport=httpx.MockTransport(answer))
            clients.append(self)

    monkeypatch.setattr(push.httpx, "AsyncClient", Client)

    gone = await push.send([{"to": "ExponentPushToken[fake-0000]", "body": "b"}])

    assert gone == []
    (client,) = clients
    assert client.is_closed


async def test_a_person_without_devices_is_not_pushed(monkeypatch) -> None:
    from server.services import push

    sent = []
    monkeypatch.setattr(push, "send", lambda *a, **k: sent.append(a))

    async with await _fresh_db() as db:
        me = await _user(db, "nodevice@example.test")

    await push._notify("p-1", "001-x", "build", "succeeded", me.id)

    assert sent == []


def test_a_run_ending_outside_an_event_loop_is_not_pushed(monkeypatch) -> None:
    from server.services import push

    monkeypatch.setenv("WORKPILOT_PUSH_ENABLED", "1")
    server_config.reset_settings_cache()

    push.notify_run_finished("p-1", "001-x", "build", "succeeded", "u-1")

    assert not push._background


# -- interrupted runs --------------------------------------------------------------------


def test_a_plan_phase_that_is_not_a_table_has_no_subtask() -> None:
    from server.services.interrupted_runs import _subtasks

    plan = {"phases": ["setup", {"subtasks": [{"id": "1"}, "loose"]}]}

    assert _subtasks(plan) == [{"id": "1"}]


async def test_a_person_on_no_project_is_offered_no_run() -> None:
    from server.services.interrupted_runs import offered_runs

    assert await offered_runs(None, "u-1", {}) == []


def test_a_missing_time_has_no_iso_form() -> None:
    from server.services.interrupted_runs import _iso

    assert _iso(None) is None
    assert _iso(datetime(2026, 12, 4, 12)) == "2026-12-04T12:00:00+00:00"


# -- run isolation -----------------------------------------------------------------------


def test_a_denied_top_grants_nothing(tmp_path) -> None:
    from server.services.run_isolation import readable_complement

    assert readable_complement([tmp_path], top=tmp_path) == ([], [])


def test_a_folder_that_cannot_be_listed_grants_nothing_under_it(
    tmp_path, monkeypatch
) -> None:
    from server.services import run_isolation

    (tmp_path / "locked" / "secret").mkdir(parents=True)
    (tmp_path / "open.txt").write_text("", encoding="utf-8")
    real = run_isolation.os.listdir
    locked = run_isolation._real(tmp_path / "locked")

    def listdir(path):
        if run_isolation._real(path) == locked:
            raise PermissionError("no listing")
        return real(path)

    monkeypatch.setattr(run_isolation.os, "listdir", listdir)

    granted, listable = run_isolation.readable_complement(
        [tmp_path / "locked" / "secret"], top=tmp_path
    )

    assert run_isolation._real(tmp_path / "open.txt") in granted
    assert not any(run_isolation._within(g, locked) for g in granted)


def test_a_backend_folder_that_cannot_be_read_still_hides_the_env_files(
    tmp_path,
) -> None:
    from server.services.run_isolation import _server_state

    found = _server_state(tmp_path / "missing", tmp_path, "postgresql://db/wp")

    assert found == [tmp_path / ".env-files"]


# -- project jobs ------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("feature", "inputs", "says"),
    [
        ("Bad Feature", None, "Unknown feature"),
        ("changelog", {"../escape": "x"}, "Unknown input"),
    ],
)
async def test_a_job_of_an_unknown_feature_or_input_is_refused(
    feature, inputs, says
) -> None:
    from server.services.project_jobs import ProjectJobs
    from server.services.run_manager import RunManagerError

    with pytest.raises(RunManagerError, match=says):
        await ProjectJobs().start(
            project_id="p-1",
            org_id=None,
            server_path="/srv/p-1",
            feature=feature,
            runner="changelog_runner.py",
            args=[],
            user_id="u-1",
            inputs=inputs,
        )


async def test_a_job_this_process_does_not_hold_cannot_be_cancelled() -> None:
    from server.services.project_jobs import ProjectJobs

    assert await ProjectJobs().cancel("no-such-job") is False


def test_kept_output_drops_the_oldest_finished_job_first(monkeypatch) -> None:
    from server.services import project_jobs

    monkeypatch.setattr(project_jobs, "KEPT_JOBS", 2)
    jobs = project_jobs.ProjectJobs()
    for job_id in ("old", "mid", "new"):
        jobs._keep(job_id)

    assert list(jobs._output) == ["mid", "new"]

    jobs._running[("p-1", "changelog")] = "mid"
    jobs._keep("newest")

    assert list(jobs._output) == ["mid", "new", "newest"]


async def test_a_job_cancelled_before_it_starts_ends_cancelled(monkeypatch) -> None:
    import contextlib

    from server.services import project_jobs

    class Manager:
        @contextlib.asynccontextmanager
        async def admission(self):
            yield

    monkeypatch.setattr(project_jobs, "get_run_manager", lambda: Manager())
    told = []
    monkeypatch.setattr(project_jobs, "_notify", lambda *a: told.append(a))
    finished = []

    async def on_finish(status, collected) -> None:
        finished.append((status, collected))

    jobs = project_jobs.ProjectJobs()
    jobs._cancelled.add("j-1")
    jobs._running[("p-1", "changelog")] = "j-1"
    async with await _fresh_db():
        pass

    await jobs._execute(
        "j-1",
        ("p-1", "changelog"),
        ("p-1", "changelog"),
        "/srv/p-1",
        ["python"],
        "u-1",
        {},
        on_finish,
    )

    assert finished == [("cancelled", [])]
    assert told == [("p-1", "changelog", "j-1", "cancelled", "u-1")]
    assert jobs._running == {} and "j-1" not in jobs._cancelled
