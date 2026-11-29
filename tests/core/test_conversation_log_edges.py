"""The conversation log on its edges: blank and half-written lines, files that
cannot be read or moved, entries from a newer schema."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from core import conversation_log as log
from core.agent_clients.base import ContentBlockType, MessageRole


def _write(path: Path, *lines: str) -> Path:
    path.write_text("".join(f"{line}\n" for line in lines), encoding="utf-8")
    return path


def _entry(**fields) -> str:
    return json.dumps({"role": "assistant", "content": [], **fields})


def test_a_legacy_log_with_blank_lines_is_split(tmp_path):
    _write(
        tmp_path / log.CONVERSATION_LOG_FILENAME,
        "",
        _entry(provider="p", model="m"),
        "{half",
    )
    log.migrate_legacy_log(tmp_path)
    assert len(log.read_log(tmp_path, "p", "m")) == 1
    assert (tmp_path / f"{log.CONVERSATION_LOG_FILENAME}.migrated").exists()


def test_a_legacy_log_that_cannot_be_moved_is_left_alone(tmp_path, monkeypatch):
    legacy = _write(tmp_path / log.CONVERSATION_LOG_FILENAME, _entry())

    def locked(self, _target):
        raise PermissionError("in use")

    monkeypatch.setattr(Path, "rename", locked)
    log.migrate_legacy_log(tmp_path)
    assert legacy.exists()


def test_without_a_model_the_legacy_file_is_read(tmp_path):
    _write(tmp_path / log.CONVERSATION_LOG_FILENAME, "", _entry(), "{half")
    assert len(log.read_log(tmp_path)) == 1


def test_an_unreadable_log_reads_as_empty(tmp_path, monkeypatch):
    path = _write(tmp_path / "conversation.x.jsonl", _entry())

    def locked(self, *_a, **_k):
        raise PermissionError("locked")

    monkeypatch.setattr(Path, "open", locked)
    assert log._read_log_file(path) == []


def test_a_new_model_inherits_the_phase_even_if_its_log_cannot_be_written(
    tmp_path, monkeypatch
):
    source = log.conversation_log_path(tmp_path, "claude", "old")
    _write(source, _entry(phase="coding"), _entry(phase="planning"))
    target = log.conversation_log_path(tmp_path, "copilot", "new")
    real_open = Path.open

    def guarded(self, mode="r", *args, **kwargs):
        if self == target and "a" in mode:
            raise PermissionError("read-only folder")
        return real_open(self, mode, *args, **kwargs)

    monkeypatch.setattr(Path, "open", guarded)
    inherited = log.read_log_for_phase_resume(tmp_path, "copilot", "new", "coding")
    assert [e["phase"] for e in inherited] == ["coding"]
    assert not target.exists()


def test_an_entry_from_a_newer_schema_is_kept_as_text():
    message = log.deserialize_message(
        {
            "role": "narrator",
            "content": [{"type": "hologram", "text": "x"}, {"text": "no type"}],
        }
    )
    assert message.role is MessageRole.ASSISTANT
    assert [b.type for b in message.content] == [ContentBlockType.TEXT] * 2
    assert "hologram" in message.content[0].text


def test_a_log_that_cannot_be_archived_is_counted_out(tmp_path, monkeypatch):
    _write(log.conversation_log_path(tmp_path, "claude", "m"), _entry())

    def locked(self, _target):
        raise PermissionError("in use")

    monkeypatch.setattr(Path, "rename", locked)
    assert log.archive_all_logs(tmp_path) == 0


def test_a_compaction_keeps_the_subtask(tmp_path):
    path = log.conversation_log_path(tmp_path, "claude", "m")
    _write(path, _entry(phase="coding"))
    assert log.replace_with_summary(
        tmp_path, "claude", "m", phase="coding", summary="done so far", subtask_id="2.1"
    )
    first = json.loads(path.read_text(encoding="utf-8").splitlines()[0])
    assert first["subtask_id"] == "2.1"


def test_a_compaction_that_fails_says_so(tmp_path, monkeypatch):
    def broken(*_a, **_k):
        raise RuntimeError("disk gone")

    monkeypatch.setattr(log, "_read_log_file", broken)
    assert (
        log.replace_with_summary(tmp_path, "claude", "m", phase="coding", summary="s")
        is False
    )


@pytest.mark.parametrize("role", ["user", "assistant"])
def test_known_roles_are_kept(role):
    assert log.deserialize_message({"role": role}).role is MessageRole(role)
