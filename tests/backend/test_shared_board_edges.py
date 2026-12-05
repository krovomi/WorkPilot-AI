"""Server mode: the shared board at its edges.

The routes' ordinary paths are in the other `test_shared_board_*` files; here
are the answers to what a broken clone, a busy board or a half-made workspace
leaves: unreadable files, limits reached, the 4xx each route owes, and an
MCP or task token call that cannot go on.
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

_BACKEND = Path(__file__).resolve().parents[2] / "apps" / "backend"
if str(_BACKEND) not in sys.path:
    sys.path.insert(0, str(_BACKEND))

from server import config as server_config  # noqa: E402

_SECRET = "e" * 48


@pytest.fixture(autouse=True)
def _server_mode(monkeypatch, tmp_path):
    for key in list(server_config.os.environ):
        if key.startswith("WORKPILOT_"):
            monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("WORKPILOT_SERVER_MODE", "1")
    monkeypatch.setenv("WORKPILOT_JWT_SECRET", _SECRET)
    monkeypatch.setenv(
        "WORKPILOT_DATABASE_URL",
        "sqlite+aiosqlite:///" + str(tmp_path / "edges.sqlite3").replace("\\", "/"),
    )
    server_config.reset_settings_cache()
    from shared_board import api, mcp_http, steering, unblock

    for module in (api, mcp_http, steering, unblock):
        monkeypatch.setattr(module, "emit_board_event", lambda *a, **k: None)
    yield
    server_config.reset_settings_cache()


async def _project(tmp_path: Path):
    from server.db import engine as db_engine
    from server.db.models import Organization, Project, User

    db_engine._engine = None
    db_engine._session_factory = None
    await db_engine.init_db()
    clone = tmp_path / "clone"
    clone.mkdir()
    subprocess.run(["git", "init", "-q", str(clone)], check=True)
    async with db_engine.get_session_factory()() as db:
        org = Organization(name="A", slug="org-a")
        db.add(org)
        db.add(User(id="u-1", email="u-1@test.invalid", display_name="U"))
        db.add(User(id="u-2", email="u-2@test.invalid", display_name="V"))
        await db.flush()
        project = Project(
            org_id=org.id, name="P", repo_url="https://x/p.git", server_path=str(clone)
        )
        db.add(project)
        await db.commit()
        return project.id, org.id, clone


def _scope(clone: Path, role: str | None = "member", project_id="p", org_id="o"):
    from server.authz.scope import ProjectScope

    return ProjectScope(project_id, org_id, clone, role)


def _principal(**fields):
    from server.authz.principal import Principal

    return Principal(**{"id": "u-1", "email": "a@x", **fields})


def _request(**fields):
    from starlette.requests import Request

    request = Request({"type": "http", "method": "POST", "path": "/", "headers": []})
    request.state.principal = _principal(**fields)
    return request


async def _db():
    from server.db.engine import get_session_factory

    return get_session_factory()()


def _card(root: Path, title: str = "Fix login") -> str:
    from board_mcp import server as board

    return board.create_card(root, title, "As described.", None, "u-1")["id"]


# --- files read from the clone -------------------------------------------------------


def test_card_files_that_cannot_be_read_are_left_out(tmp_path: Path) -> None:
    from shared_board import api

    assert api._read_json(tmp_path / "missing.json") == {}
    (tmp_path / "list.json").write_text("[1]", encoding="utf-8")
    assert api._read_json(tmp_path / "list.json") == {}
    name = next(iter(api.SNAPSHOT_FILES))
    (tmp_path / name).write_bytes(b"\xff\xfe not text")
    assert name not in api._card_files(tmp_path)


@pytest.mark.asyncio
async def test_the_snapshot_and_the_listing_stop_at_their_limit(
    tmp_path: Path, monkeypatch
) -> None:
    from shared_board import api, listing

    pid, oid, clone = await _project(tmp_path)
    scope = _scope(clone, project_id=pid, org_id=oid)
    async with await _db() as db:
        assert (await api.board_snapshot(scope, db))["cards"] == {}
        _card(clone, "First")
        _card(clone, "Second")
        monkeypatch.setattr(api, "MAX_SNAPSHOT_CARDS", 1)
        monkeypatch.setattr(listing, "MAX_LISTED_CARDS", 1)
        assert len((await api.board_snapshot(scope, db))["cards"]) == 1
        assert len((await listing.list_board_cards(scope, db))["cards"]) == 1


def test_a_log_copy_without_phases_or_main_copy(tmp_path: Path) -> None:
    from shared_board import logs

    path = tmp_path / "task_logs.json"
    path.write_text(json.dumps({"phases": []}), encoding="utf-8")
    assert logs._read(path, tmp_path) is None
    assert logs._entries("not a phase") == 0
    workspace = {"phases": {"coding": {"entries": [1]}}}
    assert logs.merge_logs(None, workspace) is workspace
    bounded = logs.bounded({"phases": {"planning": "odd"}})
    assert bounded["phases"]["planning"] == {
        "phase": "planning",
        "status": "pending",
        "entries": [],
    }


# --- card routes -----------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_card_of_an_unknown_kind_or_on_a_busy_board_is_refused(
    tmp_path: Path, monkeypatch
) -> None:
    from board_mcp import server as board
    from core.workspace.models import SpecNumberLockError
    from shared_board.api import CardCreate, create_card

    pid, oid, clone = await _project(tmp_path)
    scope = _scope(clone, project_id=pid, org_id=oid)
    request = _request(permissions=frozenset({"task.write"}))
    async with await _db() as db:
        with pytest.raises(HTTPException) as error:
            await create_card(CardCreate(title="X", kind="saga"), request, scope, db)
        assert error.value.status_code == 422

        card = await create_card(
            CardCreate(title="Broken login", kind="bug_fix"), request, scope, db
        )
        meta = json.loads(
            (clone / ".workpilot/specs" / card["id"] / "task_metadata.json").read_text(
                encoding="utf-8"
            )
        )
        assert (meta["kind"], meta["kindSource"]) == ("bug_fix", "user")

        def busy(*args, **kwargs):
            raise SpecNumberLockError("locked")

        monkeypatch.setattr(board, "write_card", busy)
        with pytest.raises(HTTPException) as error:
            await create_card(CardCreate(title="Y"), request, scope, db)
        assert (error.value.status_code, error.value.detail) == (
            409,
            "Board busy, try again",
        )


@pytest.mark.asyncio
async def test_an_edit_the_board_refuses_is_a_422(tmp_path: Path, monkeypatch) -> None:
    from board_mcp import server as board
    from shared_board.api import CardUpdate, update_card

    clone = tmp_path / "clone"
    card_id = _card(clone)

    def refuse(*args):
        raise ValueError("title is empty")

    monkeypatch.setattr(board, "edit_card", refuse)
    with pytest.raises(HTTPException) as error:
        await update_card(card_id, CardUpdate(title="T"), _request(), _scope(clone))
    assert (error.value.status_code, error.value.detail) == (422, "title is empty")


@pytest.mark.asyncio
async def test_a_card_claimed_by_someone_else_is_not_deleted(tmp_path: Path) -> None:
    from shared_board.api import delete_card
    from shared_board.cards import _index_row

    pid, oid, clone = await _project(tmp_path)
    scope = _scope(clone, project_id=pid, org_id=oid)
    card_id = _card(clone)
    async with await _db() as db:
        row = await _index_row(db, scope, card_id)
        row.claimed_by = "u-2"
        await db.commit()
        with pytest.raises(HTTPException) as error:
            await delete_card(card_id, _request(), scope, db)
    assert (error.value.status_code, error.value.detail) == (
        409,
        "Claimed by someone else",
    )
    assert (clone / ".workpilot" / "specs" / card_id).is_dir()


def test_an_org_admin_without_membership_writes_with_the_right_permission(
    tmp_path: Path,
) -> None:
    from shared_board.cards import _require_writer

    scope = _scope(tmp_path, role=None)
    _require_writer(scope, _principal(permissions=frozenset({"project.member.write"})))
    with pytest.raises(HTTPException):
        _require_writer(scope, _principal())


# --- settings --------------------------------------------------------------------------


def test_phase_models_and_providers_are_checked() -> None:
    from shared_board.settings import CardEngine

    ok = CardEngine(
        provider="claude",
        phaseModels={"coding": "claude-x"},
        phaseProviders={"qa": "claude"},
    )
    assert ok.phaseModels == {"coding": "claude-x"}
    with pytest.raises(ValidationError, match="invalid model id"):
        CardEngine(provider="claude", phaseModels={"coding": "no spaces allowed"})


def test_settings_that_name_nothing_write_nothing(tmp_path: Path) -> None:
    from shared_board import settings

    (tmp_path / "task_metadata.json").write_text("{broken", encoding="utf-8")
    assert settings._metadata(tmp_path) == {}
    settings.apply_settings(tmp_path, tmp_path, settings.CardSettings())
    assert (tmp_path / "task_metadata.json").read_text(encoding="utf-8") == "{broken"


def test_a_goal_with_a_spending_cap_keeps_it() -> None:
    from shared_board.settings import goal_dict

    goal = SimpleNamespace(
        command="pytest",
        expected_exit=0,
        timeout_s=60,
        max_rounds=None,
        max_cost_usd=2.5,
        protected=(),
    )
    assert goal_dict(goal) == {
        "command": "pytest",
        "expectedExit": 0,
        "timeoutSeconds": 60,
        "maxCostUsd": 2.5,
    }


# --- review, unblock, steering -----------------------------------------------------------


def test_a_plan_that_cannot_be_reopened_is_left_as_it_is(tmp_path: Path) -> None:
    from shared_board.review import _reopen_plan

    plan = tmp_path / "implementation_plan.json"
    for text in ("{broken", "[1]", '{"phases": "none"}'):
        plan.write_text(text, encoding="utf-8")
        _reopen_plan(plan, {"id": "change-request-1"})
        assert plan.read_text(encoding="utf-8") == text


def test_a_build_without_a_worktree_has_no_changes(tmp_path: Path) -> None:
    from shared_board.review import _changes

    clone = tmp_path / "clone"
    subprocess.run(["git", "init", "-q", "-b", "main", str(clone)], check=True)
    assert _changes(clone, "main", "001-x") == {
        "exists": False,
        "files": [],
        "summary": "",
    }


def _plan(subtasks: list[dict]) -> str:
    return json.dumps({"phases": [{"subtasks": subtasks}]})


@pytest.mark.asyncio
async def test_unblocking_needs_a_readable_plan(tmp_path: Path) -> None:
    from shared_board.unblock import UnblockRequest, _apply, unblock_subtask

    plan = tmp_path / "implementation_plan.json"
    for text in ("{broken", "[1]"):
        plan.write_text(text, encoding="utf-8")
        with pytest.raises(HTTPException) as error:
            _apply(plan, "s-1", UnblockRequest(action="skip"))
        assert (error.value.status_code, error.value.detail) == (409, "Plan unreadable")

    clone = tmp_path / "clone"
    card_id = _card(clone)
    # A card the planner has not reached yet has no plan to unblock in.
    (clone / ".workpilot" / "specs" / card_id / "implementation_plan.json").unlink(
        missing_ok=True
    )
    with pytest.raises(HTTPException) as error:
        await unblock_subtask(
            card_id,
            "s-1",
            UnblockRequest(action="skip"),
            _request(),
            _scope(clone),
            None,
        )
    assert (error.value.status_code, error.value.detail) == (404, "subtask_not_found")


@pytest.mark.asyncio
async def test_a_workspace_plan_without_the_subtask_is_left_alone(
    tmp_path: Path,
) -> None:
    from shared_board.unblock import UnblockRequest, unblock_subtask

    clone = tmp_path / "clone"
    card_id = _card(clone)
    spec = clone / ".workpilot" / "specs" / card_id
    (spec / "implementation_plan.json").write_text(
        _plan([{"id": "s-1", "status": "blocked"}]), encoding="utf-8"
    )
    copy = clone / ".workpilot/worktrees/tasks" / card_id / ".workpilot/specs" / card_id
    copy.mkdir(parents=True)
    (copy / "implementation_plan.json").write_text(_plan([]), encoding="utf-8")

    answer = await unblock_subtask(
        card_id, "s-1", UnblockRequest(action="skip"), _request(), _scope(clone), None
    )
    assert answer["restart"] is False
    assert json.loads(
        (copy / "implementation_plan.json").read_text(encoding="utf-8")
    ) == {"phases": [{"subtasks": []}]}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("raised", "status"),
    [(ValueError("too_many_messages"), 422), (OSError("disk full"), 500)],
)
async def test_a_message_that_cannot_be_queued(
    tmp_path: Path, monkeypatch, raised: Exception, status: int
) -> None:
    from shared_board import steering

    clone = tmp_path / "clone"
    card_id = _card(clone)

    def fail(*args, **kwargs):
        raise raised

    monkeypatch.setattr(steering, "add_message", fail)
    with pytest.raises(HTTPException) as error:
        await steering.steer_card(
            card_id,
            steering.SteeringRequest(text="Use the v2 API"),
            _request(),
            _scope(clone),
        )
    assert error.value.status_code == status


# --- images and engines ---------------------------------------------------------------


def test_too_many_or_too_large_images_are_refused(monkeypatch) -> None:
    import base64

    from shared_board import attachments

    png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32
    upload = attachments.ImageUpload(
        filename="a.png", mimeType="image/png", data=base64.b64encode(png).decode()
    )
    with pytest.raises(HTTPException, match="At most"):
        attachments.decode_images([upload] * (attachments.MAX_IMAGES + 1))
    monkeypatch.setattr(attachments, "MAX_IMAGE_BYTES", 8)
    with pytest.raises(HTTPException, match="too large"):
        attachments.decode_images([upload])


def test_an_engine_lists_at_most_its_limit_of_models(monkeypatch) -> None:
    from shared_board import engines

    monkeypatch.setattr(engines, "MAX_MODELS", 2)
    entry = {"models": [{"value": f"m-{i}"} for i in range(5)]}
    assert [m["id"] for m in engines._models(entry)] == ["m-0", "m-1"]


# --- MCP over HTTP and task tokens -----------------------------------------------------


@pytest.mark.asyncio
async def test_an_mcp_call_without_a_tool_or_the_right_is_refused() -> None:
    from shared_board.mcp_http import _Calls

    calls = _Calls(None, _principal(), "read")
    unknown = await calls("drop_tables", {})
    assert (
        unknown["isError"]
        and "unknown tool 'drop_tables'" in unknown["content"][0]["text"]
    )
    missing = await calls("list_cards", {"project_id": "p"})
    assert missing["content"][0]["text"] == "Error: missing permission task.read"


@pytest.mark.asyncio
async def test_a_task_token_whose_project_is_gone_has_ended(monkeypatch) -> None:
    from shared_board import mcp_http

    async def gone(*args):
        raise HTTPException(status_code=404, detail="Project not found")

    monkeypatch.setattr(mcp_http, "load_project_scope", gone)
    calls = mcp_http._Calls(
        None, _principal(), "write", project_id="p", card_id="001-x"
    )
    answer = await calls("list_cards", {"project_id": "p"})
    assert (
        answer["content"][0]["text"] == "Error: this task ended; its token is revoked"
    )


@pytest.mark.asyncio
async def test_a_card_the_board_refuses_to_create_over_mcp(
    tmp_path: Path, monkeypatch
) -> None:
    from board_mcp import server as board
    from shared_board.mcp_http import _Calls

    def refuse(*args):
        raise ValueError("title is required")

    monkeypatch.setattr(board, "create_card", refuse)
    calls = _Calls(None, _principal(), "write")
    answer = await calls._run(_scope(tmp_path), "create_card", {"title": ""})
    assert answer == {
        "content": [{"type": "text", "text": "Error: title is required"}],
        "isError": True,
    }


@pytest.mark.asyncio
async def test_a_task_token_needs_an_organization_and_a_valid_request(
    tmp_path: Path, monkeypatch
) -> None:
    import server.auth.access_tokens as tokens
    from shared_board.mcp_http import TaskTokenCreate, make_task_token

    clone = tmp_path / "clone"
    card_id = _card(clone)
    with pytest.raises(HTTPException) as error:
        await make_task_token(
            card_id, TaskTokenCreate(), _request(), _scope(clone), None
        )
    assert (error.value.status_code, error.value.detail) == (
        400,
        "Pick an organization first",
    )

    async def refuse(*args, **kwargs):
        raise ValueError("too many task tokens")

    monkeypatch.setattr(tokens, "create_task_token", refuse)
    with pytest.raises(HTTPException) as error:
        await make_task_token(
            card_id, TaskTokenCreate(), _request(org_id="o"), _scope(clone), None
        )
    assert (error.value.status_code, error.value.detail) == (
        422,
        "too many task tokens",
    )
