"""The onboarding engine on projects of every common stack: the commands a
newcomer runs, the conventions it reads, and what it leaves out."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

_BACKEND = Path(__file__).resolve().parents[2] / "apps" / "backend"
if str(_BACKEND) not in sys.path:
    sys.path.insert(0, str(_BACKEND))

from onboarding_agent.onboarding_engine import (  # noqa: E402
    OnboardingEngine,
    OnboardingSection,
    ProjectScan,
    scan_project,
)


def _write(root: Path, files: dict[str, str]) -> Path:
    for name, content in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
    return root


def _commands(guide) -> dict[str, str]:
    return {c.command: c.category for c in guide.commands}


def test_python_poetry_project(tmp_path: Path) -> None:
    root = _write(
        tmp_path,
        {
            "requirements.txt": "fastapi\npytest\n",
            "pyproject.toml": "[tool.poetry]\nname = 'x'\n[tool.pytest.ini_options]\n",
            "tests/test_api.py": "def test_x():\n    pass\n",
            "tests/test_db.py": "def test_y():\n    pass\n",
            "Makefile": "build:\n\tgo build\nsetup:\n\tpip install\nlint:\n\truff\nX := 1\n"
            + "".join(f"t{i}:\n\techo\n" for i in range(6)),
            ".env.example": "KEY=\n",
            ".github/pull_request_template.md": "## What\n",
        },
    )
    guide = OnboardingEngine().generate(root)
    commands = _commands(guide)
    assert commands["python -m venv .venv"] == "setup"
    assert commands["pip install -r requirements.txt"] == "setup"
    assert commands["poetry install"] == "setup"
    assert commands["pytest -v"] == "test"
    assert commands["make build"] == "build"
    assert commands["make setup"] == "setup"
    assert commands["make lint"] == "lint"
    # Six targets at most, in the Makefile's order.
    assert [c for c in commands if c.startswith("make ")] == [
        "make build",
        "make setup",
        "make lint",
        "make t0",
        "make t1",
        "make t2",
    ]
    assert "FastAPI" in guide.tech_stack
    names = [c.name for c in guide.conventions]
    assert any("pull request" in n.lower() for n in names)
    started = guide.section_lines[OnboardingSection.GETTING_STARTED.value]
    assert any(line.key.endswith("envExample") for line in started)


@pytest.mark.parametrize(
    ("pyproject", "files", "expected"),
    [
        ("[tool.uv]\n", {}, "uv sync"),
        ("[project]\nname = 'x'\n", {"uv.lock": ""}, "uv sync"),
        ("[project]\nname = 'x'\n", {}, "pip install -e ."),
    ],
)
def test_python_installers(
    tmp_path: Path, pyproject: str, files: dict[str, str], expected: str
) -> None:
    root = _write(tmp_path, {"pyproject.toml": pyproject, **files})
    assert expected in _commands(OnboardingEngine().generate(root))


def test_compiled_stacks_and_services(tmp_path: Path) -> None:
    root = _write(
        tmp_path,
        {
            "Cargo.toml": "[package]\n",
            "go.mod": "module x\n",
            "pom.xml": "<project/>\n",
            "Gemfile": "source 'x'\n",
            "docker-compose.yml": "services: {}\n",
            "Dockerfile": "FROM x\n",
            ".github/workflows/ci.yml": "on: push\n",
        },
    )
    guide = OnboardingEngine().generate(root)
    commands = _commands(guide)
    for expected in (
        "cargo build",
        "cargo test",
        "go build ./...",
        "go test ./...",
        "mvn package",
        "mvn test",
        "bundle install",
        "docker compose up -d",
    ):
        assert expected in commands, expected
    assert OnboardingSection.DEPLOYMENT.value in guide.sections
    assert any(k.category == "ci" for k in guide.key_files)


@pytest.mark.parametrize(
    ("lockfile", "runner"), [("yarn.lock", "yarn"), ("bun.lockb", "bun")]
)
def test_node_runner_from_the_lockfile(
    tmp_path: Path, lockfile: str, runner: str
) -> None:
    root = _write(
        tmp_path,
        {
            "package.json": '{"scripts": {"build": "tsc", "bootstrap": "x", "test": "x"}}',
            lockfile: "",
        },
    )
    commands = _commands(OnboardingEngine().generate(root))
    assert commands[f"{runner} run build"] == "build"
    assert commands[f"{runner} run bootstrap"] == "setup"
    assert f"{runner} install" in commands


def test_package_json_that_is_not_json(tmp_path: Path) -> None:
    root = _write(tmp_path, {"package.json": "{broken"})
    assert scan_project(root).read_json("package.json") == {}


def test_scan_stops_at_its_file_budget(tmp_path: Path) -> None:
    root = _write(tmp_path, {f"f{i}.py": "" for i in range(5)})
    scan = scan_project(root, max_files=3)
    assert scan.truncated is True
    assert len(scan.files) == 3


def test_file_naming_conventions(tmp_path: Path) -> None:
    snake = {f"pkg/user_{name}_service.py": "x = 1\n" for name in "abcdef"}
    root = _write(tmp_path / "snake", {**snake, "pkg/__init__.py": ""})
    names = [c.name for c in OnboardingEngine().generate(root).conventions]
    assert any("snake_case" in n for n in names)

    camel = {f"src/user{name}Service.ts": "x\n" for name in "ABCDEF"}
    root = _write(tmp_path / "camel", camel)
    names = [c.name for c in OnboardingEngine().generate(root).conventions]
    assert any("camelCase" in n for n in names)


def test_no_naming_convention_without_a_majority(tmp_path: Path) -> None:
    files = {
        "a/one_two.py": "",
        "a/three-four.ts": "",
        "a/FiveSix.cs": "",
        "a/sevenEight.ts": "",
        "a/nine_ten.py": "",
        "a/eleven-twelve.ts": "",
    }
    names = [
        c.name for c in OnboardingEngine().generate(_write(tmp_path, files)).conventions
    ]
    assert not any("naming" in n.lower() for n in names)


def test_tab_indentation(tmp_path: Path) -> None:
    body = "".join("func x() {\n\treturn\n}\n" for _ in range(20))
    root = _write(tmp_path, {"main.go": body, "util.go": body})
    names = [c.name for c in OnboardingEngine().generate(root).conventions]
    assert any("tab" in n.lower() for n in names)


def test_hidden_trees_and_duplicates_are_left_out(tmp_path: Path) -> None:
    big = "x = 1\n" * 60
    root = _write(
        tmp_path,
        {
            ".tooling/sandbox/main.py": big,
            ".tooling/sandbox/other.py": big,
            "app/main.py": big * 2,
            "app/models.py": big,
            "README.md": "# x\n",
        },
    )
    guide = OnboardingEngine().generate(root)
    paths = [k.path for k in guide.key_files]
    assert "app/main.py" in paths
    assert not any(p.startswith(".tooling") for p in paths)
    assert len(paths) == len(set(paths))
    assert not any(n.path.startswith(".tooling") for n in guide.architecture)


def test_architecture_keeps_at_most_its_limit(tmp_path: Path) -> None:
    files = {f"d{i}/a.py": "" for i in range(20)}
    files.update({f"d{i}/b.py": "" for i in range(20)})
    root = _write(tmp_path, files)
    engine = OnboardingEngine()
    assert len(engine._map_architecture(scan_project(root), limit=5)) == 5


def test_unreadable_file_counts_no_lines(tmp_path: Path) -> None:
    scan = ProjectScan(root=tmp_path)
    assert OnboardingEngine()._line_count(scan, "missing.py") == 0
