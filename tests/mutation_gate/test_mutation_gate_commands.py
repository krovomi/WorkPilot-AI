"""The test command the mutation gate runs, for every stack it knows."""

from __future__ import annotations

from pathlib import Path

import pytest
from mutation_gate import commands


def _write(root: Path, name: str, text: str = "") -> None:
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def _argv(root: Path, source: str, tests: list[str] | None = None):
    found = commands.command_for_tests(root, source, tests or [])
    return found[0] if found else None


@pytest.fixture(autouse=True)
def _not_windows(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(commands, "is_windows", lambda: False)


def test_javascript_runners_from_package_json(tmp_path: Path) -> None:
    _write(tmp_path, "package.json", '{"devDependencies": {"jest": "29"}}')
    assert _argv(tmp_path, "src/a.ts", ["src/a.test.ts"]) == [
        "npx",
        "jest",
        "--ci",
        "src/a.test.ts",
    ]
    _write(tmp_path, "package.json", '{"scripts": {"test": "mocha"}}')
    assert _argv(tmp_path, "src/a.js") == ["npm", "test", "--silent"]
    _write(
        tmp_path,
        "package.json",
        '{"scripts": {"test": "echo \\"Error: no test specified\\" && exit 1"}}',
    )
    assert _argv(tmp_path, "src/a.js") is None
    _write(tmp_path, "package.json", "{broken")
    assert _argv(tmp_path, "src/a.js") is None
    _write(tmp_path, "package.json", "[1]")
    assert _argv(tmp_path, "src/a.js") is None


def test_python_uses_the_project_venv_when_pytest_is_declared(tmp_path: Path) -> None:
    _write(tmp_path, "pyproject.toml", "[tool.pytest.ini_options]\n")
    _write(tmp_path, ".venv/bin/python", "")
    argv = _argv(tmp_path, "pkg/mod.py", ["tests/test_mod.py"])
    assert argv[0] == str(tmp_path / ".venv/bin/python")
    assert argv[-1] == "tests/test_mod.py"


def test_python_falls_back_to_the_system_interpreter(tmp_path: Path) -> None:
    _write(tmp_path, "setup.cfg", "[metadata]\n")
    _write(tmp_path, "tests/test_mod.py", "")
    # setup.cfg does not name pytest, pyproject.toml and tox.ini are absent:
    # the tests folder still says pytest.
    assert _argv(tmp_path, "mod.py")[0] == "python3"


def test_python_without_any_sign_of_pytest(tmp_path: Path) -> None:
    _write(tmp_path, "setup.cfg", "[metadata]\n")
    assert _argv(tmp_path, "mod.py") is None


@pytest.mark.parametrize(
    ("files", "source", "expected"),
    [
        ({"pom.xml": ""}, "src/A.java", ["mvn", "-q", "test"]),
        ({"pom.xml": "", "mvnw": ""}, "src/A.java", ["./mvnw", "-q", "test"]),
        ({"build.gradle.kts": ""}, "src/A.kt", ["gradle", "test"]),
        ({"build.gradle": "", "gradlew": ""}, "src/A.groovy", ["./gradlew", "test"]),
        ({"README.md": ""}, "src/A.scala", None),
        ({"Cargo.toml": ""}, "src/lib.rs", ["cargo", "test", "--quiet"]),
        ({"Package.swift": ""}, "Sources/A.swift", ["swift", "test"]),
        ({"Gemfile": ""}, "lib/a.rb", None),
        ({"go.mod": ""}, "main.go", ["go", "test", "./"]),
    ],
)
def test_whole_suite_stacks(
    tmp_path: Path, files: dict[str, str], source: str, expected
) -> None:
    for name, text in files.items():
        _write(tmp_path, name, text)
    assert _argv(tmp_path, source) == expected


def test_stacks_narrowed_to_their_tests(tmp_path: Path) -> None:
    _write(tmp_path, "vendor/bin/phpunit", "")
    _write(tmp_path, "composer.json", "{}")
    assert _argv(tmp_path, "src/A.php", ["tests/ATest.php"]) == [
        "php",
        "vendor/bin/phpunit",
        "tests/ATest.php",
    ]


def test_ruby_with_a_spec_folder(tmp_path: Path) -> None:
    _write(tmp_path, "Gemfile", "")
    (tmp_path / "spec").mkdir()
    assert _argv(tmp_path, "lib/a.rb", ["spec/a_spec.rb"]) == [
        "bundle",
        "exec",
        "rspec",
        "spec/a_spec.rb",
    ]


def test_dart_and_flutter(tmp_path: Path) -> None:
    _write(tmp_path, "pubspec.yaml", "name: x\n")
    assert _argv(tmp_path, "lib/a.dart", ["test/a_test.dart"]) == [
        "dart",
        "test",
        "test/a_test.dart",
    ]
    _write(tmp_path, "pubspec.yaml", "dependencies:\n  flutter:\n    sdk: flutter\n")
    assert _argv(tmp_path, "lib/a.dart")[0] == "flutter"


def test_flutter_check_of_an_unreadable_pubspec(tmp_path: Path) -> None:
    assert commands._flutter(tmp_path) is False


def test_elixir(tmp_path: Path) -> None:
    _write(tmp_path, "mix.exs", "")
    assert _argv(tmp_path, "lib/a.ex", ["test/a_test.exs"]) == [
        "mix",
        "test",
        "test/a_test.exs",
    ]


def test_pyproject_that_cannot_be_read_is_skipped(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / "pyproject.toml").mkdir()  # a folder: read_text raises
    _write(tmp_path, "tox.ini", "[pytest]\n")
    assert commands._has_pytest(tmp_path) is True


# --------------------------------------------------------------------------
# Windows: the program is resolved the way the shell would
# --------------------------------------------------------------------------


def test_windows_resolves_a_local_shim(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(commands, "is_windows", lambda: True)
    monkeypatch.setattr(
        commands,
        "build_windows_command",
        lambda program, args: ["cmd.exe", "/c", program, *args],
    )
    monkeypatch.setattr(commands.shutil, "which", lambda name: None)
    _write(tmp_path, "npx.cmd", "")
    assert commands._resolve(["npx", "vitest"], tmp_path) == [
        "cmd.exe",
        "/c",
        str(tmp_path / "npx.cmd"),
        "vitest",
    ]


def test_windows_resolves_from_the_path_or_keeps_the_argv(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(commands, "is_windows", lambda: True)
    monkeypatch.setattr(
        commands, "build_windows_command", lambda program, args: [program, *args]
    )
    monkeypatch.setattr(
        commands.shutil,
        "which",
        lambda name: r"C:\bin\mvn.cmd" if name == "mvn.cmd" else None,
    )
    assert commands._resolve(["mvn", "test"], tmp_path) == [r"C:\bin\mvn.cmd", "test"]
    assert commands._resolve(["tool.exe", "x"], tmp_path) == ["tool.exe", "x"]
    assert commands._python(tmp_path) == "python"
