"""The onboarding runner: each part of the guide becomes a step, the narration
and failures each answer on one line. The story itself is in
tests/backend/test_onboarding_story.py."""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
from onboarding_agent.messages import raw
from onboarding_agent.onboarding_engine import OnboardingGuide, ProjectCommand

BACKEND = Path(__file__).resolve().parents[2] / "apps" / "backend"


@pytest.fixture
def mod():
    path = BACKEND / "runners" / "onboarding_agent_runner.py"
    spec = importlib.util.spec_from_file_location("onboarding_runner_under_test", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_daily_commands_tests_and_deployment_become_steps(mod) -> None:
    guide = OnboardingGuide(
        project_name="shop",
        commands=[
            ProjectCommand(label="Start", command="npm run dev", category="run"),
            ProjectCommand(label="Lint", command="npm run lint", category="lint"),
            ProjectCommand(label="Test", command="npm test", category="test"),
        ],
        section_lines={
            "testing": [raw("Tests live in tests/")],
            "deployment": [raw("Deployed by the CD pipeline")],
        },
    )
    result = mod._guide_to_dict(guide)
    steps = {step["section"]: step for step in result["steps"]}
    assert list(steps) == ["workflows", "testing", "deployment"]
    assert steps["workflows"]["commands"] == ["npm run dev", "npm run lint"]
    assert steps["testing"]["commands"] == ["npm test"]
    assert steps["testing"]["content"] == "- Tests live in tests/"
    assert steps["deployment"]["commands"] == []
    assert result["totalEstimatedMinutes"] == 15


def test_a_guide_without_steps_keeps_its_reading_time(mod) -> None:
    guide = OnboardingGuide(project_name="empty", estimated_reading_time_min=7)
    result = mod._guide_to_dict(guide)
    assert result["steps"] == []
    assert result["totalEstimatedMinutes"] == 7


def test_the_narration_tells_the_package_chapters(mod, tmp_path, monkeypatch) -> None:
    import onboarding_agent.narrate as narrate_module

    seen = {}

    def narrate(chapters, language, project_dir):
        seen.update(chapters=chapters, language=language, project_dir=project_dir)
        return {"paragraphs": {}, "answered": False, "missing": []}

    class Builder:
        def build(self, project_path):
            return SimpleNamespace(story=SimpleNamespace(chapters=["intro"]))

    monkeypatch.setattr(narrate_module, "narrate", narrate)
    monkeypatch.setattr(mod, "OnboardingPackageBuilder", Builder)
    monkeypatch.setattr(
        sys,
        "argv",
        ["x", "--project-path", str(tmp_path), "--narrate", "--language", "fr"],
    )
    mod.main()
    assert seen == {
        "chapters": ["intro"],
        "language": "fr",
        "project_dir": str(tmp_path.resolve()),
    }


def test_a_package_without_a_story_narrates_nothing(mod, tmp_path, monkeypatch) -> None:
    import onboarding_agent.narrate as narrate_module

    seen = []
    monkeypatch.setattr(
        narrate_module,
        "narrate",
        lambda chapters, language, project_dir: seen.append(chapters) or {},
    )

    class Builder:
        def build(self, project_path):
            return SimpleNamespace(story=None)

    monkeypatch.setattr(mod, "OnboardingPackageBuilder", Builder)
    mod.run_narration(tmp_path, "en")
    assert seen == [[]]


def test_a_failing_scan_ends_on_an_error_line(mod, tmp_path, monkeypatch, capsys):
    def broken(project_path):
        raise PermissionError("cannot read src/")

    monkeypatch.setattr(mod, "run_scan", broken)
    monkeypatch.setattr(sys, "argv", ["x", "--project-path", str(tmp_path)])
    with pytest.raises(SystemExit) as exit_info:
        mod.main()
    assert exit_info.value.code == 1
    last = capsys.readouterr().out.strip().splitlines()[-1]
    assert last == "ONBOARDING_ERROR:" + json.dumps("cannot read src/")
