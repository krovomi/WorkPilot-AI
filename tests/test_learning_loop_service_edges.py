"""The learning loop's service and its extractor, on the builds a project
really leaves behind: a spec with every record, one whose records are corrupt,
and a project with no build at all. The model is replaced by a stub that
answers patterns, or nothing.
"""

from __future__ import annotations

import asyncio
import json
import logging
from pathlib import Path

import learning_loop.pattern_extractor as extractor_module
import learning_loop.service as service_module
import pytest
from learning_loop.models import LearningPattern
from learning_loop.pattern_extractor import PatternExtractor
from learning_loop.service import LearningLoopService, improvement_metrics


def _spec(project: Path, name: str, *, iterations: int = 0, **files: str) -> Path:
    spec = project / ".workpilot" / "specs" / name
    spec.mkdir(parents=True)
    plan = {
        "feature": name,
        "status": "done",
        "phases": [{"subtasks": [{}, {}]}],
        "qa_stats": {"total_iterations": iterations},
    }
    (spec / "implementation_plan.json").write_text(json.dumps(plan), encoding="utf-8")
    for filename, text in files.items():
        (spec / filename.replace("__", ".")).write_text(text, encoding="utf-8")
    return spec


# -- the extractor -----------------------------------------------------------------------


def test_a_build_with_every_record_is_gathered(tmp_path) -> None:
    spec = _spec(
        tmp_path,
        "001-login",
        qa_report__md="Q" * 4000,
        spec__md="S" * 2000,
        context__json=json.dumps(
            {"tags": ["auth"], "languages": ["python"], "frameworks": ["fastapi"]}
        ),
        BUILD_FAILURE__md="F" * 4000,
        task_outcome__json=json.dumps(
            {"verdict": "rejected", "reason": "missing tests"}
        ),
    )

    data = PatternExtractor(tmp_path).gather_build_data(spec)

    assert data["implementation_plan"]["subtasks_count"] == 2
    assert len(data["spec_summary"]) == 1500
    assert len(data["qa_report"]) == 3000 and len(data["build_failure"]) == 3000
    assert data["context_tags"] == ["auth"]
    assert (data["languages"], data["frameworks"]) == (["python"], ["fastapi"])
    assert data["task_outcome"]["verdict"] == "rejected"


def test_corrupt_records_are_skipped_one_by_one(tmp_path, caplog) -> None:
    spec = tmp_path / "002-broken"
    spec.mkdir()
    for name in ("implementation_plan.json", "context.json", "task_outcome.json"):
        (spec / name).write_text("{broken", encoding="utf-8")
    for name in ("qa_report.md", "spec.md", "BUILD_FAILURE.md"):
        (spec / name).write_bytes(b"\xff\xfe not utf-8")

    with caplog.at_level(logging.WARNING, logger=extractor_module.logger.name):
        data = PatternExtractor(tmp_path).gather_build_data(spec)

    assert data == {
        "spec_id": "002-broken",
        "had_escalation": False,
        "had_manual_test_plan": False,
    }
    for what in (
        "implementation plan",
        "QA report",
        "spec",
        "BUILD_FAILURE.md",
        "task_outcome.json",
    ):
        assert f"Failed to read {what}" in caplog.text


def test_all_builds_are_the_latest_specs_with_a_plan(tmp_path) -> None:
    _spec(tmp_path, "001-old")
    _spec(tmp_path, "002-mid")
    _spec(tmp_path, "003-new")
    specs = tmp_path / ".workpilot" / "specs"
    (specs / "004-no-plan").mkdir()
    (specs / "notes.txt").write_text("not a spec", encoding="utf-8")

    # The limit counts every entry, newest name first: notes, the spec
    # without a plan, then the three builds.
    builds = PatternExtractor(tmp_path).gather_all_builds_data(limit=5)

    assert [b["spec_id"] for b in builds] == ["003-new", "002-mid", "001-old"]


def test_a_project_without_specs_has_no_build(tmp_path) -> None:
    assert PatternExtractor(tmp_path).gather_all_builds_data() == []


def test_a_build_that_cannot_be_gathered_is_left_out(
    tmp_path, monkeypatch, caplog
) -> None:
    _spec(tmp_path, "001-login")
    extractor = PatternExtractor(tmp_path)

    def broken(spec_dir):
        raise RuntimeError("disk error")

    monkeypatch.setattr(extractor, "gather_build_data", broken)

    with caplog.at_level(logging.WARNING, logger=extractor_module.logger.name):
        assert extractor.gather_all_builds_data() == []

    assert "Failed to gather data for 001-login: disk error" in caplog.text


def test_a_long_build_record_is_cut_in_the_prompt(tmp_path) -> None:
    prompt = PatternExtractor(tmp_path).build_analysis_prompt(
        [{"spec_id": "x", "qa_report": "y" * 40000}]
    )

    assert prompt.endswith("... (truncated)\n```")


def test_without_its_prompt_file_the_extractor_uses_its_own(
    tmp_path, monkeypatch
) -> None:
    monkeypatch.setattr(
        extractor_module, "__file__", str(tmp_path / "learning_loop" / "x.py")
    )

    prompt = PatternExtractor(tmp_path).build_analysis_prompt([])

    assert prompt.startswith("# Learning Pattern Analyzer")


def test_an_answer_that_is_not_json_gives_no_pattern(tmp_path, caplog) -> None:
    extractor = PatternExtractor(tmp_path)

    with caplog.at_level(logging.WARNING, logger=extractor_module.logger.name):
        assert extractor.parse_patterns_from_response("[not, json]", []) == []

    assert "Failed to parse patterns JSON" in caplog.text


def test_a_code_block_that_is_not_an_array_is_looked_past(tmp_path) -> None:
    answer = '```json\n{"a": 1}\n```\nthen [{"actionable_instruction": "x"}]'

    assert PatternExtractor(tmp_path)._extract_json_array(answer) == (
        '[{"actionable_instruction": "x"}]'
    )


# -- the service -------------------------------------------------------------------------


@pytest.fixture
def model(monkeypatch):
    """The model analysis: answers what the test sets, None when it is off."""
    holder = {"answer": None}

    async def extract_with_model(extractor, builds, *, project_dir):
        return holder["answer"]

    monkeypatch.setattr(service_module, "extract_with_model", extract_with_model)
    return holder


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


def test_a_full_analysis_reports_each_step_and_stores_the_patterns(
    tmp_path, model
) -> None:
    for n in range(3):
        _spec(tmp_path, f"00{n}-x", iterations=5)
    model["answer"] = [_pattern()]
    said: list[str] = []
    service = LearningLoopService(tmp_path, model="m")

    report = asyncio.run(service.run_full_analysis(status_callback=said.append))

    assert said == [
        "Gathering data from all builds...",
        "Analyzing 3 build(s)...",
        "Asking the model for patterns...",
        "Stored 2 patterns",
        "Analysis complete",
    ]
    assert report.analysis_model == "m" and report.analyzed_builds == 3
    assert sorted(p["description"] for p in service.get_patterns()) == [
        "More than half of builds require 3+ QA iterations",
        "d",
    ]
    assert service.get_summary()["total_patterns"] == 2


def test_a_project_without_builds_analyzes_nothing(tmp_path, model) -> None:
    said: list[str] = []

    report = asyncio.run(
        LearningLoopService(tmp_path).run_full_analysis(status_callback=said.append)
    )

    assert report.analyzed_builds == 0 and report.patterns_found == []
    assert said == ["Gathering data from all builds..."]


def test_a_single_build_without_a_model_runs_on_the_rules(tmp_path, model) -> None:
    spec = _spec(tmp_path, "001-x")
    said: list[str] = []

    report = asyncio.run(
        LearningLoopService(tmp_path).run_post_build_analysis(
            spec, status_callback=said.append
        )
    )

    assert report.analysis_model == "rules" and report.patterns_found == []
    assert said[0] == "Gathering build data..." and said[-1] == "Analysis complete"


def test_applied_patterns_give_the_success_rate_after() -> None:
    metrics = improvement_metrics(
        [
            _pattern(applied_count=4, success_after_apply=3),
            _pattern(applied_count=0),
        ]
    )

    assert metrics.qa_first_pass_rate == {"before": 0.0, "after": 0.75}
    assert metrics.to_dict()["error_rate"] == {"before": 0.0, "after": 0.0}


def test_the_report_serialises_its_patterns_and_metrics(tmp_path) -> None:
    from learning_loop.models import ImprovementMetrics, LearningReport

    report = LearningReport(
        project_path=str(tmp_path),
        analyzed_builds=1,
        patterns_found=[_pattern()],
        improvement_metrics=ImprovementMetrics(),
    )

    data = report.to_dict()

    assert data["patterns_found"][0]["category"] == "qa_pattern"
    assert data["improvement_metrics"]["qa_first_pass_rate"]


def test_a_spec_folder_with_nothing_in_it_is_only_named(tmp_path) -> None:
    spec = tmp_path / "003-empty"
    spec.mkdir()

    data = PatternExtractor(tmp_path).gather_build_data(spec)

    assert data["spec_id"] == "003-empty" and "implementation_plan" not in data


def test_the_service_runs_without_anyone_listening(tmp_path, model) -> None:
    spec = _spec(tmp_path, "001-x")
    service = LearningLoopService(tmp_path)

    single = asyncio.run(service.run_post_build_analysis(spec))
    full = asyncio.run(service.run_full_analysis())

    assert single.analyzed_builds == 1 and full.analyzed_builds == 1


def test_a_report_keeps_the_time_it_was_given(tmp_path) -> None:
    from learning_loop.models import LearningReport

    report = LearningReport(
        project_path=str(tmp_path),
        analyzed_builds=0,
        patterns_found=[],
        generated_at="2026-12-01T00:00:00+00:00",
    )

    assert report.to_dict()["generated_at"] == "2026-12-01T00:00:00+00:00"
