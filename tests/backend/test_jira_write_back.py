"""Server mode: a card's run ends, its Jira issue hears of it.

These tests hold the write-back to the card imported from Jira, to the
operations the project's configuration asks for, made once each with the
token of the member who started the run, and the PR's address to what the
run wrote: an https address, nothing else.
"""

from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import Any

import pytest

from tests.backend.test_jira_server import (  # noqa: F401  (fixture)
    _ADA_TOKEN,
    _configure,
    server,
)

_PR = "https://github.com/acme/shop/pull/7"

#: The runner's own ``call``, before the ``server`` fixture fakes it.
_RUNNER_CALL = __import__("runners.jira.connector_call", fromlist=["call"]).call


@pytest.fixture
def ops(server):  # noqa: F811
    """Lot 4's operations of the runner each answer an empty object."""
    server["answers"]["link_pull_request"] = {}
    server["answers"]["move_issue"] = {}
    return server


def _card(server, name="001-login", **metadata: Any) -> Path:  # noqa: F811
    directory = server["clone"] / ".workpilot" / "specs" / name
    directory.mkdir(parents=True, exist_ok=True)
    values = {"importSource": "jira", "jiraIdentifier": "SHOP-1", **metadata}
    (directory / "task_metadata.json").write_text(json.dumps(values), encoding="utf-8")
    return directory


def _meta(directory: Path) -> dict[str, Any]:
    return json.loads((directory / "task_metadata.json").read_text(encoding="utf-8"))


def _ended(server, phase="pr", status="succeeded", user="u-ada", pr=_PR, name=None):  # noqa: F811
    from server.services.run_manager import RunEnded

    project_id, _ = server["ids"]
    return RunEnded(project_id, name or "001-login", phase, status, user, pr)


def _jira_calls(server) -> list[tuple[str, dict[str, Any]]]:  # noqa: F811
    return [
        (c["operation"], c["params"])
        for c in server["calls"]
        if c["operation"] in {"link_pull_request", "move_issue"}
    ]


async def test_a_pr_links_the_issue_and_moves_it_once(ops):
    from shared_features.jira_write_back import write_back

    await _configure(ops, statusOnPr="31", statusOnMerge="41")
    card = _card(ops)
    await write_back(_ended(ops))

    assert _jira_calls(ops) == [
        (
            "link_pull_request",
            {"issue_key": "SHOP-1", "pr_url": _PR, "comment": True},
        ),
        ("move_issue", {"issue_key": "SHOP-1", "status_id": "31"}),
    ]
    settings = ops["calls"][-1]["settings"]
    assert settings["JIRA_API_TOKEN"] == _ADA_TOKEN
    assert settings["JIRA_URL"] == "https://acme.atlassian.net"
    meta = _meta(card)
    assert meta["prUrl"] == _PR
    # The desktop's markers: the PR linked, the status applied.
    assert (meta["jiraPrLinked"], meta["jiraMovedOnPr"]) == (_PR, "31")

    # The same run ending again (or a second PR run) does nothing more.
    await write_back(_ended(ops))
    assert len(_jira_calls(ops)) == 2

    await write_back(_ended(ops, phase="merge", pr=""))
    assert _jira_calls(ops)[-1] == (
        "move_issue",
        {"issue_key": "SHOP-1", "status_id": "41"},
    )
    assert _meta(card)["jiraMovedOnMerge"] == "41"


async def test_the_configuration_decides_what_is_done(ops):
    from shared_features.jira_write_back import write_back

    await _configure(ops, prComment=False)
    _card(ops)
    await write_back(_ended(ops))
    await write_back(_ended(ops, phase="merge", pr=""))
    # No status chosen: only the link, without a comment.
    assert _jira_calls(ops) == [
        (
            "link_pull_request",
            {"issue_key": "SHOP-1", "pr_url": _PR, "comment": False},
        )
    ]


async def test_the_pr_address_already_on_the_card_is_used(ops):
    from shared_features.jira_write_back import write_back

    await _configure(ops)
    _card(ops, prUrl="https://github.com/acme/shop/pull/3")
    await write_back(_ended(ops, pr=""))
    assert _jira_calls(ops)[0][1]["pr_url"] == "https://github.com/acme/shop/pull/3"


async def test_the_board_copy_in_the_build_workspace_is_read_and_both_written(ops):
    from shared_features.jira_write_back import write_back

    await _configure(ops)
    card = _card(ops, importSource="manual")
    copy = (
        ops["clone"]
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
        json.dumps({"importSource": "jira", "jiraIdentifier": "SHOP-1"}),
        encoding="utf-8",
    )
    await write_back(_ended(ops))
    assert [op for op, _ in _jira_calls(ops)] == ["link_pull_request"]
    assert _meta(copy)["jiraPrLinked"] == _PR
    assert _meta(card)["jiraPrLinked"] == _PR
    assert _meta(card)["importSource"] == "manual"


async def test_a_card_linked_to_an_issue_by_hand_is_written_back(ops):
    from shared_features.jira_write_back import write_back

    await _configure(ops, statusOnPr="31")
    card = _card(
        ops,
        importSource="manual",
        trackerLinks={"jira": {"title": "Login", "linkedAt": "2026-12-05T19:00:00Z"}},
    )
    await write_back(_ended(ops))
    assert [op for op, _ in _jira_calls(ops)] == ["link_pull_request", "move_issue"]
    assert (_meta(card)["jiraPrLinked"], _meta(card)["jiraMovedOnPr"]) == (_PR, "31")


async def test_a_card_that_names_no_issue_only_records_its_pr(ops):
    from shared_features.jira_write_back import write_back

    await _configure(ops, statusOnPr="31")
    card = _card(ops, importSource="manual")
    metadata = _meta(card)
    del metadata["jiraIdentifier"]
    (card / "task_metadata.json").write_text(json.dumps(metadata), encoding="utf-8")
    await write_back(_ended(ops))
    assert _jira_calls(ops) == []
    assert _meta(card)["prUrl"] == _PR
    assert "jiraPrLinked" not in _meta(card)


@pytest.mark.parametrize("key", ["SHOP 1", "../x", 7, None])
async def test_a_card_whose_key_is_not_an_issue_key_calls_nothing(ops, key):
    from shared_features.jira_write_back import write_back

    await _configure(ops, statusOnPr="31")
    _card(ops, jiraIdentifier=key)
    await write_back(_ended(ops))
    assert _jira_calls(ops) == []


async def test_without_configuration_or_token_nothing_is_called(ops):
    from shared_features.jira_write_back import write_back

    card = _card(ops)
    await write_back(_ended(ops))  # no Jira configuration
    assert _jira_calls(ops) == []
    assert _meta(card)["prUrl"] == _PR

    await _configure(ops, statusOnPr="31")
    await write_back(_ended(ops, user="u-eve"))  # Eve has no Jira token
    assert _jira_calls(ops) == []

    from server.db.engine import get_session_factory
    from server.db.models import ProjectJiraConfig

    async with get_session_factory()() as db:
        row = await db.get(ProjectJiraConfig, ops["ids"][0])
        row.site_url = "https://other.test"  # a host no longer allowed
        await db.commit()
    await write_back(_ended(ops))
    assert _jira_calls(ops) == []


async def test_an_operation_the_runner_lacks_is_skipped(server, monkeypatch):  # noqa: F811
    from runners.jira import connector_call
    from shared_features.jira_write_back import write_back

    # An older runner, without lot 4's operations.
    offered = tuple(
        op
        for op in connector_call.OPERATIONS
        if op not in {"link_pull_request", "move_issue"}
    )
    monkeypatch.setattr(connector_call, "OPERATIONS", offered)
    await _configure(server, statusOnPr="31")
    card = _card(server)
    await write_back(_ended(server))
    assert _jira_calls(server) == []
    assert "jiraPrLinked" not in _meta(card)


async def test_a_refused_call_is_logged_by_its_code_and_retried_next_time(ops, caplog):
    from shared_features.jira_write_back import write_back

    from src.connectors.jira.exceptions import JiraAPIError

    await _configure(ops, statusOnPr="31")
    card = _card(ops)
    ops["answers"]["move_issue"] = JiraAPIError("Secret summary of SHOP-1")
    with caplog.at_level(logging.WARNING):
        await write_back(_ended(ops))
    assert _meta(card)["jiraPrLinked"] == _PR
    assert "jiraMovedOnPr" not in _meta(card)
    assert "Secret summary" not in caplog.text
    assert "move_issue" in caplog.text

    ops["answers"]["move_issue"] = {}
    await write_back(_ended(ops))
    assert [op for op, _ in _jira_calls(ops)] == [
        "link_pull_request",
        "move_issue",
        "move_issue",
    ]
    assert _meta(card)["jiraMovedOnPr"] == "31"


async def test_a_strict_offline_project_calls_nothing(ops, monkeypatch):
    import offline_policy
    from shared_features.jira_write_back import write_back

    def refuse(root):
        raise ValueError("offline")

    monkeypatch.setattr(offline_policy, "guard_cloud_client", refuse)
    await _configure(ops, statusOnPr="31")
    card = _card(ops)
    await write_back(_ended(ops))
    assert _jira_calls(ops) == []
    assert _meta(card)["prUrl"] == _PR


async def test_a_missing_card_or_project_is_left_alone(ops):
    from server.services.run_manager import RunEnded
    from shared_features.jira_write_back import write_back

    await _configure(ops, statusOnPr="31")
    await write_back(_ended(ops, name="404-gone"))
    await write_back(RunEnded("no-project", "001-login", "pr", "succeeded", "u-ada"))
    (ops["clone"] / ".workpilot" / "specs").mkdir(parents=True)
    outside = ops["clone"].parent / "elsewhere"
    outside.mkdir()
    (ops["clone"] / ".workpilot" / "specs" / "001-login").symlink_to(outside)
    await write_back(_ended(ops))
    assert _jira_calls(ops) == []
    assert list(outside.iterdir()) == []


async def test_the_listener_only_takes_successful_pr_and_merge_runs(ops, monkeypatch):
    import asyncio

    from shared_features import jira_write_back

    seen: list[Any] = []

    async def record(event):
        seen.append((event.phase, event.status))

    monkeypatch.setattr(jira_write_back, "write_back", record)
    for event in (
        _ended(ops),
        _ended(ops, phase="merge"),
        _ended(ops, phase="build"),
        _ended(ops, status="failed"),
        _ended(ops, user=""),
    ):
        jira_write_back.on_run_ended(event)
    await asyncio.sleep(0)
    assert seen == [("pr", "succeeded"), ("merge", "succeeded")]


async def test_a_write_back_that_crashes_is_logged_by_its_kind(
    ops, monkeypatch, caplog
):
    import asyncio

    from shared_features import jira_write_back

    async def crash(event):
        raise RuntimeError("SHOP-1 secret")

    monkeypatch.setattr(jira_write_back, "write_back", crash)
    with caplog.at_level(logging.WARNING):
        jira_write_back.on_run_ended(_ended(ops))
        for _ in range(3):
            await asyncio.sleep(0)
    assert "RuntimeError" in caplog.text
    assert "SHOP-1 secret" not in caplog.text


def test_the_listener_is_installed():
    from server.services import run_manager
    from shared_features import jira_write_back

    assert jira_write_back.on_run_ended in run_manager._run_ended


# -- the PR's address, from the run -------------------------------------------


@pytest.mark.parametrize(
    ("content", "url"),
    [
        (json.dumps({"success": True, "pr_url": _PR}), _PR),
        (json.dumps({"pr_url": "http://x.test/pr/1"}), ""),
        (json.dumps({"pr_url": "https://x.test/a b"}), ""),
        (json.dumps({"pr_url": "https://x.test/\u0007"}), ""),
        (json.dumps({"pr_url": "https://x.test/" + "a" * 500}), ""),
        (json.dumps({"pr_url": None}), ""),
        (json.dumps(["https://x.test"]), ""),
        ("not json", ""),
        (None, ""),
    ],
)
def test_the_pr_address_is_an_https_url_the_run_wrote(tmp_path, content, url):
    from server.services.run_manager import PR_RESULT_FILE, created_pr_url

    if content is not None:
        (tmp_path / PR_RESULT_FILE).write_text(content, encoding="utf-8")
    assert created_pr_url(tmp_path) == url


def test_a_pr_run_names_its_result_file(tmp_path):
    from server.services.run_manager import PR_RESULT_FILE, build_command

    cmd = build_command("pr", "001-login", str(tmp_path), None, tmp_path)
    assert cmd[-2:] == ["--pr-result-file", str(tmp_path / PR_RESULT_FILE)]
    build = build_command("build", "001-login", str(tmp_path), None, tmp_path)
    assert "--pr-result-file" not in build


def test_listeners_are_added_once_and_removed():
    from server.services import run_manager

    def listener(event):
        return None

    run_manager.add_run_ended_listener(listener)
    run_manager.add_run_ended_listener(listener)
    assert run_manager._run_ended.count(listener) == 1
    run_manager.remove_run_ended_listener(listener)
    run_manager.remove_run_ended_listener(listener)
    assert listener not in run_manager._run_ended


async def test_a_linked_or_unreadable_metadata_file_is_never_followed(ops, tmp_path):
    from shared_features.jira_write_back import _mark, _metadata, write_back

    await _configure(ops, statusOnPr="31")
    card = _card(ops)
    outside = tmp_path / "outside.json"
    outside.write_text(json.dumps({"importSource": "jira"}), encoding="utf-8")
    (card / "task_metadata.json").unlink()
    (card / "task_metadata.json").symlink_to(outside)
    await write_back(_ended(ops))
    assert _jira_calls(ops) == []
    assert json.loads(outside.read_text(encoding="utf-8")) == {"importSource": "jira"}

    (card / "task_metadata.json").unlink()
    (card / "task_metadata.json").write_text("{not json", encoding="utf-8")
    assert _metadata(card) == {}
    (card / "task_metadata.json").write_text("[1]", encoding="utf-8")
    assert _metadata(card) == {}
    _mark([card], {"prUrl": _PR})
    assert _meta(card) == {"prUrl": _PR}


async def test_a_linked_specs_folder_is_never_followed(ops, tmp_path):
    from shared_features.jira_write_back import write_back

    await _configure(ops, statusOnPr="31")
    elsewhere = tmp_path / "specs"
    (elsewhere / "001-login").mkdir(parents=True)
    (ops["clone"] / ".workpilot").mkdir()
    (ops["clone"] / ".workpilot" / "specs").symlink_to(elsewhere)
    await write_back(_ended(ops))
    assert _jira_calls(ops) == []
    assert list((elsewhere / "001-login").iterdir()) == []


async def test_unreachable_tokens_skip_the_calls(ops, monkeypatch, caplog):
    from server.services.secrets import SecretsVaultError
    from shared_features import jira_write_back

    async def locked(*_a):
        raise SecretsVaultError("locked")

    await _configure(ops, statusOnPr="31")
    _card(ops)
    monkeypatch.setattr(jira_write_back, "get_user_secret", locked)
    with caplog.at_level(logging.WARNING):
        await jira_write_back.write_back(_ended(ops))
    assert _jira_calls(ops) == []
    assert "tokens unavailable" in caplog.text


async def test_nothing_done_and_no_pr_tells_the_board_nothing(ops, monkeypatch):
    from shared_features import jira_write_back

    told: list[Any] = []
    monkeypatch.setattr(jira_write_back, "emit_board_event", lambda *a: told.append(a))
    await _configure(ops, statusOnMerge="41")
    _card(ops)
    from src.connectors.jira.exceptions import JiraAPIError

    ops["answers"]["move_issue"] = JiraAPIError("refused")
    await jira_write_back.write_back(_ended(ops, phase="merge", pr=""))
    assert told == []
    ops["answers"]["move_issue"] = {}
    await jira_write_back.write_back(_ended(ops, phase="merge", pr=""))
    assert len(told) == 1


async def test_a_new_pr_or_a_new_status_runs_the_step_again(ops):
    """As on the desktop: a marker names what was done, not that it was."""
    from shared_features.jira_write_back import write_back

    await _configure(ops, statusOnPr="31")
    card = _card(ops, jiraPrLinked=_PR, jiraMovedOnPr="21")
    await write_back(_ended(ops))
    assert _jira_calls(ops) == [
        ("move_issue", {"issue_key": "SHOP-1", "status_id": "31"})
    ]
    other = "https://github.com/acme/shop/pull/8"
    await write_back(_ended(ops, pr=other))
    assert _jira_calls(ops)[-1][0] == "link_pull_request"
    assert (_meta(card)["jiraPrLinked"], _meta(card)["jiraMovedOnPr"]) == (other, "31")


async def test_an_issue_already_there_is_marked_and_not_moved_again(ops):
    from shared_features.jira_write_back import write_back

    await _configure(ops, statusOnMerge="41")
    card = _card(ops)
    ops["answers"]["move_issue"] = {
        "moved": False,
        "status": "Done",
        "reason": "already",
    }
    await write_back(_ended(ops, phase="merge", pr=""))
    await write_back(_ended(ops, phase="merge", pr=""))
    assert len(_jira_calls(ops)) == 1
    assert _meta(card)["jiraMovedOnMerge"] == "41"


async def test_the_runner_does_what_the_server_asks(server, monkeypatch):  # noqa: F811
    """Through the runner's real operations, down to the Jira connector."""
    from runners.jira import connector_call
    from shared_features.jira_write_back import write_back

    done: list[tuple[Any, ...]] = []

    class Connector:
        def add_remote_link(self, key: str, url: str, title: str) -> None:
            done.append(("link", key, url, title))

        def add_link_comment(self, key: str, text: str, url: str) -> None:
            done.append(("comment", key, url))

        def move_to_status(self, key: str, status_id: str) -> dict[str, Any]:
            done.append(("move", key, status_id))
            return {"moved": True, "status": "In review"}

    monkeypatch.setattr(connector_call, "call", _RUNNER_CALL)
    monkeypatch.setattr(
        connector_call,
        "_connector",
        lambda: (Connector(), "https://acme.atlassian.net"),
    )
    await _configure(server, statusOnPr="31", statusOnMerge="41")
    card = _card(server)
    await write_back(_ended(server))
    await write_back(_ended(server, phase="merge", pr=""))

    assert done == [
        ("link", "SHOP-1", _PR, _PR),
        ("comment", "SHOP-1", _PR),
        ("move", "SHOP-1", "31"),
        ("move", "SHOP-1", "41"),
    ]
    meta = _meta(card)
    assert (meta["jiraPrLinked"], meta["jiraMovedOnPr"], meta["jiraMovedOnMerge"]) == (
        _PR,
        "31",
        "41",
    )
