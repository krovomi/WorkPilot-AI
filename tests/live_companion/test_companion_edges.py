"""The live companion at its edges: answers a model wraps or leaves empty, records read back from their dicts."""

from __future__ import annotations

import pytest
from live_companion.analyzer import IncrementalAnalyzer
from live_companion.types import (
    CompanionConfig,
    CompanionState,
    FileChangeEvent,
    LiveSuggestion,
    SuggestionPriority,
    SuggestionType,
    TakeoverProposal,
    TakeoverStatus,
)


@pytest.mark.parametrize(
    ("answer", "expected"),
    [
        ("", None),
        ('{"not": "a list"}', None),
        ('```json\n{"a": 1}\n```\nthen [1]', [1]),
        ("```json\n[oops\n```", None),
        ("Here: [2, 3] done", [2, 3]),
        ("Here: [2, 3 done]", None),
        ('Here: [{"a": 1}] and {"b": [2]}', None),
    ],
)
def test_an_array_is_found_in_whatever_the_model_wrapped_it_in(
    tmp_path, answer, expected
):
    analyzer = IncrementalAnalyzer(tmp_path)
    assert analyzer._extract_json_array(answer) == expected


def test_records_read_back_from_their_dicts():
    event = FileChangeEvent(file_path="a.py", change_type="modified", timestamp="t")
    assert FileChangeEvent.from_dict(event.to_dict()) == event

    suggestion = LiveSuggestion.from_dict(
        {
            "suggestion_id": LiveSuggestion.generate_id(),
            "suggestion_type": "bug_detection",
            "priority": "high",
            "title": "Off by one",
            "description": "d",
            "file_path": "a.py",
            "ignored": True,
        }
    )
    assert suggestion.suggestion_type is SuggestionType.BUG_DETECTION
    assert suggestion.priority is SuggestionPriority.HIGH

    proposal = TakeoverProposal.from_dict(
        {
            "proposal_id": TakeoverProposal.generate_id(),
            "file_path": "a.py",
            "reason": "stuck",
            "description": "d",
            "status": "accepted",
        }
    )
    assert proposal.status is TakeoverStatus.ACCEPTED and proposal.created_at
    assert proposal.to_dict()["status"] == "accepted"
    assert proposal.proposal_id.startswith("tkv-")

    config = CompanionConfig(enabled=True)
    assert CompanionConfig.from_dict({**config.to_dict(), "extra": 1}) == config
    state = CompanionState(active=True, files_watched=3)
    assert CompanionState.from_dict(state.to_dict()) == state
