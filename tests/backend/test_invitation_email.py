"""The invitation email and the SMTP session that carries every email: the
link escaped in the HTML part, TLS implicit or by STARTTLS, a login only when
a user is set, a close that may fail, and a failed send that never logs the
link. The password reset email is in ``test_password_reset_email.py``.
"""

from __future__ import annotations

import dataclasses
import logging
import smtplib

import pytest
from server import config as server_config
from server.services import email

LINK = "https://wp.example.test/invite?token=tok-test-0000<&>"


@pytest.fixture(autouse=True)
def _settings(monkeypatch):
    for key in list(server_config.os.environ):
        if key.startswith("WORKPILOT_"):
            monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("WORKPILOT_JWT_SECRET", "x" * 48)
    server_config.reset_settings_cache()
    yield
    server_config.reset_settings_cache()


def _smtp(monkeypatch) -> None:
    monkeypatch.setenv("WORKPILOT_SMTP_HOST", "smtp.example.test")
    monkeypatch.setenv("WORKPILOT_SMTP_FROM", "WorkPilot <noreply@example.test>")
    server_config.reset_settings_cache()


def test_the_invitation_names_the_inviter_and_escapes_the_link() -> None:
    msg = email._build_invitation_message(
        server_config.get_settings(), "bob@example.test", LINK, "Ana <ops>", "admin"
    )

    assert msg["To"] == "bob@example.test"
    text = msg.get_body(preferencelist=("plain",)).get_content()
    page = msg.get_body(preferencelist=("html",)).get_content()
    assert "Ana <ops> vous invite" in text and LINK in text
    assert "Ana &lt;ops&gt;" in page
    assert "token=tok-test-0000&lt;&amp;&gt;" in page and "<&>" not in page


def test_an_invitation_without_an_inviter_comes_from_workpilot() -> None:
    msg = email._build_invitation_message(
        server_config.get_settings(), "bob@example.test", LINK, None, "member"
    )

    text = msg.get_body(preferencelist=("plain",)).get_content()
    assert text.startswith("WorkPilot vous invite") and "rôle : member" in text


async def test_an_invitation_without_smtp_is_an_email_error() -> None:
    with pytest.raises(email.EmailError, match="SMTP is not configured"):
        await email.send_invitation_email("bob@example.test", LINK, None, "member")


async def test_a_failed_invitation_never_logs_the_link(monkeypatch, caplog) -> None:
    _smtp(monkeypatch)

    def refuse(*_args) -> None:
        raise smtplib.SMTPException("relay refused")

    monkeypatch.setattr(email, "_send_sync", refuse)

    with pytest.raises(email.EmailError, match="relay refused"):
        await email.send_invitation_email("bob@example.test", LINK, None, "member")
    assert "bob@example.test" in caplog.text and "token=" not in caplog.text


async def test_a_sent_invitation_is_logged_by_address(monkeypatch, caplog) -> None:
    _smtp(monkeypatch)
    sent = []
    monkeypatch.setattr(email, "_send_sync", lambda _s, msg: sent.append(msg))

    with caplog.at_level(logging.INFO, logger=email.logger.name):
        await email.send_invitation_email("bob@example.test", LINK, "Ana", "member")

    assert [m["To"] for m in sent] == ["bob@example.test"]
    assert "invitation sent to bob@example.test" in caplog.text


# -- the SMTP session --------------------------------------------------------------------


class _Session:
    calls: list[tuple] = []

    def __init__(self, host, port, *, timeout, context=None) -> None:
        self.calls.append(("open", type(self).__name__, host, port, timeout))

    def ehlo(self) -> None:
        self.calls.append(("ehlo",))

    def starttls(self, *, context) -> None:
        self.calls.append(("starttls",))

    def login(self, user, password) -> None:
        self.calls.append(("login", user))

    def send_message(self, msg) -> None:
        self.calls.append(("send", msg["To"]))

    def quit(self) -> None:
        self.calls.append(("quit",))


class SMTP(_Session):
    pass


class SMTP_SSL(_Session):  # noqa: N801 - the name smtplib gives it
    pass


class _BrokenQuit(SMTP):
    def quit(self) -> None:
        raise smtplib.SMTPServerDisconnected("gone")


@pytest.fixture
def session(monkeypatch):
    _Session.calls = []
    monkeypatch.setattr(email.smtplib, "SMTP", SMTP)
    monkeypatch.setattr(email.smtplib, "SMTP_SSL", SMTP_SSL)
    return _Session.calls


def _settings_with(monkeypatch, **changes):
    _smtp(monkeypatch)
    return dataclasses.replace(server_config.get_settings(), **changes)


def _message():
    return email._build_invitation_message(
        server_config.get_settings(), "bob@example.test", LINK, None, "member"
    )


def test_starttls_then_login_on_a_plain_port(monkeypatch, session) -> None:
    settings = _settings_with(
        monkeypatch, smtp_use_tls=True, smtp_user="mailer", smtp_password="pw-test-0000"
    )

    email._send_sync(settings, _message())

    assert session == [
        ("open", "SMTP", "smtp.example.test", 587, email._SMTP_TIMEOUT_SECONDS),
        ("ehlo",),
        ("starttls",),
        ("ehlo",),
        ("login", "mailer"),
        ("send", "bob@example.test"),
        ("quit",),
    ]


def test_implicit_tls_skips_starttls_and_login(monkeypatch, session) -> None:
    settings = _settings_with(
        monkeypatch, smtp_use_ssl=True, smtp_use_tls=True, smtp_port=465
    )

    email._send_sync(settings, _message())

    assert session[0][:2] == ("open", "SMTP_SSL")
    assert ("starttls",) not in session and ("login", "") not in session
    assert session[-1] == ("quit",)


def test_a_close_that_fails_does_not_hide_the_send(monkeypatch, session) -> None:
    monkeypatch.setattr(email.smtplib, "SMTP", _BrokenQuit)
    settings = _settings_with(monkeypatch, smtp_use_tls=False)

    email._send_sync(settings, _message())

    assert session[-1] == ("send", "bob@example.test")
