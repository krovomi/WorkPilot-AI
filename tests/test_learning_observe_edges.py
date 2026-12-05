"""The observe phase at its edges: a report with nothing but hermes, a pattern
held back without a reason, a dry run with a replay in hand, a replay that
measures a candidate down, and the helpers that never fail a build. The main
paths are in ``skills_eval/test_replay_is_wired.py`` and ``test_merge_event.py``.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from types import SimpleNamespace

import learning_loop.observe as observe
import pytest
from learning_loop.observe import (
    BuildOutcome,
    ObserveReport,
    baseline_instruction,
    record_merge_outcome,
    run_observe,
    signals_from_outcome,
)
from learning_loop.replay import ArmResult, Episode, EpisodeComparison, ReplayResult
from learning_loop.skill_proposer import (
    ExternalSignal,
    LedgerKey,
    RejectionReason,
    ledger_path,
)


class _Hermes:
    def describe(self) -> str:
        return "hermes: 1 candidate"


def _regressed() -> ReplayResult:
    episode = Episode(episode_id="ep", agent_id="test-runner", task="t")
    comparison = EpisodeComparison(
        episode=episode,
        baseline=ArmResult("ep", "baseline", (ExternalSignal.QA_CLEAN,)),
        candidate=ArmResult("ep", "candidate", ()),
    )
    return ReplayResult(agent_id="test-runner", comparisons=[comparison])


def _pattern() -> SimpleNamespace:
    return SimpleNamespace(
        pattern_id="p-1",
        agent_phase="qa_fixing",
        description="Run the tests",
        actionable_instruction="Run the tests first.",
        occurrence_count=3,
    )


@pytest.fixture
def no_hermes(monkeypatch):
    monkeypatch.setattr(observe, "_hermes_cycle", lambda repo_root, write: None)


# -- the report --------------------------------------------------------------------------


def test_a_quiet_build_still_says_what_hermes_did() -> None:
    report = ObserveReport(spec_id="001", hermes=_Hermes())

    assert report.describe() == (
        "observe: nothing externally verified to learn from\nhermes: 1 candidate"
    )


def test_a_report_lists_its_proposals_and_its_replay() -> None:
    report = ObserveReport(
        spec_id="001",
        signals=[ExternalSignal.TESTS_PASSED],
        proposals_written=[Path("skills/_proposed/run-tests.md")],
        rejected=[("p-2", RejectionReason.REPLAY_REGRESSION)],
        replay=_regressed(),
    )

    lines = report.describe().splitlines()

    assert lines[0] == "observe: 1 external signal(s) — tests_passed"
    assert "  proposed  skills/_proposed/run-tests.md" in lines
    assert "  replay    1 regression(s)" in lines


def test_an_app_that_ran_clean_is_a_runtime_signal() -> None:
    outcome = BuildOutcome(spec_id="001", app_verified=True)

    assert signals_from_outcome(outcome) == [ExternalSignal.RUNTIME_VERIFIED]


def test_hermes_that_cannot_be_imported_is_no_cycle(tmp_path, monkeypatch) -> None:
    monkeypatch.setitem(sys.modules, "hermes.loop", None)

    assert observe._hermes_cycle(tmp_path, write=False) is None


# -- the run -----------------------------------------------------------------------------


def test_a_pattern_held_back_without_a_reason_is_not_listed(
    tmp_path, monkeypatch, no_hermes
) -> None:
    monkeypatch.setattr(observe, "evaluate", lambda p, e: (False, None, ""))

    report = run_observe(
        tmp_path,
        BuildOutcome(spec_id="001", tests_passed=True),
        [_pattern()],
        write=False,
    )

    assert report.rejected == [] and report.outcomes_recorded == 1


def test_a_dry_run_with_a_replay_proposes_nothing(
    tmp_path, monkeypatch, no_hermes
) -> None:
    monkeypatch.setattr(observe, "evaluate", lambda p, e: (True, None, "earned"))
    measured = []
    monkeypatch.setattr(
        observe, "_replay_candidate", lambda *a: measured.append(a) or None
    )
    replay = ReplayResult(agent_id="test-runner")

    report = run_observe(
        tmp_path,
        BuildOutcome(spec_id="001", tests_passed=True),
        [_pattern()],
        replay=replay,
        write=False,
    )

    assert report.proposals_written == [] and measured == []
    assert report.replay is replay
    assert not ledger_path(tmp_path, LedgerKey("test-runner")).exists()


def test_a_replay_that_measures_a_candidate_down_without_a_reason(
    tmp_path, monkeypatch, no_hermes
) -> None:
    verdicts = iter([(True, None, "earned"), (False, None, "")])
    monkeypatch.setattr(observe, "evaluate", lambda p, e: next(verdicts))
    replay = _regressed()
    monkeypatch.setattr(observe, "_replay_candidate", lambda *a: replay)

    report = run_observe(
        tmp_path,
        BuildOutcome(spec_id="001", tests_passed=True),
        [_pattern()],
    )

    assert report.replay is replay
    assert report.rejected == [] and report.proposals_written == []


# -- the helpers -------------------------------------------------------------------------


def test_a_merge_that_cannot_be_credited_credits_nothing(tmp_path, monkeypatch) -> None:
    def broken(*args):
        raise OSError("ledger locked")

    monkeypatch.setattr(observe, "record_signal_for_build", broken)

    assert record_merge_outcome(tmp_path, "001") == 0


def test_a_ledger_signal_this_version_does_not_know_is_skipped(tmp_path) -> None:
    key = LedgerKey("test-runner")
    path = ledger_path(tmp_path, key)
    path.parent.mkdir(parents=True)
    path.write_text(
        json.dumps({"p-1": {"signals": ["tests_passed", "vibes"], "builds": ["b1"]}}),
        encoding="utf-8",
    )

    evidence = observe._evidence_for(tmp_path, key, "p-1", None)

    assert evidence.signals == [ExternalSignal.TESTS_PASSED]
    assert evidence.build_ids == ["b1"]


def test_a_ledger_that_is_not_json_is_no_evidence(tmp_path) -> None:
    key = LedgerKey("test-runner")
    path = ledger_path(tmp_path, key)
    path.parent.mkdir(parents=True)
    path.write_text("{", encoding="utf-8")

    evidence = observe._evidence_for(tmp_path, key, "p-1", None)

    assert evidence.signals == [] and evidence.build_ids == []


def test_an_overlay_without_notes_adds_only_its_commands(monkeypatch) -> None:
    import subagents.languages as languages
    import subagents.phases as phases

    monkeypatch.setattr(
        phases,
        "all_specs",
        lambda: {"qa": {"test-runner": SimpleNamespace(prompt="Run them.")}},
    )
    monkeypatch.setattr(
        languages,
        "overlays_for",
        lambda names: [SimpleNamespace(test_commands=["pytest"], notes="")],
    )

    assert baseline_instruction("test-runner") == "Run them.\npytest"


def test_a_baseline_that_cannot_be_resolved_is_empty(monkeypatch) -> None:
    import subagents.phases as phases

    def broken():
        raise RuntimeError("registry broken")

    monkeypatch.setattr(phases, "all_specs", broken)

    assert baseline_instruction("test-runner") == ""


def test_a_replay_that_breaks_is_skipped(tmp_path, monkeypatch) -> None:
    def broken(*args, **kwargs):
        raise RuntimeError("corpus unreadable")

    monkeypatch.setattr(observe, "golden_corpus", broken)

    assert observe._replay_candidate(tmp_path, "test-runner", _pattern()) is None


@pytest.mark.parametrize(("credited", "said"), [(2, True), (0, False)])
def test_a_merge_says_how_many_entries_it_credited(
    monkeypatch, capsys, credited, said
) -> None:
    seen = []
    monkeypatch.setattr(
        observe,
        "record_merge_outcome",
        lambda root, spec: seen.append(spec) or credited,
    )

    observe.on_merge(SimpleNamespace(spec_name="001-feature"))

    assert seen == ["001-feature"]
    out = capsys.readouterr().out
    assert ("merge credited to 2 ledger entrie(s)" in out) is said
