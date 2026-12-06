"""Server mode: a card of the shared board linked to a Jira issue by hand.

These tests hold the link to the desktop's model (the issue's identity in
the import's fields, what the link adds in ``trackerLinks``), the comment on
the issue to one per card, written with the caller's own token and removed
with the link, the routes to the member role and the tracker's permission,
and a failed comment to a code in the answer rather than a lost link.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from fastapi import HTTPException

from tests.backend.test_jira_server import (  # noqa: F401  (fixture)
    _ADA_TOKEN,
    _configure,
    _db,
    _request,
    _scope,
    server,
)


@pytest.fixture
def jira(server, monkeypatch):  # noqa: F811
    """The runner's comment operations answer as Jira does: a new id each time."""
    from runners.jira import connector_call

    ids = iter(range(100, 200))
    server["answers"]["add_comment"] = lambda _params: {"id": str(next(ids))}
    server["answers"]["delete_comment"] = lambda _params: {"deleted": True}
    previous = connector_call.call

    def call(operation: str, params: dict[str, Any]) -> Any:
        if operation not in {"add_comment", "delete_comment"}:
            return previous(operation, params)
        settings = {"JIRA_API_TOKEN": connector_call._setting("JIRA_API_TOKEN")}
        server["calls"].append(
            {"operation": operation, "params": params, "settings": settings}
        )
        answer = server["answers"][operation]
        if isinstance(answer, Exception):
            raise answer
        return answer(params)

    monkeypatch.setattr(connector_call, "call", call)
    return server


def _card(server, name: str = "001-login", **metadata: Any) -> Path:  # noqa: F811
    directory = server["clone"] / ".workpilot" / "specs" / name
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "task_metadata.json").write_text(
        json.dumps({"sourceType": "manual", **metadata}), encoding="utf-8"
    )
    (directory / "requirements.json").write_text(
        json.dumps({"task_description": "Sign  in\nwith SSO"}), encoding="utf-8"
    )
    return directory


def _meta(directory: Path) -> dict[str, Any]:
    return json.loads((directory / "task_metadata.json").read_text(encoding="utf-8"))


def _ops(server) -> list[tuple[str, dict[str, Any]]]:  # noqa: F811
    return [
        (c["operation"], c["params"])
        for c in server["calls"]
        if c["operation"] in {"add_comment", "delete_comment"}
    ]


async def _link(server, key="shop-1", card="001-login", user="u-ada", **body: Any):  # noqa: F811
    from shared_features.tracker_links import LinkBody, link

    async with await _db() as db:
        return await link(
            card, "jira", LinkBody(key=key, **body), _request(user), _scope(server), db
        )


async def _unlink(server, card="001-login", tracker="jira", request=None):  # noqa: F811
    from shared_features.tracker_links import unlink

    async with await _db() as db:
        return await unlink(card, tracker, request or _request(), _scope(server), db)


# -- linking ---------------------------------------------------------------------


async def test_a_card_is_linked_as_the_desktop_links_it(jira):
    await _configure(jira)
    card = _card(jira)
    answer = await _link(
        jira, key="https://acme.atlassian.net/browse/shop-1", language="fr"
    )

    meta = _meta(card)
    assert meta["jiraIdentifier"] == "SHOP-1"
    assert meta["jiraUrl"] == "https://acme.atlassian.net/browse/SHOP-1"
    assert (meta["jiraState"], meta["jiraType"]) == ("To Do", "Bogue")
    record = meta["trackerLinks"]["jira"]
    assert record["title"] == "Issue  SHOP-1"
    assert record["comment"] == "100"
    assert record["linkedAt"].endswith("Z")
    # A link is not an import: the card stays the person's.
    assert meta["sourceType"] == "manual" and "importSource" not in meta

    [(operation, params)] = _ops(jira)
    assert operation == "add_comment"
    assert params["issue_key"] == "SHOP-1"
    assert params["text"] == (
        "Ce ticket est lié à la tâche WorkPilot « Sign in with SSO » (001-login) "
        "du projet Shop. Pour la retrouver, cherchez SHOP-1 sur le tableau de WorkPilot."
    )
    assert jira["calls"][-1]["settings"]["JIRA_API_TOKEN"] == _ADA_TOKEN
    assert answer == {
        "links": [
            {
                "tracker": "jira",
                "key": "SHOP-1",
                "label": "SHOP-1",
                "url": "https://acme.atlassian.net/browse/SHOP-1",
                "title": "Issue  SHOP-1",
                "state": "To Do",
                "linkedByHand": True,
                "linkedAt": record["linkedAt"],
                "commented": True,
            }
        ]
    }


async def test_linking_the_same_issue_again_writes_no_second_comment(jira):
    await _configure(jira)
    card = _card(jira)
    await _link(jira)
    first = _meta(card)["trackerLinks"]["jira"]
    await _link(jira, key="SHOP-1")
    assert [op for op, _ in _ops(jira)] == ["add_comment"]
    assert _meta(card)["trackerLinks"]["jira"]["comment"] == first["comment"]
    assert _meta(card)["trackerLinks"]["jira"]["linkedAt"] == first["linkedAt"]


async def test_another_issue_replaces_the_first_and_its_comment(jira):
    await _configure(jira)
    card = _card(jira, jiraPrLinked="https://github.com/acme/shop/pull/1")
    await _link(jira)
    await _link(jira, key="SHOP-2", comment=False)
    assert _ops(jira)[1] == (
        "delete_comment",
        {"issue_key": "SHOP-1", "comment_id": "100"},
    )
    meta = _meta(card)
    assert meta["jiraIdentifier"] == "SHOP-2"
    # The write-back of the first issue is forgotten with it.
    assert "jiraPrLinked" not in meta
    assert "comment" not in meta["trackerLinks"]["jira"]


async def test_a_comment_jira_refuses_does_not_stop_the_link(jira):
    from runners.jira.connector_call import CallError

    await _configure(jira)
    card = _card(jira)
    jira["answers"]["add_comment"] = CallError("JIRA_AUTH_FAILED", "no")
    answer = await _link(jira)
    assert answer["commentError"] == "JIRA_AUTH_FAILED"
    assert _meta(card)["jiraIdentifier"] == "SHOP-1"
    assert "comment" not in _meta(card)["trackerLinks"]["jira"]


async def test_a_comment_without_an_id_is_reported(jira):
    await _configure(jira)
    _card(jira)
    jira["answers"]["add_comment"] = lambda _params: {"id": ""}
    answer = await _link(jira)
    assert answer["commentError"] == "TRACKER_SAVE_FAILED"


async def test_the_old_comment_that_cannot_be_removed_is_reported(jira):
    from runners.jira.connector_call import CallError

    await _configure(jira)
    _card(jira)
    await _link(jira)
    jira["answers"]["delete_comment"] = CallError("JIRA_API_ERROR", "no")
    answer = await _link(jira, key="SHOP-2", comment=False)
    assert answer["commentError"] == "JIRA_API_ERROR"


async def test_both_copies_of_a_card_in_its_build_workspace_are_written(jira):
    await _configure(jira)
    card = _card(jira)
    copy = (
        jira["clone"]
        / ".workpilot"
        / "worktrees"
        / "tasks"
        / "001-login"
        / ".workpilot"
        / "specs"
        / "001-login"
    )
    copy.mkdir(parents=True)
    (copy / "task_metadata.json").write_text(
        json.dumps({"provider": "claude"}), encoding="utf-8"
    )
    await _link(jira, comment=False)
    assert _meta(copy)["jiraIdentifier"] == "SHOP-1"
    assert _meta(copy)["provider"] == "claude"
    assert _meta(card)["jiraIdentifier"] == "SHOP-1"


async def test_a_metadata_file_that_is_a_link_is_not_followed(jira, tmp_path):
    await _configure(jira)
    card = _card(jira)
    outside = tmp_path / "outside.json"
    outside.write_text("{}", encoding="utf-8")
    (card / "task_metadata.json").unlink()
    (card / "task_metadata.json").symlink_to(outside)
    await _link(jira, comment=False)
    assert outside.read_text(encoding="utf-8") == "{}"


@pytest.mark.parametrize(
    ("key", "status", "code"),
    [("SHOP 1", 422, "TRACKER_INVALID_KEY"), ("x" * 3000, None, None)],
)
async def test_a_key_that_is_not_one_is_refused(jira, key, status, code):
    from pydantic import ValidationError

    await _configure(jira)
    _card(jira)
    if status is None:
        with pytest.raises(ValidationError):
            await _link(jira, key=key)
        return
    with pytest.raises(HTTPException) as exc:
        await _link(jira, key=key)
    assert (exc.value.status_code, exc.value.detail["code"]) == (status, code)
    assert jira["calls"] == []


async def test_without_jira_or_a_token_nothing_is_linked(jira):
    card = _card(jira)
    with pytest.raises(HTTPException) as exc:
        await _link(jira)
    assert exc.value.detail["code"] == "TRACKER_NOT_CONFIGURED"
    await _configure(jira)
    with pytest.raises(HTTPException) as exc:
        await _link(jira, user="u-eve")
    assert exc.value.detail["code"] == "JIRA_TOKEN_MISSING"
    assert "jiraIdentifier" not in _meta(card)


async def test_who_may_link(jira):
    from shared_features.tracker_links import LinkBody, link

    await _configure(jira)
    _card(jira)
    async with await _db() as db:
        with pytest.raises(HTTPException) as exc:
            await link(
                "001-login",
                "jira",
                LinkBody(key="SHOP-1"),
                _request(),
                _scope(jira, "viewer"),
                db,
            )
        assert exc.value.status_code == 403
        with pytest.raises(HTTPException) as exc:
            await link(
                "001-login",
                "jira",
                LinkBody(key="SHOP-1"),
                _request("u-ada", "task.write"),
                _scope(jira),
                db,
            )
        assert exc.value.detail == "Missing permission: integration.read"
        with pytest.raises(HTTPException) as exc:
            await link(
                "999-none", "jira", LinkBody(key="SHOP-1"), _request(), _scope(jira), db
            )
        assert exc.value.status_code == 404
        for tracker in ("azure-devops", "trello"):
            with pytest.raises(HTTPException) as exc:
                await link(
                    "001-login",
                    tracker,
                    LinkBody(key="1"),
                    _request(),
                    _scope(jira),
                    db,
                )
            assert exc.value.detail["code"] == "TRACKER_NOT_SUPPORTED"
    assert jira["calls"] == []


# -- unlinking -------------------------------------------------------------------


async def test_unlinking_removes_the_issue_and_its_comment(jira):
    await _configure(jira)
    card = _card(jira, area="web")
    await _link(jira)
    answer = await _unlink(jira)
    assert _ops(jira)[-1] == (
        "delete_comment",
        {"issue_key": "SHOP-1", "comment_id": "100"},
    )
    meta = _meta(card)
    for key in ("jiraIdentifier", "jiraUrl", "jiraState", "jiraType", "trackerLinks"):
        assert key not in meta
    assert meta["area"] == "web"
    assert answer == {"links": []}


async def test_an_imported_card_is_unlinked_without_a_call(jira):
    await _configure(jira)
    card = _card(
        jira,
        importSource="jira",
        jiraIdentifier="SHOP-1",
        githubIssueNumber=42,
        trackerLinks={"github": {"title": "Login"}},
    )
    answer = await _unlink(jira)
    assert _ops(jira) == []
    assert "jiraIdentifier" not in _meta(card)
    assert _meta(card)["trackerLinks"] == {"github": {"title": "Login"}}
    assert [link["tracker"] for link in answer["links"]] == ["github"]
    # A tracker the server does not reach is unlinked too.
    await _unlink(jira, tracker="github")
    assert "githubIssueNumber" not in _meta(card)
    assert "trackerLinks" not in _meta(card)


async def test_a_comment_that_cannot_be_removed_still_unlinks(jira, monkeypatch):
    await _configure(jira)
    card = _card(jira)
    await _link(jira)
    answer = await _unlink(jira, request=_request("u-ada", "task.write"))
    assert answer["commentError"] == "TRACKER_FORBIDDEN"
    assert "jiraIdentifier" not in _meta(card)

    await _link(jira)
    from shared_features import tracker_links

    async def nowhere(*_args):
        return False

    monkeypatch.setattr(tracker_links.ADAPTERS["jira"], "available", nowhere)
    answer = await _unlink(jira)
    assert answer["commentError"] == "TRACKER_NOT_CONFIGURED"

    _card(
        jira,
        azureDevOpsIdentifier="ADO-7",
        trackerLinks={"azure-devops": {"comment": "9"}},
    )
    answer = await _unlink(jira, tracker="azure-devops")
    assert answer["commentError"] == "TRACKER_NOT_SUPPORTED"


async def test_unlinking_a_card_without_the_issue_is_refused(jira):
    _card(jira)
    with pytest.raises(HTTPException) as exc:
        await _unlink(jira)
    assert (exc.value.status_code, exc.value.detail["code"]) == (
        409,
        "TRACKER_NOT_LINKED",
    )
    with pytest.raises(HTTPException) as exc:
        await _unlink(jira, tracker="trello")
    assert exc.value.status_code == 404


async def test_a_viewer_does_not_unlink(jira):
    from shared_features.tracker_links import unlink

    _card(jira, jiraIdentifier="SHOP-1")
    async with await _db() as db:
        with pytest.raises(HTTPException) as exc:
            await unlink("001-login", "jira", _request(), _scope(jira, "viewer"), db)
    assert exc.value.status_code == 403


# -- reading ---------------------------------------------------------------------


async def test_the_card_lists_its_links_and_the_trackers_to_link(jira):
    from shared_features.tracker_links import get_links, get_trackers

    _card(jira, jiraIdentifier="shop-3", jiraUrl="javascript:alert(1)")
    async with await _db() as db:
        before = await get_links("001-login", _request(), _scope(jira), db)
        assert await get_trackers(_request(), _scope(jira), db) == {"trackers": []}
        await _configure(jira)
        after = await get_links("001-login", _request(), _scope(jira), db)
        reader = await get_links(
            "001-login", _request("u-ada", "task.read"), _scope(jira), db
        )
    assert before["trackers"] == [] and after["trackers"] == ["jira"]
    assert reader["trackers"] == []
    [link] = after["links"]
    assert (link["key"], link["url"], link["linkedByHand"]) == ("SHOP-3", None, False)


async def test_a_lookup_shows_the_issue_and_the_card_that_has_it(jira):
    from shared_features.tracker_links import LookupBody, lookup

    await _configure(jira)
    _card(jira, "002-other", jiraIdentifier="SHOP-1")
    (jira["clone"] / ".workpilot" / "specs" / "0-notes").mkdir()
    (jira["clone"] / ".workpilot" / "specs" / "001-empty").mkdir()
    async with await _db() as db:
        answer = await lookup(
            "jira", LookupBody(key=" shop-1 "), _request(), _scope(jira), db
        )
    assert answer["ticket"]["key"] == "SHOP-1"
    assert answer["cardId"] == "002-other"
    assert answer["ticket"]["label"] == "SHOP-1"


async def test_a_lookup_on_an_empty_board_finds_no_card(jira, monkeypatch):
    from shared_features import tracker_links
    from shared_features.tracker_links import LookupBody, lookup

    await _configure(jira)
    jira["answers"]["get_issue"] = lambda key: {"id": "", "url": "ftp://x", "title": 3}
    async with await _db() as db:
        answer = await lookup(
            "jira", LookupBody(key="SHOP-9"), _request(), _scope(jira), db
        )
        assert answer == {
            "ticket": {
                "tracker": "jira",
                "key": "SHOP-9",
                "label": "SHOP-9",
                "url": "",
                "title": "",
                "state": None,
                "type": None,
            },
            "cardId": None,
        }
        _card(jira, "003-a", jiraIdentifier="SHOP-1")
        answer = await lookup(
            "jira", LookupBody(key="SHOP-9"), _request(), _scope(jira), db
        )
        assert answer["cardId"] is None
        _card(jira, "004-b", jiraIdentifier="SHOP-9")
        monkeypatch.setattr(tracker_links, "_MAX_SCANNED", 1)
        answer = await lookup(
            "jira", LookupBody(key="SHOP-9"), _request(), _scope(jira), db
        )
    assert answer["cardId"] is None


@pytest.mark.parametrize(
    ("error", "code"),
    [
        (ValueError("TRACKER_SAVE_FAILED"), "TRACKER_SAVE_FAILED"),
        (ValueError(""), "TRACKER_SAVE_FAILED"),
        (ValueError("disk full at /srv/clone/task.json"), "TRACKER_SAVE_FAILED"),
        (
            HTTPException(409, {"code": "JIRA_AUTH_FAILED", "message": "no"}),
            "JIRA_AUTH_FAILED",
        ),
        (
            HTTPException(502, {"code": "SOMETHING_ELSE", "message": "trace"}),
            "TRACKER_SAVE_FAILED",
        ),
        (HTTPException(403, {"code": 3}), "TRACKER_FORBIDDEN"),
        (HTTPException(403, "Missing permission: vcs.write"), "TRACKER_FORBIDDEN"),
        (HTTPException(409, "Offline project"), "TRACKER_SAVE_FAILED"),
    ],
)
def test_a_comment_failure_answers_a_known_code_only(error, code):
    from shared_features.tracker_links import _code

    assert _code(error) == code
