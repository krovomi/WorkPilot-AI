"""The learning patterns between the vault and a prompt, at their edges: a task
whose tags match a pattern, a budget a second pattern does not fit, a note
that is not a pattern, a migration the vault refuses, a toggle of an unknown
pattern, and a learning context that breaks. The main paths are in
``test_learning_pattern_vault.py``.
"""

from __future__ import annotations

import json
import logging

import learning_loop.pattern_storage as pattern_storage
import learning_loop.prompt_injection as prompt_injection
import pytest
from learning_loop.pattern_applicator import PatternApplicator
from learning_loop.pattern_storage import PatternStorage

from tests.test_learning_pattern_vault import _pattern, project, vault  # noqa: F401


def test_a_pattern_the_task_s_tags_match_ranks_higher(vault, project) -> None:
    db = _pattern(confidence=0.7, context_tags=["db"], actionable_instruction="A.")
    ui = _pattern(confidence=0.75, context_tags=["ui"], actionable_instruction="B.")
    PatternStorage(project).add_patterns([db, ui])

    kept = PatternApplicator(PatternStorage(project)).select(
        "coding", task_context={"tags": ["db"]}
    )

    assert [p.actionable_instruction for p in kept] == ["A.", "B."]
    assert kept[0].confidence == pytest.approx(0.77)


def test_a_pattern_past_the_budget_is_left_out_whole(
    vault, project, monkeypatch
) -> None:
    first = _pattern(confidence=0.9, actionable_instruction="x" * 40)
    second = _pattern(confidence=0.8, actionable_instruction="y" * 40)
    PatternStorage(project).add_patterns([first, second])
    monkeypatch.setattr(PatternApplicator, "MAX_TOKENS", 20)

    kept = PatternApplicator(PatternStorage(project)).select("coding")

    assert [p.pattern_id for p in kept] == [first.pattern_id]


def test_a_phase_with_no_pattern_records_nothing(vault, project) -> None:
    PatternStorage(project).add_patterns([_pattern(agent_phase="qa_review")])

    assert PatternApplicator(PatternStorage(project)).select("planning") == []


def test_a_note_that_is_not_a_pattern_is_skipped(vault, project, caplog) -> None:
    storage = PatternStorage(project)
    storage.add_patterns([_pattern()])

    class Memory:
        def learned_patterns(self):
            return [{"pattern_id": "p-1", "category": "no-such-category"}]

    with caplog.at_level(logging.WARNING, logger=pattern_storage.logger.name):
        assert storage._read(Memory()) == []

    assert "Skipping an unreadable learning pattern" in caplog.text


def test_an_instruction_less_pattern_is_noted_by_its_description() -> None:
    pattern = _pattern(actionable_instruction="", description="Only this.")

    assert pattern_storage._note_body(pattern).startswith("Only this.\n\n_Learning")


def test_toggling_an_unknown_pattern_changes_nothing(vault, project) -> None:
    PatternStorage(project).add_patterns([_pattern()])

    assert PatternStorage(project).toggle_pattern("no-such-pattern") is None


def test_applying_an_unknown_pattern_writes_nothing(vault, project) -> None:
    pattern = _pattern()
    PatternStorage(project).add_patterns([pattern])

    PatternStorage(project).record_application(["no-such-pattern"])

    (still,) = PatternStorage(project).load_patterns()
    assert still.applied_count == 0


def test_a_migration_the_vault_refuses_keeps_the_old_file(
    vault, project, monkeypatch, caplog
) -> None:
    legacy = project / ".workpilot" / "learning_loop" / "patterns.json"
    legacy.parent.mkdir(parents=True)
    legacy.write_text(
        json.dumps({"patterns": [_pattern().to_dict()]}), encoding="utf-8"
    )
    monkeypatch.setattr(PatternStorage, "_write", lambda self, memory, items: False)

    with caplog.at_level(logging.WARNING, logger=pattern_storage.logger.name):
        PatternStorage(project).load_patterns()

    assert "the vault write failed" in caplog.text
    assert legacy.is_file()


# -- the prompt --------------------------------------------------------------------------


def test_patterns_that_cannot_be_read_leave_the_rest_of_the_context(
    vault, project, monkeypatch
) -> None:
    import learning_loop.service as service

    def broken(*args, **kwargs):
        raise RuntimeError("vault locked")

    monkeypatch.setattr(service, "LearningLoopService", broken)

    assert prompt_injection.get_learning_context(project, "coding") == ""


def test_an_agent_s_context_that_breaks_is_empty(project, monkeypatch) -> None:
    def broken(*args, **kwargs):
        raise RuntimeError("no memory")

    monkeypatch.setattr(prompt_injection, "get_learning_context", broken)

    assert prompt_injection.context_for_agent(project, "planner") == ""
