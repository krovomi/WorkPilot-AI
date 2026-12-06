"""Server mode: Jira for a server project, with each member's own token.

These tests hold the project's Jira to a site the server allows, its calls to
the token of the person asking (never another's), the import to one card per
issue written as the desktop's import writes it, and a run to the project's
Jira settings with its starter's e-mail.
"""

from __future__ import annotations

import base64
import json
import sys
from pathlib import Path
from typing import Any

import pytest
from fastapi import HTTPException

_BACKEND = Path(__file__).resolve().parents[2] / "apps" / "backend"
if str(_BACKEND) not in sys.path:
    sys.path.insert(0, str(_BACKEND))

from server import config as server_config  # noqa: E402

_VALID_SECRET = "x" * 48
_ADA_TOKEN = "jira-ada-0000"  # pragma: allowlist secret
_BOB_TOKEN = "jira-bob-0000"  # pragma: allowlist secret
_SITE = "https://acme.atlassian.net"
_PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 16


def _issue(key: str, **extra: Any) -> dict[str, Any]:
    return {
        "id": key,
        "title": f"Issue  {key}",
        "description": "Users sign in.",
        "state": "To Do",
        "workItemType": "Bogue",
        "priority": "Haute",
        "url": f"{_SITE}/browse/{key}",
        "acceptanceCriteria": "<ul><li>One</li><li>Two</li></ul>",
        **extra,
    }


@pytest.fixture
async def server(monkeypatch, tmp_path):
    from cryptography.fernet import Fernet

    for key in list(server_config.os.environ):
        if key.startswith(("WORKPILOT_", "JIRA_")):
            monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("WORKPILOT_SERVER_MODE", "1")
    monkeypatch.setenv("WORKPILOT_JWT_SECRET", _VALID_SECRET)
    monkeypatch.setenv("WORKPILOT_SECRETS_MASTER_KEY", Fernet.generate_key().decode())
    monkeypatch.setenv("WORKPILOT_REPOS_ROOT", str(tmp_path / "repos"))
    monkeypatch.setenv("WORKPILOT_JIRA_HOSTS", "jira.acme.test, bad host")
    monkeypatch.setenv(
        "WORKPILOT_DATABASE_URL",
        "sqlite+aiosqlite:///" + str(tmp_path / "jira.sqlite3").replace("\\", "/"),
    )
    # The environment is never read for a server call: these would be wrong.
    monkeypatch.setenv("JIRA_URL", "https://wrong.atlassian.net")
    monkeypatch.setenv("JIRA_API_TOKEN", "env-token")
    server_config.reset_settings_cache()
    from server.db import engine as db_engine
    from server.db.models import Organization, Project, User
    from server.services.secrets import set_user_secret

    db_engine._engine = None
    db_engine._session_factory = None
    await db_engine.init_db()
    clone = tmp_path / "repos" / "shop"
    clone.mkdir(parents=True)
    async with db_engine.get_session_factory()() as db:
        db.add_all(
            [
                User(id="u-ada", email="ada@x.test", display_name="Ada"),
                User(id="u-bob", email="bob@x.test", display_name="Bob"),
                User(id="u-eve", email="eve@x.test", display_name="Eve"),
            ]
        )
        org = Organization(name="A", slug="org-a")
        db.add(org)
        await db.flush()
        project = Project(
            org_id=org.id,
            name="Shop",
            repo_url="https://github.com/acme/shop.git",
            server_path=str(clone),
        )
        db.add(project)
        await db.commit()
        await set_user_secret(db, "u-ada", "jira_token", _ADA_TOKEN)
        await set_user_secret(db, "u-bob", "jira_token", _BOB_TOKEN)
        await set_user_secret(db, "u-bob", "jira_email", "bob@atlassian.test")
        ids = (project.id, org.id)

    calls: list[dict[str, Any]] = []
    answers: dict[str, Any] = {
        "test_connection": {"instanceUrl": _SITE, "projectKey": "SHOP"},
        "search_issues": {"items": [_issue("SHOP-1"), _issue("SHOP-2")], "next": "p2"},
        "get_image_attachments": [
            {
                "filename": "screen.png",
                "mimeType": "image/png",
                "size": len(_PNG),
                "data": base64.b64encode(_PNG).decode(),
            },
            # Not an image the board accepts: left out.
            {"filename": "x.svg", "mimeType": "image/svg+xml", "data": "PHN2Zz4="},
            {"filename": "fake.png", "mimeType": "image/png", "data": "AAAA"},
        ],
    }

    from runners.jira import connector_call

    def fake_call(operation: str, params: dict[str, Any]) -> Any:
        seen = {
            name: connector_call._setting(name)
            for name in (
                "JIRA_URL",
                "JIRA_EMAIL",
                "JIRA_API_TOKEN",
                "JIRA_DEPLOYMENT",
                "JIRA_PROJECT_KEY",
            )
        }
        calls.append({"operation": operation, "params": params, "settings": seen})
        answer = answers[operation]
        if isinstance(answer, Exception):
            raise answer
        if operation == "get_issue":
            return answer(params["issue_key"])
        return json.loads(json.dumps(answer))

    answers["get_issue"] = _issue
    monkeypatch.setattr(connector_call, "call", fake_call)
    yield {"ids": ids, "clone": clone, "calls": calls, "answers": answers}
    server_config.reset_settings_cache()


def _scope(server, role="member"):
    from server.authz.scope import ProjectScope

    project_id, org_id = server["ids"]
    return ProjectScope(project_id, org_id, server["clone"], role)


def _request(user_id: str = "u-ada", *permissions: str):
    from server.authz.principal import Principal
    from starlette.requests import Request

    request = Request({"type": "http", "method": "POST", "path": "/", "headers": []})
    request.state.principal = Principal(
        id=user_id,
        email=f"{user_id}@x.test",
        permissions=frozenset(permissions or ("integration.read", "task.write")),
    )
    return request


async def _db():
    from server.db.engine import get_session_factory

    return get_session_factory()()


async def _configure(server, **changes: Any) -> dict[str, Any]:
    from shared_features.jira import JiraConfigBody, put_config

    values: dict[str, Any] = {"siteUrl": f"{_SITE}/", "projectKey": "shop", **changes}
    body = JiraConfigBody(**values)
    async with await _db() as db:
        return await put_config(body, _request(), _scope(server, "owner"), db)


# -- where Jira may be -------------------------------------------------------


@pytest.mark.parametrize(
    ("url", "kept"),
    [
        ("https://acme.atlassian.net/", "https://acme.atlassian.net"),
        ("https://ACME.jira.com", "https://acme.jira.com"),
        ("https://jira.acme.test:8443/jira/", "https://jira.acme.test:8443/jira"),
        ("http://acme.atlassian.net", None),
        ("https://other.test", None),
        ("https://user:pw@acme.atlassian.net", None),
        ("https://acme.atlassian.net/?q=1", None),
        ("https://acme.atlassian.net/#x", None),
        ("https://acme.atlassian.net/a/../b", None),
        ("https://acme.atlassian.net/%2e%2e", None),
        ("https://acme.atlassian.net:99999", None),
        ("https://[::1", None),
        ("", None),
    ],
)
def test_only_a_site_the_server_allows_is_kept(server, url, kept):
    from server.forges import jira_site

    assert jira_site(url) == kept


def test_the_cloud_hosts_are_the_connectors():
    from server.forges import JIRA_CLOUD_SUFFIXES

    from src.connectors.jira.client import _CLOUD_HOST_SUFFIXES

    assert JIRA_CLOUD_SUFFIXES == _CLOUD_HOST_SUFFIXES


def test_the_operator_names_the_data_center_hosts(monkeypatch):
    monkeypatch.setenv("WORKPILOT_JIRA_HOSTS", "")
    server_config.reset_settings_cache()
    try:
        assert server_config.get_settings().jira_hosts == ()
    finally:
        server_config.reset_settings_cache()


# -- the project's configuration ----------------------------------------------


async def test_a_project_without_jira_says_so(server):
    from shared_features.jira import get_config

    async with await _db() as db:
        assert await get_config(_scope(server), db) == {"configured": False}


async def test_a_member_saves_the_project_jira(server):
    from shared_features.jira import delete_config, get_config

    saved = await _configure(server, deployment="cloud", statusOnPr="31")
    assert saved == {
        "configured": True,
        "siteUrl": _SITE,
        "deployment": "cloud",
        "projectKey": "SHOP",
        "prComment": True,
        "statusOnPr": "31",
        "statusOnMerge": None,
        "siteAllowed": True,
    }
    again = await _configure(server, prComment=False)
    assert again["prComment"] is False and again["statusOnPr"] is None
    async with await _db() as db:
        assert (await get_config(_scope(server), db))["configured"] is True
        assert await delete_config(_request(), _scope(server, "owner"), db) == {
            "deleted": True
        }
        assert await delete_config(_request(), _scope(server, "owner"), db) == {
            "deleted": False
        }


@pytest.mark.parametrize(
    ("site", "key", "code"),
    [
        ("https://evil.test", "SHOP", "JIRA_HOST_NOT_ALLOWED"),
        (_SITE, "1BAD", "JIRA_INVALID_PROJECT_KEY"),
    ],
)
async def test_a_bad_configuration_is_refused(server, site, key, code):
    from shared_features.jira import JiraConfigBody, put_config

    async with await _db() as db:
        with pytest.raises(HTTPException) as exc:
            await put_config(
                JiraConfigBody(siteUrl=site, projectKey=key),
                _request(),
                _scope(server),
                db,
            )
    assert exc.value.status_code in (409, 422)
    assert exc.value.detail["code"] == code


async def test_a_viewer_does_not_change_the_project_jira(server):
    from shared_features.jira import JiraConfigBody, delete_config, put_config

    async with await _db() as db:
        for call in (
            lambda: put_config(
                JiraConfigBody(siteUrl=_SITE), _request(), _scope(server, "viewer"), db
            ),
            lambda: delete_config(_request(), _scope(server, "viewer"), db),
        ):
            with pytest.raises(HTTPException) as exc:
                await call()
            assert exc.value.status_code == 403


async def test_a_host_the_operator_drops_gives_no_jira(server, monkeypatch):
    from shared_features.jira import get_config, test_connection

    await _configure(server, siteUrl="https://jira.acme.test")
    monkeypatch.setenv("WORKPILOT_JIRA_HOSTS", "")
    server_config.reset_settings_cache()
    async with await _db() as db:
        assert (await get_config(_scope(server), db))["siteAllowed"] is False
        with pytest.raises(HTTPException) as exc:
            await test_connection(_request(), _scope(server), db)
    assert exc.value.detail["code"] == "JIRA_HOST_NOT_ALLOWED"
    assert server["calls"] == []


# -- calls as the person asking -------------------------------------------------


async def test_each_member_calls_jira_with_their_own_token(server):
    from shared_features.jira import test_connection

    await _configure(server)
    async with await _db() as db:
        assert (await test_connection(_request("u-ada"), _scope(server), db))[
            "projectKey"
        ] == "SHOP"
        await test_connection(_request("u-bob"), _scope(server), db)
    ada, bob = (call["settings"] for call in server["calls"])
    assert ada == {
        "JIRA_URL": _SITE,
        "JIRA_EMAIL": "u-ada@x.test",
        "JIRA_API_TOKEN": _ADA_TOKEN,
        "JIRA_DEPLOYMENT": "auto",
        "JIRA_PROJECT_KEY": "SHOP",
    }
    assert bob["JIRA_API_TOKEN"] == _BOB_TOKEN
    assert bob["JIRA_EMAIL"] == "bob@atlassian.test"


async def test_without_a_token_or_a_configuration_nothing_is_sent(server):
    from shared_features.jira import test_connection

    async with await _db() as db:
        with pytest.raises(HTTPException) as exc:
            await test_connection(_request("u-eve"), _scope(server), db)
        assert (exc.value.status_code, exc.value.detail["code"]) == (
            409,
            "JIRA_NOT_CONFIGURED",
        )
        await _configure(server)
        with pytest.raises(HTTPException) as exc:
            await test_connection(_request("u-eve"), _scope(server), db)
        assert (exc.value.status_code, exc.value.detail["code"]) == (
            412,
            "JIRA_TOKEN_MISSING",
        )
    assert server["calls"] == []


async def test_a_vault_that_cannot_read_answers_503(server, monkeypatch):
    from server.services import secrets
    from shared_features import jira

    await _configure(server)

    async def broken(*_args):
        raise secrets.SecretsVaultError("key changed")

    monkeypatch.setattr(jira, "get_user_secret", broken)
    async with await _db() as db:
        with pytest.raises(HTTPException) as exc:
            await jira.test_connection(_request(), _scope(server), db)
    assert exc.value.status_code == 503


@pytest.mark.parametrize(
    ("code", "status"),
    [
        ("JIRA_AUTH_FAILED", 424),
        ("JIRA_UNREACHABLE", 502),
        ("JIRA_API_ERROR", 502),
        ("JIRA_INVALID_QUERY", 422),
    ],
)
async def test_a_jira_refusal_keeps_its_code(server, code, status):
    from runners.jira.connector_call import CallError
    from shared_features.jira import test_connection

    await _configure(server)
    server["answers"]["test_connection"] = CallError(code, "Jira said no")
    async with await _db() as db:
        with pytest.raises(HTTPException) as exc:
            await test_connection(_request(), _scope(server), db)
    assert exc.value.status_code == status
    assert exc.value.detail == {"code": code, "message": "Jira said no"}


async def test_the_list_marks_the_issues_already_on_the_board(server):
    from shared_features.jira import IssueImport, IssueList, import_issues, list_issues

    await _configure(server)
    async with await _db() as db:
        await import_issues(
            IssueImport(issueKeys=["shop-2"]), _request(), _scope(server), db
        )
        listed = await list_issues(
            IssueList(maxResults=5), _request(), _scope(server), db
        )
    assert [(i["id"], bool(i["cardId"])) for i in listed["items"]] == [
        ("SHOP-1", False),
        ("SHOP-2", True),
    ]
    assert listed["next"] == "p2"
    assert server["calls"][-1]["params"] == {
        "text": "",
        "mine": False,
        "current_sprint": False,
        "open_only": False,
        "max_results": 5,
        "cursor": None,
    }


async def test_the_list_searches_as_the_desktop_panel(server):
    from shared_features.jira import IssueList, list_issues

    await _configure(server)
    body = IssueList(
        text="login", mine=True, currentSprint=True, openOnly=True, cursor="p2"
    )
    async with await _db() as db:
        await list_issues(body, _request(), _scope(server), db)
    assert server["calls"][-1]["operation"] == "search_issues"
    assert server["calls"][-1]["params"] == {
        "text": "login",
        "mine": True,
        "current_sprint": True,
        "open_only": True,
        "max_results": 50,
        "cursor": "p2",
    }


def test_the_list_refuses_what_jira_search_does_not_take():
    from pydantic import ValidationError
    from shared_features.jira import IssueList

    for body in (
        {"jql": "project = X"},
        {"text": "x" * 201},
        {"cursor": "c" * 4097},
        {"maxResults": 101},
    ):
        with pytest.raises(ValidationError):
            IssueList(**body)


# -- the import ----------------------------------------------------------------


async def test_an_issue_becomes_the_card_the_desktop_writes(server):
    from shared_features.jira import IssueImport, import_issues

    await _configure(server)
    async with await _db() as db:
        result = await import_issues(
            IssueImport(issueKeys=["SHOP-1", "shop-1"], requireReview=False),
            _request(),
            _scope(server),
            db,
        )
    (only,) = result["results"]
    assert only["created"] is True and only["issueKey"] == "SHOP-1"
    card = server["clone"] / ".workpilot" / "specs" / only["cardId"]
    metadata = json.loads((card / "task_metadata.json").read_text(encoding="utf-8"))
    assert metadata["jiraIdentifier"] == "SHOP-1"
    assert metadata["jiraUrl"] == f"{_SITE}/browse/SHOP-1"
    assert metadata["importSource"] == "jira"
    assert (metadata["priority"], metadata["category"]) == ("high", "bug_fix")
    assert metadata["acceptanceCriteria"] == ["One", "Two"]
    assert metadata["createdBy"] == "u-ada"
    # Ada may not approve alone here: her card still waits for a review.
    assert metadata["requireReviewBeforeCoding"] is True
    assert [image["filename"] for image in metadata["attachedImages"]] == ["screen.png"]
    requirements = json.loads((card / "requirements.json").read_text(encoding="utf-8"))
    assert requirements["task_description"] == "Users sign in."
    plan = json.loads((card / "implementation_plan.json").read_text(encoding="utf-8"))
    assert plan["feature"] == "Issue SHOP-1"
    assert (card / "status_history.json").is_file()


async def test_an_issue_is_not_imported_twice(server):
    from shared_features.jira import IssueImport, import_issues

    await _configure(server)
    async with await _db() as db:
        first = await import_issues(
            IssueImport(issueKeys=["SHOP-1"]), _request(), _scope(server), db
        )
        second = await import_issues(
            IssueImport(issueKeys=["SHOP-1"]), _request("u-bob"), _scope(server), db
        )
    assert second["results"] == [
        {
            "issueKey": "SHOP-1",
            "cardId": first["results"][0]["cardId"],
            "created": False,
        }
    ]


async def test_an_issue_jira_refuses_is_reported_and_the_rest_imported(server):
    from runners.jira.connector_call import CallError
    from shared_features.jira import IssueImport, import_issues

    await _configure(server)

    def get_issue(key: str) -> dict[str, Any]:
        if key == "SHOP-9":
            raise CallError("JIRA_ISSUE_NOT_FOUND", "no")
        return _issue(key, title="", description="")

    server["answers"]["get_issue"] = get_issue
    server["answers"]["get_image_attachments"] = CallError("JIRA_API_ERROR", "x")
    async with await _db() as db:
        result = await import_issues(
            IssueImport(issueKeys=["SHOP-9", "SHOP-3"]), _request(), _scope(server), db
        )
    missing, made = result["results"]
    assert missing == {"issueKey": "SHOP-9", "error": "JIRA_ISSUE_NOT_FOUND"}
    assert made["created"] is True
    card = server["clone"] / ".workpilot" / "specs" / made["cardId"]
    metadata = json.loads((card / "task_metadata.json").read_text(encoding="utf-8"))
    # No title: the key; no images: none attached.
    assert "attachedImages" not in metadata
    plan = json.loads((card / "implementation_plan.json").read_text(encoding="utf-8"))
    assert plan["feature"] == "SHOP-3"


async def test_a_busy_board_reports_the_issue(server, monkeypatch):
    from board_mcp import server as board
    from core.workspace.models import SpecNumberLockError
    from shared_features.jira import IssueImport, import_issues

    await _configure(server)

    def busy(*_args):
        raise SpecNumberLockError("busy")

    monkeypatch.setattr(board, "write_card", busy)
    async with await _db() as db:
        result = await import_issues(
            IssueImport(issueKeys=["SHOP-1"]), _request(), _scope(server), db
        )
    assert result["results"] == [{"issueKey": "SHOP-1", "error": "BOARD_BUSY"}]


async def test_who_may_import(server):
    from shared_features.jira import IssueImport, import_issues

    await _configure(server)
    body = IssueImport(issueKeys=["SHOP-1"])
    async with await _db() as db:
        for request, scope, status in (
            (_request("u-ada", "task.write"), _scope(server), 403),
            (_request(), _scope(server, "viewer"), 403),
        ):
            with pytest.raises(HTTPException) as exc:
                await import_issues(body, request, scope, db)
            assert exc.value.status_code == status
        with pytest.raises(HTTPException) as exc:
            await import_issues(
                IssueImport(issueKeys=["not a key"]), _request(), _scope(server), db
            )
        assert exc.value.detail["code"] == "JIRA_INVALID_ISSUE_KEY"
    assert server["calls"] == []


def test_a_card_only_counts_when_its_metadata_names_an_issue(tmp_path):
    from shared_features.jira_cards import imported_issues

    assert imported_issues(tmp_path) == {}
    specs = tmp_path / ".workpilot" / "specs"
    for name, metadata in (
        ("001-a", {"jiraIdentifier": "shop-1"}),
        ("002-b", {"jiraIdentifier": "../x"}),
        ("003-c", ["not", "a", "dict"]),
        ("004-d", None),
        ("not-a-card", {"jiraIdentifier": "SHOP-2"}),
    ):
        (specs / name).mkdir(parents=True)
        if metadata is not None:
            (specs / name / "task_metadata.json").write_text(
                json.dumps(metadata), encoding="utf-8"
            )
    (specs / "005-file").write_text("x", encoding="utf-8")
    assert imported_issues(tmp_path) == {"SHOP-1": "001-a"}


def test_types_and_priorities_read_in_english_and_french():
    from shared_features.jira_cards import (
        acceptance_criteria,
        card_metadata,
        category,
        priority,
    )

    assert priority("Highest") == "urgent"
    assert priority("Basse") == "low"
    assert priority(None) == "medium"
    assert category("Récit") == "feature"
    assert category("Sous-tâche") == "feature"
    assert category("Cas de test") == "testing"
    assert category("Spike") is None
    assert acceptance_criteria(None) == []
    assert acceptance_criteria("- a &amp; b<br>2) c\n\n<<b>i>") == ["a & b", "c", "i>"]
    assert "category" not in card_metadata({"id": "X-1", "workItemType": "Spike"})
    assert "acceptanceCriteria" not in card_metadata({"id": "X-1"})


# -- a run on the project ---------------------------------------------------------


async def test_a_run_gets_the_project_jira_with_its_starter_email(server):
    from server.services.jira_run_env import jira_run_env

    project_id = server["ids"][0]
    async with await _db() as db:
        assert await jira_run_env(db, project_id, "u-ada") == {}
    await _configure(server, deployment="cloud")
    async with await _db() as db:
        assert await jira_run_env(db, project_id, "u-ada") == {
            "JIRA_URL": _SITE,
            "JIRA_DEPLOYMENT": "cloud",
            "JIRA_PROJECT_KEY": "SHOP",
            "JIRA_EMAIL": "ada@x.test",
        }
        assert (await jira_run_env(db, project_id, "u-bob"))[
            "JIRA_EMAIL"
        ] == "bob@atlassian.test"
        assert "JIRA_EMAIL" not in await jira_run_env(db, project_id, "u-gone")


async def test_a_run_without_a_key_or_on_a_dropped_host_gets_less(server, monkeypatch):
    from server.services.jira_run_env import jira_run_env

    project_id = server["ids"][0]
    await _configure(server, projectKey=None)
    async with await _db() as db:
        assert "JIRA_PROJECT_KEY" not in await jira_run_env(db, project_id, "u-ada")
    await _configure(server, siteUrl="https://jira.acme.test", projectKey=None)
    monkeypatch.setenv("WORKPILOT_JIRA_HOSTS", "")
    server_config.reset_settings_cache()
    async with await _db() as db:
        assert await jira_run_env(db, project_id, "u-ada") == {}


async def test_the_run_env_adds_jira_only_with_the_starters_token(server, monkeypatch):
    from server.services import run_manager

    project_id = server["ids"][0]
    await _configure(server)
    env = await run_manager.RunManager()._build_env("u-ada", "run-1", project_id)
    assert (env["JIRA_URL"], env["JIRA_API_TOKEN"]) == (_SITE, _ADA_TOKEN)
    env = await run_manager.RunManager()._build_env("u-eve", "run-2", project_id)
    # Eve has no token: no Jira, and nothing of the server's own environment.
    assert not {name for name in env if name.startswith("JIRA_")}

    async def broken(*_args):
        from server.services.secrets import SecretsVaultError

        raise SecretsVaultError("key changed")

    monkeypatch.setattr(run_manager, "jira_run_env", broken)
    env = await run_manager.RunManager()._build_env("u-ada", "run-3", project_id)
    assert env["JIRA_API_TOKEN"] == _ADA_TOKEN and "JIRA_URL" not in env


def test_the_card_keeps_the_issues_place_in_the_work_as_the_desktop():
    from shared_features.jira_cards import card_metadata

    item = _issue(
        "SHOP-7",
        stateCategory="indeterminate",
        storyPoints=5,
        sprints=[
            {"id": 1, "name": "S1", "state": "closed"},
            {"id": 3, "name": "S3", "state": "future", "goal": "x"},
            {"id": 2, "name": "S2", "state": "active"},
        ],
        parent={"key": "SHOP-1", "summary": "Login", "type": "Epic", "extra": 1},
        epic={"key": "SHOP-1", "summary": "Login"},
        components=["Back end", "Web"],
        tags=["auth", "AUTH", " two  words ", "x" * 31, 7, "bad\u0007"],
        assignedTo="Ada",
        timeSpentSeconds=7200.4,
    )
    metadata = card_metadata(item)
    assert metadata["jiraStateCategory"] == "indeterminate"
    assert metadata["jiraStoryPoints"] == 5
    assert metadata["jiraSprint"] == {"id": 2, "name": "S2", "state": "active"}
    assert metadata["jiraParent"] == {
        "key": "SHOP-1",
        "summary": "Login",
        "type": "Epic",
    }
    assert metadata["jiraEpic"] == {"key": "SHOP-1", "summary": "Login"}
    assert metadata["jiraComponents"] == ["Back end", "Web"]
    assert metadata["jiraTimeSpentSeconds"] == 7200
    assert metadata["labels"] == ["auth", "two words"]
    assert metadata["area"] == "Back end"
    # Who works on it is not the board's to keep.
    assert "Ada" not in json.dumps(metadata)


@pytest.mark.parametrize(
    ("extra", "absent"),
    [
        (
            {"stateCategory": "other", "storyPoints": -1},
            ("jiraStateCategory", "jiraStoryPoints"),
        ),
        (
            {"storyPoints": True, "parent": {"summary": "no key"}},
            ("jiraStoryPoints", "jiraParent"),
        ),
        (
            {"storyPoints": float("nan"), "epic": "SHOP-1"},
            ("jiraStoryPoints", "jiraEpic"),
        ),
        (
            {"sprints": [], "components": [], "tags": []},
            ("jiraSprint", "jiraComponents", "labels", "area"),
        ),
        ({"components": ["", "x" * 81, "a\u0001b", 3]}, ("area",)),
        ({"timeSpentSeconds": 0}, ("jiraTimeSpentSeconds",)),
        ({"timeSpentSeconds": True}, ("jiraTimeSpentSeconds",)),
        ({"timeSpentSeconds": float("inf")}, ("jiraTimeSpentSeconds",)),
    ],
)
def test_what_jira_does_not_say_clearly_is_left_out(extra, absent):
    from shared_features.jira_cards import card_metadata

    metadata = card_metadata(_issue("SHOP-7", **extra))
    for key in absent:
        assert key not in metadata


def test_a_closed_sprint_is_kept_only_when_it_is_the_last_one():
    from shared_features.jira_cards import tracked_metadata

    item = _issue(
        "SHOP-7",
        sprints=[{"id": 1, "name": "S1", "state": "closed"}, "junk"],
    )
    assert tracked_metadata(item)["jiraSprint"] == {
        "id": 1,
        "name": "S1",
        "state": "closed",
    }
    item = _issue("SHOP-7", sprints=[{"id": 4, "name": "S4", "state": "future"}])
    assert tracked_metadata(item)["jiraSprint"]["id"] == 4


def test_labels_stop_at_ten():
    from shared_features.jira_cards import labels

    assert len(labels([f"l{i}" for i in range(15)])) == 10
    assert labels("not a list") == []
