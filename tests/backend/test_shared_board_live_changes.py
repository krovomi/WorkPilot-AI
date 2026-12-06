"""Server mode: a card's « Changements », live.

The list is read in the card's build workspace on the server, against the
merge-base of the project's main branch, uncommitted and untracked files
included, so the app and the phone see what the agent writes before it
commits. These tests hold the read to the workspace (a link out of it is
never counted nor shown), the patch route to the paths of the list, the
event to a size the clients read, and the follower that a run starts to its
promise: it pushes each new list and never fails the run.
"""

from __future__ import annotations

import asyncio
import json
import subprocess
import sys
from pathlib import Path

import pytest

_BACKEND = Path(__file__).resolve().parents[2] / "apps" / "backend"
if str(_BACKEND) not in sys.path:
    sys.path.insert(0, str(_BACKEND))

from server import config as server_config  # noqa: E402

_VALID_SECRET = "x" * 48
_GIT = [
    "git",
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@x",
    "-c",
    "commit.gpgsign=false",
]


@pytest.fixture(autouse=True)
def _events(monkeypatch, tmp_path):
    for key in list(server_config.os.environ):
        if key.startswith("WORKPILOT_"):
            monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("WORKPILOT_SERVER_MODE", "1")
    monkeypatch.setenv("WORKPILOT_JWT_SECRET", _VALID_SECRET)
    monkeypatch.setenv(
        "WORKPILOT_DATABASE_URL",
        "sqlite+aiosqlite:///" + str(tmp_path / "board.sqlite3").replace("\\", "/"),
    )
    server_config.reset_settings_cache()
    from shared_board import api as board_api
    from shared_board import live_changes

    events: list[tuple[str, str, dict]] = []

    def record(project_id, event, data):
        events.append((project_id, event, data))

    monkeypatch.setattr(board_api, "emit_board_event", record)
    monkeypatch.setattr(live_changes, "emit_board_event", record)
    yield events
    server_config.reset_settings_cache()


def _git(cwd: Path, *args: str) -> None:
    subprocess.run([*_GIT, *args], cwd=cwd, check=True, capture_output=True)


async def _project(tmp_path: Path, branch: str = "main"):
    from server.db import engine as db_engine
    from server.db.models import Organization, Project, User

    db_engine._engine = None
    db_engine._session_factory = None
    await db_engine.init_db()
    clone = tmp_path / "clone"
    clone.mkdir()
    _git(clone, "init", "-q", "-b", "main")
    (clone / "app.py").write_text("print('hi')\n", encoding="utf-8")
    (clone / "old.py").write_text("x = 1\n", encoding="utf-8")
    _git(clone, "add", "app.py", "old.py")
    _git(clone, "commit", "-q", "-m", "init")
    async with db_engine.get_session_factory()() as db:
        org = Organization(name="A", slug="org-a")
        db.add(org)
        db.add(User(id="u-1", email="u-1@test.invalid", display_name="U"))
        await db.flush()
        project = Project(
            org_id=org.id,
            name="P",
            repo_url="https://x/p.git",
            server_path=str(clone),
            default_branch=branch,
        )
        db.add(project)
        await db.commit()
        return project.id, org.id, clone


def _scope(project_id, org_id, clone, role="viewer"):
    from server.authz.scope import ProjectScope

    return ProjectScope(project_id, org_id, clone, role)


def _request():
    from server.authz.principal import Principal
    from starlette.requests import Request

    request = Request({"type": "http", "method": "POST", "path": "/", "headers": []})
    request.state.principal = Principal(id="u-1", email="a@x")
    return request


async def _db():
    from server.db.engine import get_session_factory

    return get_session_factory()()


async def _card(pid, oid, clone) -> str:
    from shared_board.api import CardCreate, create_card

    async with await _db() as db:
        card = await create_card(
            CardCreate(title="Login"), _request(), _scope(pid, oid, clone, "member"), db
        )
    return card["id"]


def _build(clone: Path, card_id: str) -> Path:
    """A build halfway: one commit, a file being written, a new file not yet
    added, and what the list never shows (WorkPilot's files, build output)."""
    workspace = clone / ".workpilot/worktrees/tasks" / card_id
    _git(clone, "worktree", "add", "-q", "-b", f"workpilot/{card_id}", str(workspace))
    (workspace / "login.py").write_text("def login():\n    pass\n", encoding="utf-8")
    _git(workspace, "mv", "old.py", "renamed.py")
    _git(workspace, "add", "login.py")
    _git(workspace, "commit", "-q", "-m", "login")
    (workspace / "app.py").write_text("print('hi')\nprint('login')\n", encoding="utf-8")
    (workspace / "draft.py").write_text("a = 1\nb = 2\nc = 3", encoding="utf-8")
    (workspace / "logo.bin").write_bytes(b"\x89PNG\0\0")
    (workspace / ".workpilot-discard-list").write_text("# kept out\n", encoding="utf-8")
    (workspace / "bin").mkdir()
    (workspace / "bin" / "app.dll").write_bytes(b"MZ")
    return workspace


async def _snapshot(pid, oid, clone, card_id):
    from shared_board.live_changes import card_changes_snapshot

    async with await _db() as db:
        return await card_changes_snapshot(card_id, _scope(pid, oid, clone), db)


async def _patch(pid, oid, clone, card_id, path):
    from shared_board.live_changes import card_change_patch

    async with await _db() as db:
        return await card_change_patch(card_id, path, _scope(pid, oid, clone), db)


@pytest.mark.asyncio
async def test_the_list_shows_what_the_agent_writes_before_it_commits(tmp_path):
    pid, oid, clone = await _project(tmp_path)
    card_id = await _card(pid, oid, clone)

    before = await _snapshot(pid, oid, clone, card_id)
    assert before["exists"] is False and before["files"] == []
    assert before["source"] == "server" and before["taskId"] == card_id

    _build(clone, card_id)
    snapshot = await _snapshot(pid, oid, clone, card_id)
    assert snapshot["exists"] is True and "error" not in snapshot
    assert snapshot["baseBranch"] == "main"
    files = {f["path"]: f for f in snapshot["files"]}
    assert list(files) == sorted(files)
    assert set(files) == {"app.py", "draft.py", "login.py", "logo.bin", "renamed.py"}
    assert files["login.py"] == {
        "path": "login.py",
        "status": "added",
        "additions": 2,
        "deletions": 0,
        "uncommitted": False,
    }
    assert files["app.py"]["status"] == "modified"
    assert files["app.py"]["uncommitted"] is True
    assert files["app.py"]["additions"] == 1
    assert files["draft.py"]["status"] == "added"
    assert files["draft.py"]["uncommitted"] is True
    assert files["draft.py"]["additions"] == 3
    assert files["logo.bin"]["binary"] is True
    assert files["renamed.py"]["status"] == "renamed"
    assert files["renamed.py"]["oldPath"] == "old.py"
    assert snapshot["additions"] == sum(f["additions"] for f in files.values())


@pytest.mark.asyncio
async def test_a_file_the_review_discarded_is_not_listed(tmp_path):
    pid, oid, clone = await _project(tmp_path)
    card_id = await _card(pid, oid, clone)
    workspace = _build(clone, card_id)
    (workspace / ".workpilot-discard-list").write_text(
        "# discarded\ndraft.py\n", encoding="utf-8"
    )
    snapshot = await _snapshot(pid, oid, clone, card_id)
    assert "draft.py" not in {f["path"] for f in snapshot["files"]}


@pytest.mark.asyncio
async def test_one_file_patch_is_read_against_the_merge_base(tmp_path):
    from fastapi import HTTPException

    pid, oid, clone = await _project(tmp_path)
    card_id = await _card(pid, oid, clone)
    _build(clone, card_id)

    app = await _patch(pid, oid, clone, card_id, "app.py")
    assert app["uncommitted"] is True
    assert "+print('login')" in app["patch"]
    draft = await _patch(pid, oid, clone, card_id, "./draft.py")
    assert draft["path"] == "draft.py"
    assert "+a = 1" in draft["patch"] and "+c = 3" in draft["patch"]
    renamed = await _patch(pid, oid, clone, card_id, "renamed.py")
    assert "rename from old.py" in renamed["patch"]

    for unlisted in ("old.py", "*.py", "../board.sqlite3", ".workpilot-discard-list"):
        with pytest.raises(HTTPException) as exc:
            await _patch(pid, oid, clone, card_id, unlisted)
        assert exc.value.status_code == 404


@pytest.mark.asyncio
async def test_a_link_out_of_the_workspace_is_listed_but_never_read(tmp_path):
    pid, oid, clone = await _project(tmp_path)
    card_id = await _card(pid, oid, clone)
    workspace = _build(clone, card_id)
    secret = tmp_path / "secret.txt"
    secret.write_text("one\ntwo\nthree\n", encoding="utf-8")
    try:
        (workspace / "leak.txt").symlink_to(secret)
    except OSError:
        pytest.skip("cannot create a symbolic link here")

    snapshot = await _snapshot(pid, oid, clone, card_id)
    leak = next(f for f in snapshot["files"] if f["path"] == "leak.txt")
    assert leak["additions"] == 0
    patch = await _patch(pid, oid, clone, card_id, "leak.txt")
    assert patch["patch"] is None


@pytest.mark.asyncio
async def test_a_clone_whose_git_settings_start_a_program_is_not_read(tmp_path):
    from fastapi import HTTPException

    pid, oid, clone = await _project(tmp_path)
    card_id = await _card(pid, oid, clone)
    _build(clone, card_id)
    _git(clone, "config", "diff.external", "/bin/false")

    snapshot = await _snapshot(pid, oid, clone, card_id)
    assert snapshot["exists"] is True and snapshot["files"] == []
    assert "git settings" in snapshot["error"]
    with pytest.raises(HTTPException) as exc:
        await _patch(pid, oid, clone, card_id, "app.py")
    assert exc.value.status_code == 404  # nothing listed, nothing served


@pytest.mark.asyncio
async def test_a_git_failure_is_said_without_the_server_folders(tmp_path):
    pid, oid, clone = await _project(tmp_path, branch="develop")
    card_id = await _card(pid, oid, clone)
    _build(clone, card_id)
    snapshot = await _snapshot(pid, oid, clone, card_id)
    assert snapshot["error"] == "Git could not read the changes"
    assert str(tmp_path) not in json.dumps(snapshot)


@pytest.mark.asyncio
async def test_a_base_branch_that_reads_as_an_option_is_refused(tmp_path):
    from fastapi import HTTPException

    pid, oid, clone = await _project(tmp_path, branch="--output=/tmp/x")
    card_id = await _card(pid, oid, clone)
    for read in (
        _snapshot(pid, oid, clone, card_id),
        _patch(pid, oid, clone, card_id, "app.py"),
    ):
        with pytest.raises(HTTPException) as exc:
            await read
        assert exc.value.status_code == 409


def test_an_event_keeps_its_files_while_it_fits_a_stream_message():
    from shared_board.live_changes import MAX_EVENT_BYTES, event_data

    def entry(i: int) -> dict:
        return {
            "path": f"src/module_{i:04d}/file.py",
            "status": "added",
            "additions": 1,
            "deletions": 0,
            "uncommitted": True,
        }

    small = {"exists": True, "files": [entry(1)]}
    assert event_data("c", small) == {"spec": "c", "complete": True, "snapshot": small}

    large = {"exists": True, "files": [entry(i) for i in range(2000)]}
    data = event_data("c", large)
    assert data["complete"] is False
    assert data["snapshot"]["files"] == [] and data["snapshot"]["fileCount"] == 2000
    assert len(json.dumps(data)) <= MAX_EVENT_BYTES


def test_git_outputs_are_parsed_with_renames_and_binaries():
    from shared_board.live_changes import (
        merge_changes,
        parse_name_status,
        parse_numstat,
        parse_porcelain,
    )

    # "\x00" before a digit: "\00" would be one octal escape and eat the digit.
    numstat = parse_numstat(
        "1\t2\ta.py\0-\t-\timg.png\x000\t0\t\0old.py\0new.py\0junk\0"
    )
    assert numstat == [
        {"additions": 1, "deletions": 2, "binary": False, "path": "a.py"},
        {"additions": 0, "deletions": 0, "binary": True, "path": "img.png"},
        {
            "additions": 0,
            "deletions": 0,
            "binary": False,
            "path": "new.py",
            "oldPath": "old.py",
        },
    ]
    assert parse_numstat("0\t0\t\0old.py\0") == []
    assert parse_name_status(
        "M\0a.py\0R100\0old.py\0new.py\0C90\0x\0y\0D\0gone\0A\0n\0"
    ) == {
        "a.py": "modified",
        "new.py": "renamed",
        "y": "added",
        "gone": "deleted",
        "n": "added",
    }
    changed, untracked = parse_porcelain(
        " M a.py\0R  new.py\0old.py\0?? fresh.py\0!! ignored\0x\0"
    )
    assert changed == {"a.py", "new.py"}
    assert untracked == ["fresh.py"]

    files, truncated = merge_changes(
        numstat,
        {},
        changed,
        {"fresh.py": None, "a.py": (9, False), ".workpilot/x": (1, False)},
    )
    assert not truncated
    assert [f["path"] for f in files] == ["a.py", "fresh.py", "img.png", "new.py"]
    assert files[1] == {
        "path": "fresh.py",
        "status": "added",
        "additions": 0,
        "deletions": 0,
        "uncommitted": True,
    }
    assert files[3]["status"] == "renamed"


def test_a_list_longer_than_the_cap_is_cut_and_says_so():
    from shared_board.live_changes import MAX_FILES, merge_changes

    many = {f"f{i:05d}.py": (1, False) for i in range(MAX_FILES + 5)}
    files, truncated = merge_changes([], {}, set(), many)
    assert truncated and len(files) == MAX_FILES


def test_the_last_changed_file_is_the_one_that_moved():
    from shared_board.live_changes import last_changed

    def snap(*rows: tuple[str, int], last: str | None = None) -> dict:
        files = [
            {
                "path": p,
                "status": "added",
                "additions": n,
                "deletions": 0,
                "uncommitted": True,
            }
            for p, n in rows
        ]
        return {"exists": True, "files": files, "lastChangedPath": last}

    assert last_changed(None, snap(("a", 1))) is None
    assert last_changed(snap(("a", 1)), snap(("a", 1), ("b", 1))) == "b"
    assert last_changed(snap(("a", 1), ("b", 1)), snap(("a", 2), ("b", 1))) == "a"
    assert last_changed(snap(("a", 1), last="a"), snap(("a", 1))) == "a"
    assert last_changed(snap(("a", 1), last="z"), snap(("a", 1))) is None


@pytest.mark.asyncio
async def test_a_run_pushes_each_new_list_on_the_project_channel(tmp_path, _events):
    from shared_board.live_changes import EVENT, follow_changes

    pid, oid, clone = await _project(tmp_path)
    card_id = await _card(pid, oid, clone)
    _events.clear()

    follower = asyncio.create_task(follow_changes(clone, pid, card_id, every=0.02))
    await asyncio.sleep(0.15)
    assert _events == []  # no workspace yet: nothing to say

    workspace = _build(clone, card_id)
    for _ in range(200):
        if _events:
            break
        await asyncio.sleep(0.02)
    first = len(_events)
    assert first >= 1
    (workspace / "draft.py").write_text("a = 1\n", encoding="utf-8")
    for _ in range(200):
        if len(_events) > first:
            break
        await asyncio.sleep(0.02)
    (workspace / "last.py").write_text("z = 0\n", encoding="utf-8")
    follower.cancel()
    with pytest.raises(asyncio.CancelledError):
        await follower

    assert all(project == pid and event == EVENT for project, event, _ in _events)
    data = _events[-1][2]
    assert data["spec"] == card_id and data["complete"] is True
    paths = [f["path"] for f in data["snapshot"]["files"]]
    assert "last.py" in paths  # the look taken when the run ends
    assert data["snapshot"]["lastChangedPath"] == "last.py"
    moved = next(d for _, _, d in _events[first:] if d["snapshot"]["lastChangedPath"])
    assert moved["snapshot"]["lastChangedPath"] in {"draft.py", "last.py"}


@pytest.mark.asyncio
async def test_a_list_that_did_not_move_is_not_pushed_again(tmp_path, _events):
    from shared_board.live_changes import follow_changes

    pid, oid, clone = await _project(tmp_path)
    card_id = await _card(pid, oid, clone)
    _build(clone, card_id)
    _events.clear()
    follower = asyncio.create_task(follow_changes(clone, pid, card_id, every=0.02))
    await asyncio.sleep(0.3)
    follower.cancel()
    with pytest.raises(asyncio.CancelledError):
        await follower
    assert len(_events) == 1


@pytest.mark.asyncio
async def test_the_follower_never_fails_the_run(tmp_path, _events, monkeypatch):
    from shared_board import live_changes

    pid, oid, clone = await _project(tmp_path, branch="--evil")
    # An unreadable base: the follower stops at once, quietly.
    await asyncio.wait_for(live_changes.follow_changes(clone, pid, "c", every=0.01), 1)

    async def broken(_project_id):
        raise RuntimeError("database gone")

    monkeypatch.setattr(live_changes, "project_base", broken)
    await asyncio.wait_for(live_changes.follow_changes(clone, pid, "c", every=0.01), 1)

    async def main(_project_id):
        return "main"

    def failing(*_a):
        raise OSError("disk gone")

    monkeypatch.setattr(live_changes, "project_base", main)
    monkeypatch.setattr(live_changes, "read_snapshot", failing)
    follower = asyncio.create_task(
        live_changes.follow_changes(clone, pid, "c", every=0.01)
    )
    await asyncio.sleep(0.05)
    follower.cancel()
    with pytest.raises(asyncio.CancelledError):
        await follower
    assert _events == []
