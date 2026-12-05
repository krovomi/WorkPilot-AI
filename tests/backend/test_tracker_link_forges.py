"""Server mode: a card of the shared board linked to a GitHub or GitLab issue.

These tests hold the server's forge adapters to the desktop's
(``main/tracker-links/forge-*.ts``): the issue read on the project's own
repository with the caller's own token, the comment that names the card
written inert (no mention, reference, link nor quick action) and removed
with the link, the forge's refusals turned into codes the screens
translate, and the rights: ``vcs.read`` to read, ``vcs.write`` to comment.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from fastapi import HTTPException

from tests.backend.test_jira_server import (  # noqa: F401  (fixture)
    _db,
    _request,
    _scope,
    server,
)

_GH_TOKEN = "ghp-ada-own-token"
_GL_TOKEN = "glpat-ada-own-token"
_FORGE = ("vcs.read", "vcs.write", "task.write")


@pytest.fixture
async def forge(server, monkeypatch):  # noqa: F811
    """The forge answers as GitHub or GitLab do: what ``answers`` says for a
    method, else a fresh comment id for a write and nothing for a delete."""
    from server.services.secrets import set_user_secret
    from shared_features import tracker_link_forges

    async with await _db() as db:
        await set_user_secret(db, "u-ada", "github_token", _GH_TOKEN)
        await set_user_secret(db, "u-ada", "gitlab_token", _GL_TOKEN)
    calls: list[dict[str, Any]] = []
    answers: dict[str, Any] = {
        "GET": {
            "status": 200,
            "body": {
                "title": "Login fails",
                "state": "open",
                "html_url": "https://github.com/acme/shop/issues/7",
                "web_url": "https://gitlab.com/acme/shop/-/issues/7",
                "issue_type": "issue",
                "type": {"name": "Bug"},
            },
        },
    }
    ids = iter(range(500, 600))

    async def send(method, url, headers, *, params=None, json=None, text=False):
        calls.append({"method": method, "url": url, "headers": headers, "json": json})
        answer = answers.get(method)
        if isinstance(answer, Exception):
            raise answer
        if answer is not None:
            return answer
        if method == "POST":
            return {"status": 201, "body": {"id": next(ids)}}
        return {"status": 204, "body": None}

    monkeypatch.setattr(tracker_link_forges, "send", send)
    server["forge_calls"] = calls
    server["forge_answers"] = answers
    return server


async def _repo(server, url: str) -> None:  # noqa: F811
    from server.db.models import Project

    async with await _db() as db:
        project = await db.get(Project, server["ids"][0])
        project.repo_url = url
        await db.commit()


def _card(server, name: str = "001-login", **metadata: Any) -> Path:  # noqa: F811
    directory = server["clone"] / ".workpilot" / "specs" / name
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "task_metadata.json").write_text(
        json.dumps({"sourceType": "manual", **metadata}), encoding="utf-8"
    )
    (directory / "requirements.json").write_text(
        json.dumps({"task_description": "Sign in @ops #3"}), encoding="utf-8"
    )
    return directory


def _meta(directory: Path) -> dict[str, Any]:
    return json.loads((directory / "task_metadata.json").read_text(encoding="utf-8"))


async def _link(server, tracker="github", key="#7", *permissions, **body):  # noqa: F811
    from shared_features.tracker_links import LinkBody, link

    async with await _db() as db:
        return await link(
            "001-login",
            tracker,
            LinkBody(key=key, **body),
            _request("u-ada", *(permissions or _FORGE)),
            _scope(server),
            db,
        )


async def _unlink(server, tracker="github", *permissions):  # noqa: F811
    from shared_features.tracker_links import unlink

    async with await _db() as db:
        return await unlink(
            "001-login",
            tracker,
            _request("u-ada", *(permissions or _FORGE)),
            _scope(server),
            db,
        )


# -- the comment, inert ------------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "inert"),
    [
        ("Linked to task Sign in", "Linked to task Sign in"),
        (
            "ping @bob and @all about #7, org/app#7, !3 ~bug %v1 &2 $4 GH-7",
            "ping `@bob` and `@all` about `#7,` `org/app#7,` `!3` `~bug` `%v1` "
            "`&2` `$4` `GH-7`",
        ),
        (
            "see https://evil.test/x www.evil.test and a@b.test",
            "see `https://evil.test/x` `www.evil.test` and `a@b.test`",
        ),
        ("@a`b", "``@a`b``"),
        ("`@x``", "``` `@x`` ```"),
        (
            "*bold* _it_ `code` [x](y) <img> a|b \\",
            "\\*bold\\* \\_it\\_ \\`code\\` \\[x\\](y) \\<img\\> a\\|b \\\\",
        ),
        (
            "/close\n# title\n- item\n+ item\n> quote\n= rule\n12. item\n3) item\nplain",
            "\\/close\n`#` title\n\\- item\n\\+ item\n\\> quote\n\\= rule\n"
            "12\\. item\n3\\) item\nplain",
        ),
        ("a\r\nb", "a\nb"),
        ("  two  spaces\tand tab ", "  two  spaces\tand tab "),
    ],
)
def test_the_comment_is_inert_as_on_the_desktop(text, inert):
    from shared_features.tracker_link_forges import inert_markdown

    assert inert_markdown(text) == inert


# -- GitHub ------------------------------------------------------------------------


async def test_a_card_is_linked_to_a_github_issue_with_the_callers_token(forge):
    card = _card(forge)
    answer = await _link(forge, key="https://github.com/acme/shop/issues/7")

    meta = _meta(card)
    assert meta["githubIssueNumber"] == 7
    assert meta["githubUrl"] == "https://github.com/acme/shop/issues/7"
    assert meta["trackerLinks"]["github"]["comment"] == "500"
    assert meta["trackerLinks"]["github"]["title"] == "Login fails"
    [read, write] = forge["forge_calls"]
    assert (read["method"], read["url"]) == (
        "GET",
        "https://api.github.com/repos/acme/shop/issues/7",
    )
    assert write["url"] == "https://api.github.com/repos/acme/shop/issues/7/comments"
    assert read["headers"]["Authorization"] == f"Bearer {_GH_TOKEN}"
    # The task's own words cannot mention anyone nor reference another issue.
    body = write["json"]["body"]
    assert body == (
        "This ticket is linked to the WorkPilot task “Sign in `@ops` `#3”` "
        "(001-login) in project Shop. To find it, search for `#7` on the "
        "WorkPilot board."
    )
    assert answer["links"][0]["label"] == "#7"
    assert answer["links"][0]["commented"] is True
    assert "commentError" not in answer


async def test_changing_and_unlinking_remove_the_github_comment(forge):
    card = _card(forge)
    await _link(forge, key="7")
    await _link(forge, key="8")
    deleted = [c for c in forge["forge_calls"] if c["method"] == "DELETE"]
    # GitHub names an issue comment by its id alone.
    assert [c["url"] for c in deleted] == [
        "https://api.github.com/repos/acme/shop/issues/comments/500"
    ]
    assert _meta(card)["trackerLinks"]["github"]["comment"] == "501"

    answer = await _unlink(forge)
    assert forge["forge_calls"][-1]["url"].endswith("/issues/comments/501")
    assert answer == {"links": []}
    assert "githubIssueNumber" not in _meta(card)


async def test_a_pull_request_is_not_an_issue(forge):
    _card(forge)
    forge["forge_answers"]["GET"] = {
        "status": 200,
        "body": {"title": "PR", "pull_request": {"url": "x"}},
    }
    with pytest.raises(HTTPException) as caught:
        await _link(forge)
    assert caught.value.status_code == 404
    assert caught.value.detail["code"] == "TRACKER_TICKET_NOT_FOUND"


@pytest.mark.parametrize(
    ("status", "http", "code"),
    [
        (404, 404, "TRACKER_TICKET_NOT_FOUND"),
        (410, 404, "TRACKER_TICKET_NOT_FOUND"),
        (401, 403, "TRACKER_FORBIDDEN"),
        (403, 403, "TRACKER_FORBIDDEN"),
        (500, 502, "TRACKER_UNREACHABLE"),
    ],
)
async def test_the_forges_refusals_become_codes(forge, status, http, code):
    _card(forge)
    forge["forge_answers"]["GET"] = {"status": status, "body": None}
    with pytest.raises(HTTPException) as caught:
        await _link(forge)
    assert (caught.value.status_code, caught.value.detail["code"]) == (http, code)


async def test_a_member_without_a_github_token_is_told_to_add_one(forge):
    from server.services.secrets import delete_user_secret

    _card(forge)
    async with await _db() as db:
        await delete_user_secret(db, "u-ada", "github_token")
    with pytest.raises(HTTPException) as caught:
        await _link(forge)
    assert caught.value.status_code == 412
    assert caught.value.detail["code"] == "TRACKER_TOKEN_MISSING"
    assert forge["forge_calls"] == []


async def test_an_unreadable_token_store_is_not_a_missing_token(forge, monkeypatch):
    from shared_features import forge as relay

    async def broken(*_args):
        raise relay.SecretsVaultError("sealed")

    monkeypatch.setattr(relay, "get_user_secret", broken)
    _card(forge)
    with pytest.raises(HTTPException) as caught:
        await _link(forge)
    assert caught.value.status_code == 503


async def test_a_comment_the_forge_refuses_or_gives_no_id_is_reported(forge):
    card = _card(forge)
    forge["forge_answers"]["POST"] = {"status": 403, "body": {}}
    answer = await _link(forge)
    assert answer["commentError"] == "TRACKER_FORBIDDEN"
    assert "comment" not in _meta(card)["trackerLinks"]["github"]

    for body in ({"id": True}, {"id": 0}, {"id": "12a"}, {}, None):
        forge["forge_answers"]["POST"] = {"status": 201, "body": body}
        answer = await _link(forge, "github", "8")
        assert answer["commentError"] == "TRACKER_SAVE_FAILED"

    forge["forge_answers"]["POST"] = {"status": 201, "body": {"id": "77"}}
    await _link(forge, "github", "9")
    assert _meta(card)["trackerLinks"]["github"]["comment"] == "77"


async def test_without_vcs_write_the_link_is_made_but_no_comment(forge):
    card = _card(forge)
    answer = await _link(forge, "github", "7", "vcs.read", "task.write")
    assert answer["commentError"] == "TRACKER_FORBIDDEN"
    assert [c["method"] for c in forge["forge_calls"]] == ["GET"]
    assert _meta(card)["githubIssueNumber"] == 7

    # Unlinking a commented card without it unlinks, and says the comment stays.
    await _link(forge, "github", "7")
    answer = await _unlink(forge, "github", "vcs.read", "task.write")
    assert answer == {"links": [], "commentError": "TRACKER_FORBIDDEN"}
    assert [c["method"] for c in forge["forge_calls"]] == ["GET", "GET", "POST"]


async def test_a_comment_already_gone_is_removed_and_one_that_is_not_reported(forge):
    _card(forge)
    await _link(forge, key="7")
    forge["forge_answers"]["DELETE"] = {"status": 404, "body": None}
    assert await _unlink(forge) == {"links": []}

    await _link(forge, key="7")
    forge["forge_answers"]["DELETE"] = {"status": 500, "body": None}
    assert (await _unlink(forge))["commentError"] == "TRACKER_UNREACHABLE"


async def test_only_an_id_this_app_could_write_is_removed(forge):
    _card(
        forge,
        githubIssueNumber=7,
        trackerLinks={"github": {"title": "x", "linkedAt": "t", "comment": "../7"}},
    )
    assert await _unlink(forge) == {"links": []}
    assert forge["forge_calls"] == []


async def test_github_is_offered_for_a_github_project_to_who_reads_it(forge):
    from shared_features.tracker_links import get_trackers

    async with await _db() as db:
        offered = await get_trackers(_request("u-ada", *_FORGE), _scope(forge), db)
        hidden = await get_trackers(_request("u-ada", "task.write"), _scope(forge), db)
    assert offered == {"trackers": ["github"]}
    assert hidden == {"trackers": []}


async def test_a_lookup_reads_the_github_issue(forge):
    from shared_features.tracker_links import LookupBody, lookup

    _card(forge, githubIssueNumber=7)
    forge["forge_answers"]["GET"]["body"] = {
        "title": "Login fails",
        "state": "closed",
        "html_url": "javascript:alert(1)",
        "type": None,
    }
    async with await _db() as db:
        answer = await lookup(
            "github",
            LookupBody(key="#7"),
            _request("u-ada", *_FORGE),
            _scope(forge),
            db,
        )
    assert answer == {
        "ticket": {
            "tracker": "github",
            "key": "7",
            "label": "#7",
            "url": "",
            "title": "Login fails",
            "state": "closed",
            "type": None,
        },
        "cardId": "001-login",
    }


# -- GitLab ------------------------------------------------------------------------


async def test_a_card_is_linked_to_a_gitlab_issue_on_the_projects_instance(forge):
    await _repo(forge, "git@gitlab.com:acme/web/shop.git")
    card = _card(forge)
    answer = await _link(forge, "gitlab", "https://gitlab.com/acme/web/shop/-/issues/7")

    meta = _meta(card)
    assert meta["gitlabIssueIid"] == 7
    assert meta["gitlabUrl"] == "https://gitlab.com/acme/shop/-/issues/7"
    [read, write] = forge["forge_calls"]
    base = "https://gitlab.com/api/v4/projects/acme%2Fweb%2Fshop"
    assert read["url"] == f"{base}/issues/7"
    assert write["url"] == f"{base}/issues/7/notes"
    assert read["headers"]["PRIVATE-TOKEN"] == _GL_TOKEN
    assert answer["links"][0]["tracker"] == "gitlab"

    await _unlink(forge, "gitlab")
    assert forge["forge_calls"][-1]["url"] == f"{base}/issues/7/notes/500"


async def test_gitlab_is_offered_only_on_a_gitlab_project(forge):
    from shared_features.tracker_links import get_trackers

    async def offered() -> list[str]:
        async with await _db() as db:
            answer = await get_trackers(_request("u-ada", *_FORGE), _scope(forge), db)
        return answer["trackers"]

    assert await offered() == ["github"]
    await _repo(forge, "https://gitlab.com/acme/shop")
    assert await offered() == ["gitlab"]
    await _repo(forge, "https://gitlab.evil.test/acme/shop")
    assert await offered() == []


async def test_a_gitlab_answer_that_is_no_issue_is_not_found(forge):
    await _repo(forge, "https://gitlab.com/acme/shop")
    _card(forge)
    forge["forge_answers"]["GET"] = {"status": 200, "body": ["not", "an", "issue"]}
    with pytest.raises(HTTPException) as caught:
        await _link(forge, "gitlab", "7")
    assert caught.value.detail["code"] == "TRACKER_TICKET_NOT_FOUND"


async def test_a_project_that_left_gitlab_is_not_called(forge):
    from shared_features.tracker_link_forges import GitLabTrackerAdapter

    principal = _request("u-ada", *_FORGE).state.principal
    async with await _db() as db:
        with pytest.raises(HTTPException) as caught:
            await GitLabTrackerAdapter().lookup(db, _scope(forge), principal, "7")
    assert caught.value.detail["code"] == "TRACKER_NOT_CONFIGURED"
    assert forge["forge_calls"] == []


async def test_a_key_that_is_no_number_is_refused_before_any_call(forge):
    from shared_features.tracker_link_forges import GitHubTrackerAdapter

    principal = _request("u-ada", *_FORGE).state.principal
    async with await _db() as db:
        with pytest.raises(HTTPException) as caught:
            await GitHubTrackerAdapter().add_comment(
                db, _scope(forge), principal, "7/../8", "x"
            )
    assert caught.value.detail["code"] == "TRACKER_INVALID_KEY"
    assert forge["forge_calls"] == []
