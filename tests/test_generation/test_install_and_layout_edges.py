"""Edges of test generation's install, library, stack and layout rules:
the npm half of the install, manifests that cannot be read, every
ecosystem's manual command and the file names of every language."""

from __future__ import annotations

import importlib
import subprocess
from pathlib import Path

import pytest
from test_generation import layout, stacks
from test_generation.libraries import (
    CATALOGUE,
    GO,
    MAVEN,
    NPM,
    PUB,
    SWIFTPM,
    LibrarySelection,
    detect_installed,
    install_commands,
    resolve_selection,
)
from test_generation.package_install import (
    InstallReport,
    InstallStep,
    _first_project_file,
    _npm_command,
    _run,
    find_dotnet_test_project,
    install_missing,
)


def _install_module():
    return importlib.import_module("test_generation.package_install")


def _of(ecosystem: str) -> list:
    return [library for library in CATALOGUE if library.ecosystem == ecosystem]


# --------------------------------------------------------------------------
# package_install
# --------------------------------------------------------------------------


def test_report_and_step_serialise() -> None:
    step = InstallStep(["npm", "i"], True, "added 1")
    report = InstallReport(ok=True, steps=[step], installed=["vitest"])
    assert step.to_dict() == {"command": ["npm", "i"], "ok": True, "output": "added 1"}
    assert report.to_dict()["steps"] == [step.to_dict()]


def test_test_project_search_stops_at_the_root(tmp_path: Path) -> None:
    root = tmp_path / "repo"
    (root / "tests" / "deep").mkdir(parents=True)
    # Nothing in the tests folder, nothing above it inside the root, and no
    # test-looking project anywhere: the search never leaves the root.
    (tmp_path / "Outside.Tests.csproj").write_text("<Project />", encoding="utf-8")
    (root / "App.csproj").write_text("<Project />", encoding="utf-8")
    assert (
        find_dotnet_test_project(root / "tests" / "deep", root) == root / "App.csproj"
    )
    (root / "App.csproj").unlink()
    assert find_dotnet_test_project(root / "tests" / "deep", root) is None


def test_test_project_search_from_outside_the_root_reaches_the_filesystem_top(
    tmp_path: Path,
) -> None:
    root = tmp_path / "repo"
    root.mkdir()
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    assert find_dotnet_test_project(elsewhere, root) is None


def test_first_project_file_of_a_missing_or_unreadable_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert _first_project_file(tmp_path / "missing") is None

    def refuse(self: Path):
        raise PermissionError("denied")

    monkeypatch.setattr(Path, "iterdir", refuse)
    assert _first_project_file(tmp_path) is None


@pytest.mark.parametrize(
    ("lockfile", "manager", "args"),
    [
        ("pnpm-lock.yaml", "pnpm", ["add", "-D"]),
        ("yarn.lock", "yarn", ["add", "-D"]),
        (None, "npm", ["install", "--save-dev"]),
    ],
)
def test_npm_command_follows_the_lockfile(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    lockfile: str | None,
    manager: str,
    args: list[str],
) -> None:
    if lockfile:
        (tmp_path / lockfile).write_text("", encoding="utf-8")
    monkeypatch.setattr(
        _install_module(), "find_executable", lambda name: f"/bin/{name}"
    )
    assert _npm_command(tmp_path) == [f"/bin/{manager}", *args]
    monkeypatch.setattr(_install_module(), "find_executable", lambda name: None)
    assert _npm_command(tmp_path) is None


def test_run_reports_output_timeout_and_missing_program(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    module = _install_module()

    def finished(command, **kwargs):
        assert kwargs["cwd"] == str(tmp_path)
        return subprocess.CompletedProcess(command, 1, stdout="out\n", stderr="err\n")

    monkeypatch.setattr(module.subprocess, "run", finished)
    step = _run(["tool"], tmp_path)
    assert (step.ok, step.output) == (False, "out\nerr")

    def slow(command, **kwargs):
        raise subprocess.TimeoutExpired(command, 180)

    monkeypatch.setattr(module.subprocess, "run", slow)
    assert "did not finish in 180s" in _run(["tool"], tmp_path).output

    def absent(command, **kwargs):
        raise FileNotFoundError("no such program")

    monkeypatch.setattr(module.subprocess, "run", absent)
    assert _run(["tool"], tmp_path).output == "FileNotFoundError: no such program"


def _npm_selection(tmp_path: Path) -> LibrarySelection:
    (tmp_path / "package.json").write_text("{}", encoding="utf-8")
    return resolve_selection(tmp_path, "typescript", ["vitest", "jest"])


def test_install_missing_with_a_missing_project(tmp_path: Path) -> None:
    selection = _npm_selection(tmp_path)
    report = install_missing(selection, tmp_path / "gone")
    assert (report.ok, report.reason) == (False, "project_not_found")


def test_install_missing_runs_the_project_package_manager(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    module = _install_module()
    selection = _npm_selection(tmp_path)
    ran: list[list[str]] = []
    monkeypatch.setattr(module, "find_executable", lambda name: f"/bin/{name}")
    monkeypatch.setattr(
        module,
        "_run",
        lambda command, cwd: (ran.append(command), InstallStep(command, True, ""))[1],
    )
    report = install_missing(selection, tmp_path)
    assert ran == [["/bin/npm", "install", "--save-dev", "vitest", "jest"]]
    assert (report.ok, report.installed) == (True, ["vitest", "jest"])

    monkeypatch.setattr(
        module, "_run", lambda command, cwd: InstallStep(command, False, "E404")
    )
    failed = install_missing(selection, tmp_path)
    assert (failed.ok, failed.installed) == (False, [])


def test_install_missing_without_npm_reports_the_command(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(_install_module(), "find_executable", lambda name: None)
    report = install_missing(_npm_selection(tmp_path), tmp_path)
    assert (report.ok, report.reason) == (False, "npm_not_found")
    assert report.manual_commands == ["npm install --save-dev vitest jest"]


def test_nuget_without_any_test_project_reports_commands(tmp_path: Path) -> None:
    (tmp_path / "App.csproj").write_text("<Project />", encoding="utf-8")
    selection = resolve_selection(tmp_path, "csharp", ["moq"])
    (tmp_path / "App.csproj").unlink()
    report = install_missing(selection, tmp_path)
    assert (report.ok, report.reason) == (False, "no_test_project")
    assert report.manual_commands == ["dotnet add <test project> package Moq"]


# --------------------------------------------------------------------------
# libraries
# --------------------------------------------------------------------------


def test_npm_detection_skips_broken_and_non_object_manifests(tmp_path: Path) -> None:
    (tmp_path / "a").mkdir()
    (tmp_path / "b").mkdir()
    (tmp_path / "package.json").write_text(
        '{"devDependencies": {"vitest": "^2"}}', encoding="utf-8"
    )
    (tmp_path / "a" / "package.json").write_text("{broken", encoding="utf-8")
    (tmp_path / "b" / "package.json").write_text("[1, 2]", encoding="utf-8")
    assert detect_installed(tmp_path, "typescript") == {"vitest": "^2"}


def test_maven_detection_reads_the_artifact_names(tmp_path: Path) -> None:
    (tmp_path / "pom.xml").write_text(
        "<project><artifactId>mockito-core</artifactId></project>", encoding="utf-8"
    )
    found = detect_installed(tmp_path, "java")
    assert found == {"org.mockito:mockito-core": ""}
    assert resolve_selection(tmp_path, "java").installed_ids == ["mockito"]


def test_manual_commands_for_every_remaining_ecosystem() -> None:
    def commands(ecosystem: str, language: str) -> list[str]:
        return install_commands(LibrarySelection(language, _of(ecosystem), [], True))

    assert commands(MAVEN, "java") == [
        "add org.junit.jupiter:junit-jupiter to the test scope",
        "add org.mockito:mockito-core to the test scope",
        "add org.assertj:assertj-core to the test scope",
    ]
    assert commands(GO, "go") == [
        "go get -t " + " ".join(library.package for library in _of(GO))
    ]
    assert commands(PUB, "dart") == [
        "dart pub add --dev test mocktail bloc_test",
        "flutter pub add --dev flutter_test --sdk=flutter",
    ]
    assert commands(SWIFTPM, "swift") == [
        f'add .package(url: "https://{library.package}") to Package.swift'
        for library in _of(SWIFTPM)
    ]
    assert install_commands(LibrarySelection("typescript", [], [], True)) == []
    assert commands(NPM, "typescript")[0].startswith("npm install --save-dev ")


# --------------------------------------------------------------------------
# stacks
# --------------------------------------------------------------------------


def test_project_language_of_a_missing_folder_and_a_c_project(tmp_path: Path) -> None:
    assert stacks.detect_project_language(tmp_path / "missing") is None
    (tmp_path / "CMakeLists.txt").write_text("project(x C)", encoding="utf-8")
    (tmp_path / "main.c").write_text("int main(void){return 0;}", encoding="utf-8")
    assert stacks.detect_project_language(tmp_path) == "c"


def test_children_of_an_unreadable_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(self: Path):
        raise PermissionError("denied")

    monkeypatch.setattr(Path, "iterdir", refuse)
    assert stacks._children(tmp_path) == []


def test_an_unknown_language_falls_back_to_the_default(tmp_path: Path) -> None:
    assert stacks.detect_framework(tmp_path, "elixir") == ("unknown", "")
    assert stacks._manifest_blob(tmp_path, "elixir") == ("", "")


# --------------------------------------------------------------------------
# layout
# --------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("source", "language", "expected"),
    [
        ("lib/util.js", "javascript", "util.test.js"),
        ("Sources/App/Cart.swift", "swift", "CartTests.swift"),
        ("src/parser.rs", "rust", "parser_test.rs"),
        ("src/ring.c", "c", "test_ring.c"),
        ("src/---.kt", "kotlin", "---Test.kt"),
    ],
)
def test_conventional_names(source: str, language: str, expected: str) -> None:
    assert layout.conventional_test_file_name(source, language) == expected


def test_destination_path_is_empty_until_decided() -> None:
    destination = layout.TestDestination(
        directory="", file_name="a.test.ts", status="needs_choice", reason="x"
    )
    assert destination.path == ""


def test_project_root_found_by_walking_up(tmp_path: Path) -> None:
    project = tmp_path / "proj"
    (project / "pkg" / "deep").mkdir(parents=True)
    (project / "pyproject.toml").write_text("", encoding="utf-8")
    source = project / "pkg" / "deep" / "mod.py"
    assert layout.find_project_root(str(source)) == project.resolve()


def test_project_root_not_found_gives_up(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(layout, "_PROJECT_MARKERS", ("no-such-marker-anywhere",))
    assert layout.find_project_root("/a/b/c.py") is None
    monkeypatch.setattr(layout, "_MAX_WALK_UP", 1)
    assert layout.find_project_root("/a/b/c/d/e.py") is None


def test_source_root_walk_stops_at_the_filesystem_top(tmp_path: Path) -> None:
    # The project root is not an ancestor of the file: the walk reaches "/".
    elsewhere = tmp_path / "x"
    elsewhere.mkdir()
    assert layout.find_source_root("/mod.py", elsewhere) is None


def test_test_dir_of_a_missing_or_unreadable_anchor(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert layout.find_test_dir(tmp_path / "missing") is None

    def refuse(self: Path):
        raise PermissionError("denied")

    monkeypatch.setattr(Path, "iterdir", refuse)
    assert layout.find_test_dir(tmp_path) is None


def test_destination_without_a_project_root_walks_up_from_the_source(
    tmp_path: Path,
) -> None:
    project = tmp_path / "proj"
    (project / "src").mkdir(parents=True)
    (project / "package.json").write_text("{}", encoding="utf-8")
    source = project / "src" / "cart.ts"
    destination = layout.resolve_test_destination(str(source), project_root=None)
    assert destination.project_root == str(project.resolve())
    assert destination.status == "needs_choice"


def test_destination_offers_the_project_tests_folder_when_the_source_root_is_deeper(
    tmp_path: Path,
) -> None:
    project = tmp_path / "proj"
    source_root = project / "apps" / "web" / "src"
    source_root.mkdir(parents=True)
    source = source_root / "cart.ts"
    destination = layout.resolve_test_destination(
        str(source), project_root=str(project), language="typescript"
    )
    kinds = [c.kind for c in destination.candidates]
    assert kinds == ["sibling_of_source_root", "project_tests", "source_dir"]


def test_duplicate_candidates_are_dropped(tmp_path: Path) -> None:
    one = layout._candidate(tmp_path, "source_dir")
    assert layout._dedupe([one, one]) == [one]
