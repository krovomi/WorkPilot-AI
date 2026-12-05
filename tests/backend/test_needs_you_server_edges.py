"""'Needs you' from the server at its edges: settings or secrets that cannot be
read, a channel the server does not know, an ntfy token of the wrong shape, a
vault that refuses to encrypt, a plan check that breaks, a run whose end is
for nobody, and the URL, address and answer shapes the senders refuse. The
main paths are in ``test_needs_you_server.py``.
"""

from __future__ import annotations

import asyncio
import logging
import socket
from pathlib import Path

import httpx
import pytest
from server import config as server_config
from server.db.models import NeedsYouChannel, NeedsYouPreference
from server.services import needs_you
from server.services import needs_you_send as channels
from server.services.secrets import SecretsVaultError

from tests.backend.test_needs_you_server import (  # noqa: F401 - fixture
    _BOT,
    _PUBLIC,
    _TOPIC,
    _channel_row,
    _clean_settings,
    _fresh_db,
    _user,
)


def _unreadable(user_id: str = "u", channel: str = "telegram") -> NeedsYouChannel:
    return NeedsYouChannel(
        user_id=user_id,
        channel=channel,
        enabled=True,
        encrypted_secrets="not-a-vault-token",
        settings='{"chat_id": "42"}',
    )


# -- what a run's end is for -------------------------------------------------------------


def test_a_plan_check_that_breaks_calls_nobody(tmp_path) -> None:
    card = tmp_path / ".workpilot" / "specs" / "001-x"
    card.mkdir(parents=True)
    (card / "spec.md").write_text("# Spec\n", encoding="utf-8")

    def broken(directory: Path) -> bool:
        raise OSError("plan unreadable")

    needs_you.set_approval_check(broken)

    assert needs_you.classify("spec", "succeeded", str(tmp_path), "001-x") is None


# -- a person's settings -----------------------------------------------------------------


@pytest.mark.parametrize("settings", ["{", "[1]"])
def test_settings_that_are_not_a_table_are_empty(settings) -> None:
    row = NeedsYouChannel(user_id="u", channel="ntfy", settings=settings)

    assert needs_you._settings_of(row) == {}


def test_secrets_that_cannot_be_read_are_shown_masked() -> None:
    shown = needs_you._shown("telegram", _unreadable())

    assert shown["readable"] is False
    assert shown["bot_token"] == needs_you.MASK
    assert shown["chat_id"] == "42"


async def test_unreadable_muted_moments_mute_nothing() -> None:
    async with await _fresh_db() as db:
        me = await _user(db, "muted@example.com")
        db.add(NeedsYouPreference(user_id=me.id, muted_events="{", locale="xx"))
        await db.commit()

        assert await needs_you._preferences(db, me.id) == (set(), "en")


async def test_a_channel_the_server_does_not_know_is_refused() -> None:
    async with await _fresh_db() as db:
        me = await _user(db, "sms@example.com")

        with pytest.raises(channels.ChannelRejected) as refused:
            await needs_you.save_channel(db, me.id, "sms", {})

    assert refused.value.reason == "url"


async def test_unreadable_stored_secrets_are_replaced() -> None:
    async with await _fresh_db() as db:
        me = await _user(db, "replace@example.com")
        db.add(_unreadable(me.id))
        await db.commit()

        await needs_you.save_channel(
            db, me.id, "telegram", {"bot_token": _BOT, "chat_id": "7"}
        )

        row = await _channel_row(db, me.id, "telegram")
        assert needs_you._secrets_of(row) == {"bot_token": _BOT}


async def test_an_ntfy_token_of_the_wrong_shape_is_refused() -> None:
    async with await _fresh_db() as db:
        me = await _user(db, "token@example.com")

        with pytest.raises(channels.ChannelRejected) as refused:
            await needs_you.save_channel(
                db, me.id, "ntfy", {"topic": _TOPIC, "access_token": "has space"}
            )

    assert refused.value.reason == "access_token"


async def test_a_vault_that_refuses_to_encrypt_stores_nothing(monkeypatch) -> None:
    def refuse(value: str) -> str:
        raise SecretsVaultError("vault refused")

    monkeypatch.setattr(needs_you, "encrypt_value", refuse)

    async with await _fresh_db() as db:
        me = await _user(db, "vault@example.com")

        with pytest.raises(needs_you.VaultUnavailable):
            await needs_you.save_channel(
                db, me.id, "telegram", {"bot_token": _BOT, "chat_id": "7"}
            )

        assert await _channel_row(db, me.id, "telegram") is None


# -- sending -----------------------------------------------------------------------------


async def test_a_channel_whose_secrets_cannot_be_read_is_blocked(caplog) -> None:
    with caplog.at_level(logging.WARNING, logger=needs_you.logger.name):
        results = await needs_you._send_all(
            [_unreadable()], channels.Message("t", "b"), resolver=_PUBLIC
        )

    assert results == {"telegram": "blocked"}
    assert "unreadable settings" in caplog.text


async def test_a_run_for_someone_without_channels_sends_nothing(monkeypatch) -> None:
    sent = []
    monkeypatch.setattr(needs_you, "_send_all", lambda *a: sent.append(a))

    async with await _fresh_db() as db:
        me = await _user(db, "quiet@example.com")

    await needs_you._notify("p-1", "001-x", "build", "succeeded", me.id)

    assert sent == []


async def test_a_run_end_that_is_for_nobody_sends_nothing(monkeypatch) -> None:
    sent = []
    monkeypatch.setattr(needs_you, "_send_all", lambda *a: sent.append(a))

    async with await _fresh_db() as db:
        me = await _user(db, "busy@example.com")
        await needs_you.save_channel(
            db, me.id, "telegram", {"bot_token": _BOT, "chat_id": "7"}
        )

    await needs_you._notify("p-1", "001-x", "verify", "succeeded", me.id)

    assert sent == []


# -- what the senders refuse -------------------------------------------------------------


@pytest.mark.parametrize(
    "url", ["https://ntfy.example.com:port/", "https://ntfy.exa mple.com/"]
)
def test_a_url_that_does_not_parse_is_refused(url) -> None:
    with pytest.raises(channels.ChannelRejected) as refused:
        channels.validate_ntfy(url, _TOPIC)

    assert refused.value.reason == "url"


def test_a_name_is_not_a_public_address() -> None:
    assert not channels._public("ntfy.example.com")


def test_an_ipv4_mapped_address_is_judged_as_ipv4() -> None:
    assert channels._public("::ffff:93.184.216.34")
    assert not channels._public("::ffff:10.0.0.1")


async def test_the_system_resolver_lists_every_address(monkeypatch) -> None:
    loop = asyncio.get_running_loop()
    seen = []

    async def getaddrinfo(host, port, *, type):
        seen.append((host, port, type))
        return [
            (socket.AF_INET, type, 6, "", ("93.184.216.34", 443)),
            (socket.AF_INET6, type, 6, "", ("2606:2800:220:1::1", 443, 0, 0)),
        ]

    monkeypatch.setattr(loop, "getaddrinfo", getaddrinfo)

    addresses = await channels.system_resolver("example.com")

    assert addresses == ["93.184.216.34", "2606:2800:220:1::1"]
    assert seen == [("example.com", 443, socket.SOCK_STREAM)]


async def _unresolvable(host: str) -> list[str]:
    raise OSError("no such host")


async def _nothing(host: str) -> list[str]:
    return []


@pytest.mark.parametrize("resolver", [_unresolvable, _nothing])
async def test_a_host_without_an_address_is_unresolvable(resolver) -> None:
    with pytest.raises(channels.ChannelRejected) as refused:
        await channels._pinned("ntfy.example.com", resolver)

    assert refused.value.reason == "unresolvable"


@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(500),
        httpx.Response(200, content=b"not json"),
    ],
)
async def test_telegram_that_does_not_say_ok_has_not_sent(response) -> None:
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda request: response)
    ) as client:
        sent = await channels.send_telegram(
            client, _BOT, "7", channels.Message("t", "b"), _PUBLIC
        )

    assert sent is False


async def test_a_channel_the_sender_does_not_know_is_blocked() -> None:
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda request: httpx.Response(200))
    ) as client:
        result = await channels.deliver(
            "sms", {}, {}, channels.Message("t", "b"), client=client
        )

    assert result == "blocked"


def test_a_run_ending_outside_an_event_loop_is_not_told(monkeypatch) -> None:
    monkeypatch.setenv("WORKPILOT_NEEDS_YOU_ENABLED", "1")
    server_config.reset_settings_cache()

    needs_you.notify_needs_you("p-1", "001-x", "build", "succeeded", "u-1")

    assert not needs_you._background
