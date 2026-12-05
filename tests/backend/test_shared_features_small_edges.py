"""Server mode: the small helpers of the shared features, on their edges.

What the ledgers of a clone hold when a row says nothing, the category an
issue's labels give a card, the history a rule leaves behind, the runners'
flags, the forge a rule reads when it answers wrong, and the analyses'
reports when a runner prints nothing usable or the reports cannot be saved.
"""

from __future__ import annotations

import asyncio
import json
import os
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pytest
from fastapi import HTTPException
from shared_features import usage_ledger
from shared_features.usage_ledger import Usage

NOW = datetime(2026, 11, 3, 9, 0, tzinfo=UTC)
# Token-shaped values, not real tokens.
GITHUB_TOKEN = "ghp_" + "T" * 36  # pragma: allowlist secret
GITLAB_TOKEN = "glpat-" + "T" * 20  # pragma: allowlist secret


# --- what the agents spent -------------------------------------------------------------


def _ledger(clone: Path, usages: list) -> Path:
    path = clone / ".workpilot" / usage_ledger.LEDGER
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"usages": usages}), encoding="utf-8")
    return path


def test_a_ledger_row_without_a_readable_moment_is_dropped(tmp_path) -> None:
    good = {"timestamp": "2026-11-02T10:00:00", "cost": 1.5, "spec_id": "001-a"}
    _ledger(
        tmp_path,
        ["not a row", {"timestamp": "2" * 65}, {"timestamp": 12}, good],
    )
    (usage,) = usage_ledger.read_ledgers(tmp_path).usages
    # A moment written without a zone is UTC.
    assert usage.at == datetime(2026, 11, 2, 10, tzinfo=UTC)
    assert (usage.provider, usage.cost) == ("unknown", 1.5)


def test_a_ledger_stops_at_its_most_rows(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(usage_ledger, "MAX_USAGES", 2)
    row = {"timestamp": "2026-11-02T10:00:00+00:00"}
    _ledger(tmp_path, [row, row, row])
    assert len(usage_ledger.read_ledgers(tmp_path).usages) == 2


def test_a_ledger_that_cannot_be_read_is_nothing(tmp_path, monkeypatch) -> None:
    path = _ledger(tmp_path, [])

    def refused(_fd):
        raise OSError("gone")

    root = tmp_path.resolve()
    # Only for the read: the test runner itself measures files too.
    with monkeypatch.context() as patched:
        patched.setattr(os, "fstat", refused)
        result = usage_ledger.read_json(path, root, 1000)
    assert result == (None, 0)


def test_a_ledger_that_grew_past_its_limit_since_it_was_measured(
    tmp_path, monkeypatch
) -> None:
    """The size is checked on the open file, then the read is bounded again:
    a file that grows between the two is not read past its limit."""
    path = _ledger(tmp_path, [{"timestamp": "2026-11-02T10:00:00"}] * 5)
    real = os.fstat

    def small(fd):
        info = real(fd)
        return os.stat_result((info.st_mode, *info[1:6], 10, *info[7:]))

    root = tmp_path.resolve()
    with monkeypatch.context() as patched:
        patched.setattr(os, "fstat", small)
        result = usage_ledger.read_json(path, root, 10)
    assert result == (None, 11)


def test_a_run_with_no_spend_in_its_time_has_none() -> None:
    usage = Usage("001-a", "claude", "m", "coding", 10, 5, 0.1, NOW)
    later = NOW + timedelta(hours=1)
    assert usage_ledger.spent_during([usage], later, later + timedelta(hours=1)) is None


# --- the card a rule makes -------------------------------------------------------------


@pytest.mark.parametrize(
    ("labels", "category"),
    [
        (["CI"], "infrastructure"),
        (["needs cd"], "infrastructure"),
        (["acid"], "feature"),
    ],
)
def test_ci_and_cd_are_infrastructure_only_as_words(labels, category) -> None:
    from shared_features.automations.cards import category_from_labels

    assert category_from_labels(labels) == category


def test_only_card_directories_with_their_metadata_are_issue_cards(tmp_path) -> None:
    from board_mcp.server import SPECS
    from shared_features.automations.cards import issues_on_board

    assert issues_on_board(tmp_path, "github") == set()
    specs = tmp_path / SPECS
    for name, metadata in (
        ("001-crash", '{"githubIssueNumber": 7}'),
        ("002-broken", "{not json"),
        ("003-list", "[7]"),
        ("004-flag", '{"githubIssueNumber": true}'),
        ("notes", '{"githubIssueNumber": 9}'),
    ):
        (specs / name).mkdir(parents=True)
        (specs / name / "task_metadata.json").write_text(metadata, encoding="utf-8")
    (specs / "005-file").write_text("", encoding="utf-8")
    assert issues_on_board(tmp_path, "github") == {7}
    assert issues_on_board(tmp_path, "gitlab") == set()


# --- a rule's history ----------------------------------------------------------------


def test_the_oldest_seen_events_go_first(monkeypatch) -> None:
    from shared_features.automations import store

    monkeypatch.setattr(store, "MAX_SEEN", 2)
    ledger = store.empty_ledger()
    ledger["seen"] = {
        "b": {"at": "2026-11-02"},
        "a": {"at": "2026-11-01"},
        "c": {"at": "2026-11-03"},
    }
    assert list(store.trim_ledger(ledger)["seen"]) == ["b", "c"]


def test_a_rule_deleted_during_a_pass_takes_its_history() -> None:
    from shared_features.automations import store

    ledger = store.empty_ledger()
    ledger["seen"] = {"k1": {"ruleId": "r-kept"}, "k2": {"ruleId": "r-gone"}}
    ledger["created"] = {"r-kept": {}, "r-gone": {}}
    ledger["statuses"] = {"r-gone": {"lastError": "x"}}
    store.keep_rules(ledger, {"r-kept"})
    assert list(ledger["seen"]) == ["k1"]
    assert (ledger["created"], ledger["statuses"]) == ({"r-kept": {}}, {})


# --- the runners' flags --------------------------------------------------------------


def test_a_refresh_is_passed_to_the_runners() -> None:
    from shared_features.registry import (
        IdeationOptions,
        RoadmapOptions,
        _ideation_args,
        _roadmap_args,
    )

    assert _roadmap_args(RoadmapOptions(refresh_competitor_analysis=True)) == [
        "--refresh-competitor-analysis"
    ]
    assert _ideation_args(IdeationOptions(refresh=True)) == ["--refresh"]


def test_a_moment_the_database_does_not_have_stays_none() -> None:
    from shared_features.workspace import _aware

    assert _aware(None) is None
    assert _aware(datetime(2026, 11, 3)).tzinfo is UTC


# --- the forge a rule reads ------------------------------------------------------------


def _forge_answering(monkeypatch, answer):
    from shared_features.automations import forge_api

    async def send(method, url, headers, params=None):
        if isinstance(answer, Exception):
            raise answer
        return answer

    monkeypatch.setattr(forge_api, "send", send)
    return forge_api


def test_a_forge_that_cannot_be_reached_fails_the_source(monkeypatch) -> None:
    from shared_features.automations.sources import SourceError

    forge_api = _forge_answering(
        monkeypatch, HTTPException(status_code=502, detail="Forge unreachable")
    )
    api = forge_api.github_api("acme/shop", GITHUB_TOKEN)
    with pytest.raises(SourceError, match="GitHub: Forge unreachable") as error:
        asyncio.run(api.get("/issues"))
    assert GITHUB_TOKEN not in str(error.value)


@pytest.mark.parametrize("body", [{"name": "Ada"}, {"username": ""}, ["ada"]])
def test_a_forge_that_does_not_say_whose_token_it_is(monkeypatch, body) -> None:
    from shared_features.automations.sources import SourceError

    forge_api = _forge_answering(monkeypatch, {"status": 200, "body": body})
    api = forge_api.gitlab_api("git.acme.test", "team/lab", GITLAB_TOKEN)
    with pytest.raises(SourceError, match="GitLab did not say whose token"):
        asyncio.run(api.me())


def test_a_forge_login_is_lowercased(monkeypatch) -> None:
    forge_api = _forge_answering(
        monkeypatch, {"status": 200, "body": {"username": "Ada"}}
    )
    api = forge_api.gitlab_api("git.acme.test", "team/lab", GITLAB_TOKEN)
    assert asyncio.run(api.me()) == "ada"
    assert api.root.endswith("/projects/team%2Flab")


# --- one call of a forge's API ---------------------------------------------------------


def _send_through(monkeypatch, handler):
    from shared_features import forge

    real = httpx.AsyncClient
    monkeypatch.setattr(
        forge.httpx,
        "AsyncClient",
        lambda **kwargs: real(transport=httpx.MockTransport(handler), **kwargs),
    )
    return forge


def test_a_forge_that_cannot_be_reached_is_a_bad_gateway(monkeypatch) -> None:
    def down(request):
        raise httpx.ConnectError("refused", request=request)

    forge = _send_through(monkeypatch, down)
    with pytest.raises(HTTPException) as error:
        asyncio.run(forge.send("GET", "https://api.github.com/user", {}))
    assert (error.value.status_code, error.value.detail) == (502, "Forge unreachable")


def test_a_forge_answer_too_large_is_refused(monkeypatch) -> None:
    from shared_features import forge

    monkeypatch.setattr(forge, "MAX_ANSWER", 10)
    _send_through(monkeypatch, lambda request: httpx.Response(200, text="x" * 11))
    with pytest.raises(HTTPException) as error:
        asyncio.run(forge.send("GET", "https://api.github.com/user", {}))
    assert error.value.status_code == 502


def test_a_forge_answer_that_is_not_json_has_no_body(monkeypatch) -> None:
    forge = _send_through(
        monkeypatch,
        lambda request: httpx.Response(200, text="<html>", headers={"X-Total": "4"}),
    )
    answer = asyncio.run(forge.send("GET", "https://api.github.com/user", {}))
    assert answer == {"status": 200, "total": 4, "body": None}


# --- the analyses' reports ------------------------------------------------------------


def test_a_runner_that_prints_no_report_has_none() -> None:
    from shared_features.analyses import analysis_named, last_report

    debt = analysis_named("tech-debt")
    assert last_report(debt, ["Scanning…", "[1, 2]", "{not json"]) is None
    assert last_report(debt, ['{"result": {"score": 3}}', "done"]) == {"score": 3}


def test_a_report_that_cannot_be_saved_leaves_the_last_one(tmp_path) -> None:
    from shared_features.analyses import REPORT_DIR, _save_report, analysis_named

    # The reports' directory is a file: nothing can be written under it.
    (tmp_path / REPORT_DIR).parent.mkdir(parents=True)
    (tmp_path / REPORT_DIR).write_text("", encoding="utf-8")
    asyncio.run(
        _save_report(
            analysis_named("tech-debt"),
            tmp_path,
            "u-1",
            "succeeded",
            ['{"result": {"score": 3}}'],
        )
    )
    assert (tmp_path / REPORT_DIR).read_text(encoding="utf-8") == ""


# --- a feature's files --------------------------------------------------------------


def test_a_feature_file_that_is_not_text_is_not_served(tmp_path) -> None:
    from shared_features.api import read_file

    (tmp_path / "roadmap.json").write_bytes(b"\xff\xfe{}")
    assert read_file(tmp_path, "roadmap.json", 1000) is None


def test_a_feature_file_is_never_written_outside_its_directory(tmp_path) -> None:
    from shared_features.api import write_json_file

    directory = tmp_path / "roadmap"
    with pytest.raises(HTTPException) as refused:
        write_json_file(directory, "../escaped.json", "{}")
    assert refused.value.status_code == 409
    assert not (tmp_path / "escaped.json").exists()


def test_a_token_vault_that_cannot_open_is_unavailable_not_missing(
    monkeypatch,
) -> None:
    from server.authz.principal import Principal
    from server.services.secrets import SecretsVaultError
    from shared_features import forge

    async def locked(*_args):
        raise SecretsVaultError("no master key")

    monkeypatch.setattr(forge, "get_user_secret", locked)
    principal = Principal(id="u-1", email="u-1@x.test", permissions=frozenset())
    with pytest.raises(HTTPException) as error:
        asyncio.run(forge.user_token(None, principal, "github_token", "GitHub"))
    assert (error.value.status_code, error.value.detail) == (503, "Tokens unavailable")
