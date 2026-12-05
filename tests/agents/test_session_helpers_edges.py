"""The session's best-effort helpers when what they read or write fails.

Each one is a convenience around a session: a marker, a replayed history, a
resume directive, a context guard, a spending cap, a usage record. None of
them may stop the session that calls it.
"""

from __future__ import annotations

import logging
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from agents import session
from core.agent_client import AgentMessage, ContentBlock, ContentBlockType, MessageRole
from core.conversation_log import append_message


def _history(spec_dir: Path, count: int) -> None:
    for i in range(count):
        append_message(
            spec_dir,
            AgentMessage(
                role=MessageRole.USER,
                content=[ContentBlock(type=ContentBlockType.TEXT, text=f"turn {i}")],
            ),
            phase="coding",
            provider="claude",
            model="opus",
        )


def test_an_unreadable_task_metadata_names_no_subtask(tmp_path: Path) -> None:
    (tmp_path / "task_metadata.json").write_text("{half a document", encoding="utf-8")

    assert session._read_current_subtask_id(tmp_path) is None


def test_a_session_marker_that_cannot_be_written_is_only_logged(
    tmp_path: Path, caplog
) -> None:
    gone = tmp_path / "removed-spec"

    with caplog.at_level(logging.DEBUG, logger=session.logger.name):
        session._persist_session_marker(
            gone, "sess-1", provider="claude", model="opus", phase="coding"
        )

    assert not gone.exists()
    assert "Could not persist session_id" in caplog.text


def test_a_system_turn_is_replayed_only_when_it_says_something() -> None:
    results_only = {
        "role": "system",
        "content": [{"type": "tool_result", "text": "exit 0"}],
    }
    blank_text = {"role": "system", "content": [{"type": "text", "text": "   "}]}
    worded = {"role": "system", "content": [{"type": "text", "text": "Resumed."}]}

    assert session._entry_is_useful_for_replay(results_only) is False
    assert session._entry_is_useful_for_replay(blank_text) is False
    assert session._entry_is_useful_for_replay(worded) is True


def test_a_long_answer_is_not_read_as_a_model_refusal() -> None:
    refusal = "There's an issue with the selected model (x). It may not exist."
    essay = refusal + " " + "The work went on and the subtask was completed. " * 5

    assert session._response_text_indicates_model_unavailable(refusal) is True
    assert session._response_text_indicates_model_unavailable(essay) is False


@pytest.mark.asyncio
async def test_an_oversized_log_that_cannot_be_trimmed_is_not_replayed(
    tmp_path: Path, monkeypatch, caplog
) -> None:
    _history(tmp_path, session.MAX_REPLAY_MESSAGES + 5)

    def refuse(self, target):
        raise PermissionError("log held open by another process")

    monkeypatch.setattr(Path, "rename", refuse)
    client = AsyncMock()
    with caplog.at_level(logging.WARNING, logger=session.logger.name):
        await session._maybe_replay_conversation(client, tmp_path, "claude", "opus")

    client.resume.assert_not_called()
    assert "Could not trim oversized conversation log" in caplog.text


@pytest.mark.asyncio
async def test_a_replay_the_client_refuses_starts_fresh(tmp_path: Path, caplog):
    _history(tmp_path, 2)
    client = AsyncMock()
    client.resume.side_effect = RuntimeError("provider has no resume")

    with caplog.at_level(logging.WARNING, logger=session.logger.name):
        await session._maybe_replay_conversation(client, tmp_path, "claude", "opus")

    client.resume.assert_awaited_once()
    assert "starting fresh" in caplog.text


def test_a_log_that_cannot_be_read_adds_no_resume_directive(
    tmp_path: Path, monkeypatch, caplog
) -> None:
    import core.conversation_log as conversation_log

    def unreadable(*_args, **_kwargs):
        raise OSError("disk detached")

    monkeypatch.setattr(conversation_log, "read_log", unreadable)
    with caplog.at_level(logging.WARNING, logger=session.logger.name):
        message = session._maybe_inject_pending_tool_use_note(
            "do 1.1", tmp_path, "claude", "opus"
        )

    assert message == "do 1.1"
    assert "Could not check for pending tool_use" in caplog.text


class _Client:
    model = "opus"
    last_usage = {"input_tokens": 10, "output_tokens": 5}

    def provider_name(self) -> str:
        return "claude"


def test_a_context_guard_that_cannot_be_built_is_no_guard(
    tmp_path: Path, monkeypatch
) -> None:
    import context_mgmt

    class _Broken:
        def __init__(self, **_kwargs) -> None:
            raise ValueError("no context window known for opus")

    monkeypatch.setattr(context_mgmt, "ContextGuard", _Broken)

    assert (
        session._make_context_guard(
            _Client(), tmp_path, "coding", None, "claude", "opus"
        )
        is None
    )


def test_a_budget_that_cannot_be_read_caps_nothing(monkeypatch) -> None:
    import harness.application.budget as budget

    def unreadable(_client):
        raise KeyError("budget settings")

    monkeypatch.setattr(budget, "budget_for", unreadable)

    assert session._session_budget(_Client()) is None


def test_without_a_usage_tracker_nothing_is_recorded(
    tmp_path: Path, monkeypatch
) -> None:
    monkeypatch.setattr(session, "_record_usage", None)

    assert session.record_client_usage(_Client(), tmp_path, "coding") is None
    assert list(tmp_path.iterdir()) == []
