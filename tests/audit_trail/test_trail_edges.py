"""Audit trail edges: blank and broken lines, fsync refusals, a broken chain link, no cipher."""

from __future__ import annotations

import builtins
import json

import pytest
from audit_trail import AuditTrail
from audit_trail import trail as trail_module
from audit_trail.encryption import (
    FERNET_ENV_VAR,
    maybe_encrypt_line,
    reset_cipher_cache,
)
from audit_trail.trail import AuditEventKind

KIND = list(AuditEventKind)[0]


def _trail(tmp_path, n: int = 2) -> AuditTrail:
    trail = AuditTrail(tmp_path)
    for i in range(n):
        trail.append(KIND, "agent", f"c{i}", f"event {i}")
    return trail


def test_blank_lines_are_skipped_and_a_broken_line_stops_the_load(tmp_path):
    trail = _trail(tmp_path)
    text = trail.path.read_text(encoding="utf-8")
    trail.path.write_text("\n" + text + "{broken\n", encoding="utf-8")
    assert AuditTrail(tmp_path).length() == 2


def test_a_file_system_without_fsync_still_writes(tmp_path, monkeypatch):
    def no_fsync(fd):
        raise OSError("not supported")

    monkeypatch.setattr(trail_module.os, "fsync", no_fsync)
    assert _trail(tmp_path, 1).length() == 1
    assert AuditTrail(tmp_path).length() == 1


def test_events_after_until_are_filtered_out(tmp_path):
    trail = _trail(tmp_path)
    first = trail.all()[0]
    assert [e.sequence for e in trail.filter(until=first.timestamp)] == [first.sequence]


def test_a_rewired_chain_link_is_reported(tmp_path):
    trail = _trail(tmp_path)
    lines = trail.path.read_text(encoding="utf-8").splitlines()
    second = json.loads(lines[1])
    second["prev_hash"] = "0" * 64
    lines[1] = json.dumps(second)
    trail.path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    report = AuditTrail(tmp_path).verify()
    assert not report.is_intact and "prev_hash mismatch" in report.breakage_reason


def test_a_key_without_the_cryptography_package_stays_in_cleartext(monkeypatch):
    monkeypatch.setenv(FERNET_ENV_VAR, "some-key")
    reset_cipher_cache()
    real_import = builtins.__import__

    def without_cryptography(name, *args, **kwargs):
        if name.startswith("cryptography"):
            raise ImportError(name)
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", without_cryptography)
    try:
        assert maybe_encrypt_line("{}") == "{}"
    finally:
        reset_cipher_cache()


@pytest.fixture(autouse=True)
def _no_key(monkeypatch):
    monkeypatch.delenv(FERNET_ENV_VAR, raising=False)
    reset_cipher_cache()
