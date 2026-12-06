"""The « Plan de vol » logo at the top of the server's HTML emails.

The logo travels in the message as an inline part named by its Content-ID:
no image is fetched from a remote host when the email is opened. The usage
report email is checked in ``tests/server_routes/test_usage_report_parts.py``.
"""

from __future__ import annotations

import re
from email.message import EmailMessage
from pathlib import Path

import pytest
from server import config as server_config
from server.services import email, email_brand

PNG_MAGIC = b"\x89PNG\r\n\x1a\n"


@pytest.fixture(autouse=True)
def _settings(monkeypatch):
    for key in list(server_config.os.environ):
        if key.startswith("WORKPILOT_"):
            monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("WORKPILOT_JWT_SECRET", "x" * 48)
    server_config.reset_settings_cache()
    yield
    server_config.reset_settings_cache()


def assert_branded(msg: EmailMessage) -> None:
    page = msg.get_body(preferencelist=("html",)).get_content()
    sources = re.findall(r'\bsrc\s*=\s*["\']([^"\']*)', page, flags=re.IGNORECASE)
    assert sources == [f"cid:{email_brand.LOGO_CID}"]
    assert 'alt="WorkPilot AI"' in page
    assert "url(" not in page and "<link" not in page
    images = [p for p in msg.walk() if p.get_content_type() == "image/png"]
    assert len(images) == 1
    logo = images[0]
    assert logo["Content-ID"] == f"<{email_brand.LOGO_CID}>"
    assert logo.get_content_disposition() == "inline"
    assert logo.get_content().startswith(PNG_MAGIC)
    related = next(p for p in msg.walk() if p.get_content_type() == "multipart/related")
    assert logo in related.get_payload()
    assert msg.get_body(preferencelist=("plain",)) is not None


def test_the_logo_is_the_fixed_file_shipped_with_the_server() -> None:
    assets = Path(email_brand.__file__).resolve().parent.parent / "assets"
    assert email_brand.LOGO_FILE == assets / "email-logo.png"
    assert email_brand.LOGO_FILE.read_bytes().startswith(PNG_MAGIC)


def test_the_invitation_shows_the_logo_without_a_remote_image() -> None:
    msg = email._build_invitation_message(
        server_config.get_settings(),
        "bob@example.test",
        "https://wp.example.test/invite?token=tok-test-0000",
        "Ana",
        "member",
    )
    assert_branded(msg)


def test_the_password_reset_shows_the_logo_without_a_remote_image() -> None:
    msg = email._build_password_reset_message(
        server_config.get_settings(),
        "alice@example.test",
        "https://wp.example.test/reset-password?token=abc",
        45,
    )
    assert_branded(msg)


def test_a_message_without_an_html_part_is_refused() -> None:
    msg = EmailMessage()
    msg.set_content("plain only")
    with pytest.raises(ValueError, match="no HTML part"):
        email_brand.attach_logo(msg)
