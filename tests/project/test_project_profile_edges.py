"""The security profile and the stack helpers at their edges: scripts called by
path, a profile file that is not JSON, project files that vanish while being
hashed, an inherited profile, technologies with no command list, and
manifests that are not what they claim. The main paths are in
``test_project_analyzer.py`` and ``test_project_stack.py``.
"""

from __future__ import annotations

import json
from pathlib import Path

import project.stack as stack
import pytest
from project import is_command_allowed
from project.analyzer import ProjectAnalyzer
from project.models import SecurityProfile
from project.spec_kit import CONSTITUTION_PATH, find_constitution
from project.structure_analyzer import StructureAnalyzer


def _write(path: Path, text: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


# -- the allow list ----------------------------------------------------------------------


def test_a_script_is_allowed_by_its_path() -> None:
    profile = SecurityProfile(script_commands={"/opt/tools/lint"})
    profile.custom_scripts.shell_scripts = ["build.sh"]

    assert is_command_allowed("./scripts/build.sh", profile) == (True, "")
    assert is_command_allowed("/opt/tools/lint", profile) == (True, "")
    allowed, reason = is_command_allowed("./deploy.sh", profile)
    assert not allowed and "'./deploy.sh'" in reason


def test_a_profile_without_stack_or_scripts_keeps_the_defaults() -> None:
    profile = SecurityProfile.from_dict({"project_hash": "abc"})

    assert profile.detected_stack.languages == []
    assert profile.custom_scripts.npm_scripts == []


# -- the analyzer ------------------------------------------------------------------------


def test_a_profile_file_that_is_not_json_is_no_profile(tmp_path) -> None:
    _write(tmp_path / ProjectAnalyzer.PROFILE_FILENAME, "{")

    assert ProjectAnalyzer(tmp_path).load_profile() is None


def test_a_hashed_file_that_vanishes_is_left_out(tmp_path, monkeypatch) -> None:
    _write(tmp_path / "app.py", "")
    real = Path.exists

    def exists(self, *args, **kwargs):
        return True if self.name == "Makefile" else real(self, *args, **kwargs)

    monkeypatch.setattr(Path, "exists", exists)
    analyzer = ProjectAnalyzer(tmp_path)

    monkeypatch.setattr(Path, "exists", real)
    without = analyzer.compute_project_hash()
    monkeypatch.setattr(Path, "exists", exists)

    assert analyzer.compute_project_hash() == without


def test_project_files_outside_vendored_or_gone_are_not_hashed(
    tmp_path, monkeypatch
) -> None:
    kept = _write(tmp_path / "App.csproj", "")
    analyzer = ProjectAnalyzer(tmp_path)
    plain = analyzer.compute_project_hash()
    vendored = _write(tmp_path / "node_modules" / "dep" / "Dep.csproj", "")
    outside = _write(tmp_path.parent / f"{tmp_path.name}-other" / "X.csproj", "")
    real = Path.rglob

    def rglob(self, pattern, *args, **kwargs):
        if pattern == "*.csproj":
            return iter([vendored, outside, tmp_path / "Gone.csproj", kept])
        return real(self, pattern, *args, **kwargs)

    monkeypatch.setattr(Path, "rglob", rglob)

    assert analyzer.compute_project_hash() == plain


def test_an_inherited_profile_is_used_as_it_is(tmp_path, capsys) -> None:
    child = tmp_path / "services" / "api"
    child.mkdir(parents=True)
    _write(tmp_path / ProjectAnalyzer.PROFILE_FILENAME, "{}")
    ProjectAnalyzer(child).save_profile(
        SecurityProfile(project_hash="x", inherited_from=str(tmp_path))
    )

    profile = ProjectAnalyzer(child).analyze()

    assert profile.inherited_from == str(tmp_path)
    assert "Using inherited security profile" in capsys.readouterr().out


def test_technologies_without_a_command_list_add_nothing(tmp_path) -> None:
    analyzer = ProjectAnalyzer(tmp_path)
    detected = analyzer.profile.detected_stack
    detected.languages = ["klingon"]
    detected.package_managers = ["crates-by-hand"]
    detected.frameworks = ["homegrown"]
    detected.databases = ["redis", "punchcards"]
    detected.infrastructure = ["mainframe"]
    detected.cloud_providers = ["heroku", "attic"]
    detected.code_quality_tools = ["shellcheck", "squint"]
    detected.version_managers = ["calendar"]

    analyzer._build_stack_commands()

    assert {"redis-cli", "heroku", "shellcheck"} <= analyzer.profile.stack_commands


def test_the_summary_names_databases_clouds_and_make_targets(tmp_path, capsys) -> None:
    analyzer = ProjectAnalyzer(tmp_path)
    analyzer.profile.detected_stack.databases = ["postgresql"]
    analyzer.profile.detected_stack.cloud_providers = ["aws"]
    analyzer.profile.custom_scripts.make_targets = ["build", "test"]

    analyzer._print_summary()

    out = capsys.readouterr().out
    assert "Databases: postgresql" in out
    assert "Cloud Providers: aws" in out
    assert "Make Targets: 2 detected" in out


# -- the structure -----------------------------------------------------------------------


@pytest.mark.parametrize("makefile", ["", "# no target here\n"])
def test_a_makefile_without_targets_allows_no_make(tmp_path, makefile) -> None:
    _write(tmp_path / "Makefile", makefile)

    scripts, commands, _ = StructureAnalyzer(tmp_path).analyze()

    assert scripts.make_targets == [] and "make" not in commands


def test_poetry_and_pep621_scripts_are_both_listed(tmp_path) -> None:
    _write(
        tmp_path / "pyproject.toml",
        '[tool.poetry.scripts]\nserve = "app:main"\n'
        '[project]\nname = "x"\n[project.scripts]\nmigrate = "app:migrate"\n',
    )

    scripts, _, _ = StructureAnalyzer(tmp_path).analyze()

    assert scripts.poetry_scripts == ["serve", "migrate"]


def test_a_constitution_that_is_not_utf8_is_none(tmp_path) -> None:
    path = tmp_path.joinpath(*CONSTITUTION_PATH)
    path.parent.mkdir(parents=True)
    path.write_bytes("Principe : caf\xe9".encode("latin-1"))

    assert find_constitution(tmp_path) is None


# -- the stack helpers -------------------------------------------------------------------


def test_the_marker_walk_stops_at_its_budget(tmp_path) -> None:
    _write(tmp_path / "go.mod", "")
    _write(tmp_path / "x.txt", "")
    _write(tmp_path / "b" / "App.csproj", "")

    found = stack.detect_markers(
        tmp_path, [("go", ["go.mod"]), ("dotnet", ["*.csproj"])], set(), max_files=1
    )

    assert found == ["go"]


def test_a_file_that_cannot_be_read_is_empty(tmp_path) -> None:
    assert stack._read(tmp_path) == ""


def test_the_test_profile_is_the_test_stack(tmp_path) -> None:
    _write(tmp_path / "requirements.txt", "pytest\n")

    assert stack.test_profile(tmp_path).python_test_framework == "pytest"


def test_vue_compose_yaml_and_circleci_are_detected(tmp_path) -> None:
    _write(tmp_path / "package.json", json.dumps({"dependencies": {"vue": "3"}}))
    _write(tmp_path / "docker-compose.yaml", "services: {}\n")
    _write(tmp_path / ".circleci" / "config.yml", "version: 2.1\n")

    found = stack.detect_project_stack(tmp_path)

    assert "vue" in found["frameworks"]
    assert found["has_docker_compose"] is True
    assert "circleci" in found["existing_ci"]


@pytest.mark.parametrize(
    ("package", "kind"),
    [
        (json.dumps({"dependencies": {"vue": "3"}}), "vue_spa"),
        (json.dumps({"devDependencies": {"@angular/core": "18"}}), "angular_spa"),
        ("{", "nodejs"),
        ("[]", "nodejs"),
        (json.dumps({"dependencies": ["react"]}), "nodejs"),
    ],
)
def test_the_project_type_follows_its_package(tmp_path, package, kind) -> None:
    _write(tmp_path / "package.json", package)

    assert stack.detect_project_type(tmp_path) == kind


def test_a_plain_python_project_is_python(tmp_path) -> None:
    _write(tmp_path / "pyproject.toml", '[project]\nname = "x"\n')

    assert stack.detect_project_type(tmp_path) == "python"


def test_requirements_that_are_not_utf8_still_type_the_project(tmp_path) -> None:
    (tmp_path / "requirements.txt").write_bytes("flask  # caf\xe9\n".encode("latin-1"))

    assert stack.detect_project_type(tmp_path) == "python_api"


def test_a_stack_detection_that_breaks_has_no_language(tmp_path, monkeypatch) -> None:
    def broken(project_dir):
        raise RuntimeError("detector broken")

    monkeypatch.setattr(stack, "detect_project_stack", broken)
    monkeypatch.setattr(stack, "_STACK_CACHE", {})

    assert stack.detect_languages(tmp_path) == []
