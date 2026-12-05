"""Local passwords at their edges: the breach check (only a hash prefix leaves,
a match refuses, an outage lets the password through), an address that is
not one, and a stored hash made with older parameters, renewed at sign-in.
"""

from __future__ import annotations

import io
import urllib.error

import pytest
from argon2 import PasswordHasher
from server import config as server_config
from server.auth import local
from server.db.models import IdentityProvider, UserIdentity
from sqlalchemy import select

PASSWORD = "pw-test-0000-long-enough"


@pytest.fixture(autouse=True)
def _settings(monkeypatch, tmp_path):
    for key in list(server_config.os.environ):
        if key.startswith("WORKPILOT_"):
            monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("WORKPILOT_SERVER_MODE", "1")
    monkeypatch.setenv("WORKPILOT_JWT_SECRET", "x" * 48)
    monkeypatch.setenv(
        "WORKPILOT_DATABASE_URL",
        "sqlite+aiosqlite:///" + str(tmp_path / "auth.sqlite3").replace("\\", "/"),
    )
    server_config.reset_settings_cache()
    yield
    server_config.reset_settings_cache()


async def _fresh_db():
    from server.db import engine as db_engine

    db_engine._engine = None
    db_engine._session_factory = None
    await db_engine.init_db()
    return db_engine.get_session_factory()()


#: The SHA-1 of PASSWORD, written out: the digest the breach service's range
#: API works with (its protocol, not a way to store a password).
DIGEST = "D7AA018FDA6834554FD90E79021E7797127C9CC6"  # pragma: allowlist secret


class _Answer(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *exc) -> None:
        self.close()


def _range_api(monkeypatch, body: str) -> list[str]:
    asked: list[str] = []

    def urlopen(request, timeout):
        asked.append(request.full_url)
        return _Answer(body.encode("utf-8"))

    monkeypatch.setattr(local.urllib.request, "urlopen", urlopen)
    return asked


def test_a_breached_password_is_found_from_its_hash_prefix(monkeypatch) -> None:
    asked = _range_api(monkeypatch, f"0000A:1\r\n{DIGEST[5:].lower()}:42\r\n")

    assert local._is_pwned(PASSWORD) is True
    (url,) = asked
    assert url.startswith("https://api.pwnedpasswords.com/range/")
    assert url.rsplit("/", 1)[1] == DIGEST[:5] and PASSWORD not in url


def test_a_password_absent_from_the_range_is_not_breached(monkeypatch) -> None:
    _range_api(monkeypatch, "0000A:1\r\n")

    assert local._is_pwned(PASSWORD) is False


def test_an_unreachable_breach_service_lets_the_password_through(
    monkeypatch, caplog
) -> None:
    def down(request, timeout):
        raise urllib.error.URLError("offline")

    monkeypatch.setattr(local.urllib.request, "urlopen", down)

    assert local._is_pwned(PASSWORD) is False
    assert "HIBP check skipped" in caplog.text and PASSWORD not in caplog.text


def test_a_breached_password_is_refused_when_the_check_is_on(monkeypatch) -> None:
    monkeypatch.setenv("WORKPILOT_PASSWORD_HIBP_CHECK", "1")
    server_config.reset_settings_cache()
    monkeypatch.setattr(local, "_is_pwned", lambda password: True)

    with pytest.raises(local.LocalAuthError, match="known data breach"):
        local._validate_password(PASSWORD)


@pytest.mark.parametrize("email", ["", "  ", "not-an-address"])
async def test_an_address_without_an_at_is_refused(email) -> None:
    async with await _fresh_db() as db:
        with pytest.raises(local.LocalAuthError, match="Invalid email address"):
            await local.create_local_user(db, email, PASSWORD, "P")


async def test_a_hash_with_older_parameters_is_renewed_at_sign_in() -> None:
    async with await _fresh_db() as db:
        user = await local.create_local_user(db, "old@example.test", PASSWORD, "P")
        identity = await db.scalar(
            select(UserIdentity).where(
                UserIdentity.user_id == user.id,
                UserIdentity.provider == IdentityProvider.LOCAL.value,
            )
        )
        old = PasswordHasher(time_cost=1, memory_cost=8192).hash(PASSWORD)
        identity.password_hash = old
        await db.commit()

        signed_in = await local.authenticate_local(db, "old@example.test", PASSWORD)

        await db.refresh(identity)
        assert signed_in.id == user.id
        assert identity.password_hash != old
        assert not local._hasher.check_needs_rehash(identity.password_hash)
        assert local.verify_password(identity.password_hash, PASSWORD)
