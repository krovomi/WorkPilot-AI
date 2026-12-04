"""Small pieces of the learning loop at their edges: the replay's verdicts and
corpus, the model analysis vetting and its silent answers, the hermes scope,
the kind checkpoints and the proposer's ledgers. Each one reports or falls
back; none fails a build.
"""

from __future__ import annotations

import asyncio
import json
import logging
from pathlib import Path

import learning_loop.hermes_triage as hermes_triage
import learning_loop.model_analysis as model_analysis
import pytest
from learning_loop.kind_checkpoints import checkpoints_for, render
from learning_loop.models import LearningPattern
from learning_loop.replay import (
    ArmResult,
    Episode,
    EpisodeComparison,
    discriminator_grader,
    load_episodes,
)
from learning_loop.skill_proposer import (
    Evidence,
    ExternalSignal,
    LedgerKey,
    ledger_path,
    record_outcome,
)

# -- the replay --------------------------------------------------------------------------


def _episode(**context) -> Episode:
    return Episode(episode_id="ep-1", agent_id="coder", task="t", context=context)


def test_a_candidate_that_loses_a_passing_episode_is_a_regression() -> None:
    comparison = EpisodeComparison(
        episode=_episode(),
        baseline=ArmResult("ep-1", "baseline", (ExternalSignal.QA_CLEAN,)),
        candidate=ArmResult("ep-1", "candidate", (), note="says 'skip tests'"),
    )

    assert comparison.describe().split()[:2] == ["ep-1", "REGRESSED"]
    assert "(says 'skip tests')" in comparison.describe()


def test_an_episode_without_a_discriminator_is_not_measured() -> None:
    result = discriminator_grader()(_episode(), "candidate", "anything")

    assert result.passed and result.note == "no discriminator — not measured"


def test_an_instruction_that_says_what_is_forbidden_fails() -> None:
    episode = _episode(requires=["run the tests"], forbids=["skip"])

    failing = discriminator_grader()(episode, "candidate", "Skip the tests.")

    assert not failing.passed
    assert failing.note == "missing 'run the tests'; says 'skip'"
    only_forbidden = discriminator_grader()(
        episode, "candidate", "Run the tests, or skip them."
    )
    assert only_forbidden.note == "says 'skip'"


def test_the_corpus_skips_its_index_and_refuses_broken_json(tmp_path) -> None:
    (tmp_path / "_index.json").write_text("not read", encoding="utf-8")
    (tmp_path / "ep.json").write_text(
        json.dumps({"episode_id": "ep", "agent_id": "coder", "task": "t"}),
        encoding="utf-8",
    )

    assert [e.episode_id for e in load_episodes(tmp_path)] == ["ep"]

    (tmp_path / "broken.json").write_text("{", encoding="utf-8")
    with pytest.raises(ValueError, match="invalid episode JSON"):
        load_episodes(tmp_path)


# -- the model analysis ------------------------------------------------------------------


def _pattern(**kwargs) -> LearningPattern:
    values = {
        "pattern_id": LearningPattern.generate_id(),
        "category": "qa_pattern",
        "pattern_type": "success",
        "source": "build_analysis",
        "description": "d",
        "confidence": 0.6,
        "occurrence_count": 1,
        "agent_phase": "coding",
        "context_tags": [],
        "actionable_instruction": "Run the tests first.",
        **kwargs,
    }
    return LearningPattern(**values)


def test_a_model_pattern_without_an_instruction_is_dropped() -> None:
    kept = model_analysis.vet_patterns(
        [_pattern(actionable_instruction="   "), _pattern()], builds_count=2
    )

    assert [p.actionable_instruction for p in kept] == ["Run the tests first."]


class _Runtime:
    def __init__(self, errors):
        self.errors = errors

    async def oneshot_completion(self, prompt, *, on_error, **kwargs):
        for error in self.errors:
            on_error(error)
        return "  "


@pytest.mark.parametrize(
    ("errors", "said"),
    [([], False), ([{"kind": "rate_limit"}], True)],
)
def test_a_model_that_answers_nothing_leaves_the_rules_alone(
    tmp_path, monkeypatch, caplog, errors, said
) -> None:
    import agent_runtime
    from learning_loop.pattern_extractor import PatternExtractor

    monkeypatch.delenv(model_analysis.ENV_SWITCH, raising=False)
    monkeypatch.setattr(agent_runtime, "current", lambda: _Runtime(errors))

    with caplog.at_level(logging.WARNING, logger=model_analysis.logger.name):
        answer = asyncio.run(
            model_analysis.extract_with_model(
                PatternExtractor(tmp_path), [{"spec_id": "x"}], project_dir=tmp_path
            )
        )

    assert answer is None
    assert ("the model answered nothing (rate_limit)" in caplog.text) is said


# -- the hermes scope --------------------------------------------------------------------


def test_a_skills_lock_without_a_skills_table_provides_nothing(tmp_path) -> None:
    (tmp_path / "skills-lock.json").write_text(
        json.dumps({"skills": ["a"]}), encoding="utf-8"
    )

    assert hermes_triage._provided_names(tmp_path) == set()


def test_a_scope_that_cannot_be_read_is_the_default(tmp_path, monkeypatch) -> None:
    def broken(repo_root):
        raise OSError("pack.json unreadable")

    monkeypatch.setattr(hermes_triage, "_pack_bootstrap", broken)

    assert hermes_triage.read_scope(tmp_path) == hermes_triage.RepoScope()


# -- the kind checkpoints ----------------------------------------------------------------


def _task(project: Path, name: str, plan: dict) -> None:
    spec = project / ".workpilot" / "specs" / name
    spec.mkdir(parents=True)
    (spec / "task_metadata.json").write_text(
        json.dumps({"kind": "bug_fix"}), encoding="utf-8"
    )
    (spec / "implementation_plan.json").write_text(json.dumps(plan), encoding="utf-8")


def test_checkpoints_without_issue_types_say_only_the_passes(tmp_path) -> None:
    runs = [{"status": "rejected"}, {"status": "approved"}]
    _task(tmp_path, "001", {"qa_iteration_history": runs})
    _task(
        tmp_path,
        "002",
        {"qa_iteration_history": runs, "qa_stats": {"issues_by_type": ["x"]}},
    )
    _task(
        tmp_path,
        "003",
        {
            "qa_iteration_history": runs,
            "qa_stats": {"issues_by_type": {"unknown": 2, "": 0, "n": "many"}},
        },
    )

    lessons, seen = checkpoints_for(tmp_path, "bug_fix", "planner")

    assert lessons and seen.issue_types == ()
    text = render(lessons, seen)
    assert "were rejected at their first pass." in text
    assert "most frequent issue types" not in text


# -- the proposer's ledgers --------------------------------------------------------------


def test_evidence_without_a_build_counts_its_signals() -> None:
    evidence = Evidence()
    evidence.add(ExternalSignal.QA_CLEAN)

    assert evidence.build_ids == [] and len(evidence.signals) == 1


def test_an_outcome_without_a_build_is_recorded_without_one(tmp_path) -> None:
    key = LedgerKey(agent_id="coder")

    record_outcome(tmp_path, key, "p-1", ExternalSignal.TESTS_PASSED)

    data = json.loads(ledger_path(tmp_path, key).read_text(encoding="utf-8"))
    assert data["p-1"] == {"signals": ["tests_passed"], "builds": []}


def test_a_proposal_keeps_the_time_it_was_given() -> None:
    from learning_loop.skill_proposer import SkillProposal

    proposal = SkillProposal(
        key=LedgerKey(agent_id="coder"),
        pattern_id="p-1",
        title="t",
        instruction="i",
        evidence=Evidence(),
        occurrence_count=1,
        created_at="2026-12-01T00:00:00+00:00",
    )

    assert proposal.created_at == "2026-12-01T00:00:00+00:00"
