"""Server automations: what a pass does when the project, a token or the board
says no.

`test_server_automations.py` drives whole passes; here each step of a pass on
the server (`automations/live.py`) meets what can stop it: an owner who is
gone, a strict offline project, a repository on no forge, a token vault that
cannot open, a Sentry that fails, a board busy numbering another card, and a
card the board no longer shows.
"""

from __future__ import annotations

import json
from datetime import UTC, datetime

import pytest
from fastapi import HTTPException

from tests.backend.test_server_automations import (  # noqa: F401 - fixture
    _db,
    world,
)

NOW = datetime(2026, 11, 3, 9, 0, tzinfo=UTC)
# A token-shaped value, not a real token.
SENTRY_TOKEN = "sntrys_" + "S" * 40  # pragma: allowlist secret
RULE = {"id": "r-000000000001", "name": "Bugs", "trigger": {"type": "issue_labeled"}}


async def _deps(world, db, project="shop"):
    from server.db.models import Project
    from shared_features.automations.live import ServerDeps

    row = await db.get(Project, world["ids"][project])
    return ServerDeps(db, row, {RULE["id"]: "u-ada"}, NOW)


async def test_a_rule_with_no_owner_has_no_authority(world):
    from shared_features.automations.live import owner_principal

    async with _db() as db:
        deps = await _deps(world, db)
        assert await owner_principal(db, None, deps.project) is None
        assert await owner_principal(db, "u-gone", deps.project) is None


async def test_a_strict_offline_project_reads_no_forge(world):
    from shared_features.automations.sources import SourceError

    policy = world["clones"]["shop"] / ".workpilot" / "offline-mode.json"
    policy.write_text(json.dumps({"airgapStrict": True}), encoding="utf-8")
    async with _db() as db:
        deps = await _deps(world, db)
        with pytest.raises(SourceError) as error:
            await deps.read_source(RULE, {"seen": {}})
    assert error.value.reason == "source_failed"
    assert world["forge"].sent == []


async def test_a_project_on_no_forge_says_so(world):
    from shared_features.automations.sources import SourceError

    async with _db() as db:
        deps = await _deps(world, db)
        deps.project.repo_url = "https://code.example.test/acme/shop.git"
        with pytest.raises(SourceError) as error:
            await deps.read_source(RULE, {"seen": {}})
    assert error.value.reason == "forge_not_connected"


@pytest.mark.parametrize(
    "trigger",
    [
        {"type": "issue_labeled"},
        {"type": "prod_incident", "org": "acme", "project": "shop-api"},
    ],
)
async def test_a_token_vault_that_cannot_open_fails_the_source(
    world, monkeypatch, trigger
):
    from server.services.secrets import SecretsVaultError
    from shared_features.automations import live
    from shared_features.automations.sources import SourceError

    async def locked(*_args):
        raise SecretsVaultError("no master key")

    monkeypatch.setattr(live, "get_user_secret", locked)
    async with _db() as db:
        deps = await _deps(world, db)
        with pytest.raises(SourceError) as error:
            await deps.read_source({**RULE, "trigger": trigger}, {"seen": {}})
    assert (error.value.reason, str(error.value)) == (
        "source_failed",
        "Tokens unavailable",
    )


async def test_a_sentry_that_fails_or_answers_an_error(world, monkeypatch):
    from regression_guardian.feed import FeedError
    from server.services.secrets import set_user_secret
    from shared_features import forge

    answers: list = [
        HTTPException(status_code=502, detail="Forge unreachable"),
        {"status": 500, "body": None},
        {"status": 200, "body": [{"id": "1"}]},
    ]

    async def send(method, url, headers, params=None):
        answer = answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    monkeypatch.setattr(forge, "send", send)
    async with _db() as db:
        await set_user_secret(db, "u-ada", "sentry_token", SENTRY_TOKEN)
        deps = await _deps(world, db)
        get = await deps._sentry("u-ada", "sentry.io")
        with pytest.raises(FeedError, match="Sentry: Forge unreachable"):
            await get("https://sentry.io/api/0/x/", None)
        with pytest.raises(FeedError, match="Sentry answered 500"):
            await get("https://sentry.io/api/0/x/", None)
        assert await get("https://sentry.io/api/0/x/", None) == [{"id": "1"}]


async def test_a_board_busy_numbering_another_card_is_tried_next_pass(
    world, monkeypatch
):
    from core.workspace.models import SpecNumberLockError
    from shared_features.automations import cards
    from shared_features.automations.sources import Event, SourceError

    def busy(*_args):
        raise SpecNumberLockError("locked")

    monkeypatch.setattr(cards, "write_automation_card", busy)
    event = Event("github-issue:acme/shop#7", "#7", "Crash", "text")
    async with _db() as db:
        deps = await _deps(world, db)
        with pytest.raises(SourceError) as error:
            await deps.create_card(RULE, event)
    assert error.value.reason == "card_failed"


async def test_a_card_the_board_does_not_list_is_neither_started_nor_open(world):
    from shared_features.automations.sources import SourceError

    specs = world["clones"]["shop"] / ".workpilot" / "specs"
    done = specs / "001-shipped"
    done.mkdir()
    (done / "implementation_plan.json").write_text(
        json.dumps({"status": "done"}), encoding="utf-8"
    )
    async with _db() as db:
        deps = await _deps(world, db)
        with pytest.raises(SourceError) as error:
            await deps.start_card(RULE, "002-never")
        assert error.value.reason == "not_started"
        assert deps.is_card_open("002-never") is False
        assert deps.is_card_open("001-shipped") is False
