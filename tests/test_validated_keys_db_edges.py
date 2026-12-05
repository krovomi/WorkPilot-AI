"""The validated-keys store in the cases `test_validated_keys_db.py` skips.

An encryption key set on a machine without `cryptography`, a database file
whose permissions cannot be tightened, a v2 hash whose salt is not hex, and
validation dates that are missing or carry no time zone.
"""

from __future__ import annotations

import logging
import sys
from datetime import UTC, datetime, timedelta

import pytest
import validated_keys_db
from foundation.platform import is_windows

KEY = "sk-test-1"  # pragma: allowlist secret
FERNET_KEY = "any-key"  # pragma: allowlist secret


@pytest.fixture(autouse=True)
def _isolate_db(tmp_path, monkeypatch):
    monkeypatch.setattr(validated_keys_db, "DB_PATH", str(tmp_path / "keys.db"))
    validated_keys_db._reset_fernet_for_tests()
    yield
    validated_keys_db._reset_fernet_for_tests()


def test_a_key_without_cryptography_stores_in_clear(monkeypatch, caplog) -> None:
    monkeypatch.setenv("VALIDATED_KEYS_FERNET_KEY", FERNET_KEY)
    monkeypatch.setitem(sys.modules, "cryptography.fernet", None)
    with caplog.at_level(logging.WARNING):
        assert validated_keys_db._get_fernet() is None
    assert "`cryptography` is not installed" in caplog.text


@pytest.mark.skipif(is_windows(), reason="the database is chmod'ed on POSIX only")
def test_permissions_that_cannot_be_tightened_do_not_stop_a_write(monkeypatch):
    def refuse(_path, _mode):
        raise PermissionError("read-only file system")

    monkeypatch.setattr(validated_keys_db.os, "chmod", refuse)
    validated_keys_db.set_validated("openai", KEY, True)
    assert validated_keys_db.is_validated("openai", KEY)


def test_a_v2_hash_whose_salt_is_not_hex_never_matches() -> None:
    assert validated_keys_db._verify("v2$not-hex$digest", KEY) is False


def test_a_missing_date_is_expired_and_a_naive_one_is_utc() -> None:
    cutoff = datetime.now(UTC) - timedelta(days=1)
    assert validated_keys_db._within_ttl(None, cutoff) is False
    naive = datetime.now(UTC).replace(tzinfo=None).isoformat()
    assert validated_keys_db._within_ttl(naive, cutoff) is True
