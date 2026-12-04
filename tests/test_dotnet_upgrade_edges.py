"""The .NET migration preflight at its edges: what the build log says, records and folders that do not hold, a disk that fails."""

from __future__ import annotations

import json
import shutil
from pathlib import Path

import pytest
from dotnet_upgrade import detect, dotnet_section, preflight, prompt, read_result
from dotnet_upgrade.preflight import (
    RESULT_FILE,
    SKILL_NAME,
    STAGE_DIR,
    PreflightResult,
    plan,
    run_preflight,
    skill_source,
)


def _csproj(root: Path, tfm: str) -> Path:
    path = root / "src" / "App" / "App.csproj"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        f'<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n'
        f"    <TargetFramework>{tfm}</TargetFramework>\n  </PropertyGroup>\n</Project>\n",
        encoding="utf-8",
    )
    return path


def _spec(project: Path, description: str) -> Path:
    spec = project / ".workpilot" / "specs" / "001-task"
    spec.mkdir(parents=True, exist_ok=True)
    (spec / "requirements.json").write_text(
        json.dumps({"task_description": description}), encoding="utf-8"
    )
    return spec


def test_the_build_log_names_what_was_staged_and_nothing_else():
    staged = PreflightResult(
        status="staged", mode="migrate", dotnet="10.0", target=11, skills=[SKILL_NAME]
    )
    assert staged.describe() == (
        f".NET migration skills staged (migrate, .NET 10.0 → 11): {SKILL_NAME}"
    )
    assert PreflightResult().describe() == ""


def test_a_skill_this_build_does_not_bundle_has_no_source():
    assert skill_source("not-a-bundled-skill") is None


def test_a_project_newer_than_the_skills_gets_nothing():
    mode, target, skills, why = plan(99, None)
    assert (mode, target, skills) == ("", None, [])
    assert "newer than these skills" in why


def test_a_record_that_is_missing_or_not_an_object_is_no_record(tmp_path: Path):
    assert read_result(None) is None
    stage = tmp_path / STAGE_DIR
    stage.mkdir()
    (stage / RESULT_FILE).write_text("[]", encoding="utf-8")
    assert read_result(tmp_path) is None


def test_a_skill_without_a_license_is_copied_without_it(tmp_path: Path, monkeypatch):
    source = tmp_path / "source"
    (source / "references").mkdir(parents=True)
    (source / "SKILL.md").write_text("# Skill\n", encoding="utf-8")
    (source / "references" / "core-libraries-dotnet10to11.md").write_text(
        "# Notes\n", encoding="utf-8"
    )
    monkeypatch.setattr(preflight, "skill_source", lambda name: source)
    project = tmp_path / "project"
    _csproj(project, "net10.0")
    spec = _spec(project, "Migrate to .NET 11")
    result = run_preflight(project, spec)
    stage = spec / STAGE_DIR / SKILL_NAME
    assert result.status == "staged"
    assert (stage / "SKILL.md").is_file() and not (stage / "LICENSE").exists()


def _link(link: Path, target: Path) -> None:
    try:
        link.symlink_to(target, target_is_directory=target.is_dir())
    except (OSError, NotImplementedError):
        pytest.skip("symbolic links cannot be created here")


def test_a_linked_record_or_stage_is_never_written_through(tmp_path: Path):
    _csproj(tmp_path, "net10.0")
    spec = _spec(tmp_path, "Migrate to .NET 11")
    stage = spec / STAGE_DIR
    stage.mkdir()
    outside = tmp_path / "outside.json"
    outside.write_text("{}", encoding="utf-8")
    _link(stage / RESULT_FILE, outside)
    assert run_preflight(tmp_path, spec).status == "staged"
    assert outside.read_text(encoding="utf-8") == "{}"

    (stage / RESULT_FILE).unlink()
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    shutil.rmtree(stage / SKILL_NAME)
    _link(stage / SKILL_NAME, elsewhere)
    result = run_preflight(tmp_path, spec)
    assert result.status == "failed"
    assert list(elsewhere.iterdir()) == []


def test_a_spec_folder_that_cannot_be_created_is_recorded_not_raised(tmp_path: Path):
    _csproj(tmp_path, "net10.0")
    spec = tmp_path / "spec-is-a-file"
    spec.write_text("", encoding="utf-8")
    result = run_preflight(tmp_path, spec)
    assert result.status == "failed" and result.reasons


def test_a_project_config_that_cannot_be_read_has_no_version(tmp_path, monkeypatch):
    import skills_registry.project as project_config

    def broken(_root):
        raise ValueError("not a config")

    monkeypatch.setattr(project_config, "load_project_config", broken)
    assert detect.project_dotnet_version(tmp_path) is None


def test_a_dockerfile_beside_a_project_and_an_unreadable_file(tmp_path, monkeypatch):
    project = _csproj(tmp_path, "net10.0")
    (project.parent / "Dockerfile").write_text("FROM scratch\n", encoding="utf-8")
    other = tmp_path / "src" / "Lib" / "Lib.csproj"
    other.parent.mkdir(parents=True)
    other.write_text("<Project><EnableSdkContainerSupport>true", encoding="utf-8")
    read_text = Path.read_text

    def unreadable(self, *args, **kwargs):
        if self.name == "Lib.csproj":
            raise OSError("locked")
        return read_text(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", unreadable)
    assert "containers-interop" in detect.project_areas(tmp_path)


def test_the_task_words_come_from_what_can_be_read(tmp_path: Path):
    assert detect.task_text(None) == ""
    spec = tmp_path / "spec"
    spec.mkdir()
    (spec / "requirements.json").write_text("{broken", encoding="utf-8")
    (spec / "spec.md").write_text("Move to .NET 11", encoding="utf-8")
    assert "Move to .NET 11" in detect.task_text(spec)
    (spec / "requirements.json").write_text('["a list"]', encoding="utf-8")
    assert detect.task_text(spec).strip() == "Move to .NET 11"


def test_a_stage_outside_the_project_is_shown_as_it_is(tmp_path: Path):
    _csproj(tmp_path / "project", "net10.0")
    spec = _spec(tmp_path / "elsewhere", "Migrate to .NET 11")
    assert run_preflight(tmp_path / "project", spec).status == "staged"
    section = dotnet_section(tmp_path / "project", spec)
    assert (spec / STAGE_DIR).as_posix() in section
    assert prompt._display(Path("relative/stage"), tmp_path) == "relative/stage"
    assert prompt._display(Path("relative/stage"), None) == "relative/stage"


def test_a_record_with_an_unknown_mode_gives_no_section(tmp_path: Path):
    stage = tmp_path / STAGE_DIR
    stage.mkdir()
    (stage / RESULT_FILE).write_text(
        json.dumps(
            {
                "status": "staged",
                "mode": "rewrite",
                "dotnet": "10.0",
                "target": 11,
                "skills": [SKILL_NAME],
            }
        ),
        encoding="utf-8",
    )
    assert dotnet_section(tmp_path, tmp_path) == ""
