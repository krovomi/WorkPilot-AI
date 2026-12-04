"""Toolchain versions read from a project's own files, for every stack the
skills registry targets: what each marker says, and what a broken or
unreadable marker leaves (no version, never an error)."""

from __future__ import annotations

from pathlib import Path

import pytest
from skills_registry import project
from skills_registry.project import detect_targets, dotnet_project_files


def _write(root: Path, files: dict[str, str]) -> Path:
    for name, content in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
    return root


@pytest.mark.parametrize(
    ("files", "expected"),
    [
        ({"global.json": '{"sdk": {"version": "10.0.100"}}'}, {"dotnet": "10.0"}),
        ({".nvmrc": "v22.11.0\n"}, {"node": "22.11.0"}),
        ({".python-version": "3.13.1\n"}, {"python": "3.13.1"}),
        (
            {"Cargo.toml": '[package]\nname = "x"\nrust-version = "1.80"\n'},
            {"rust": "1.80"},
        ),
        ({"go.mod": "module x\n\ngo 1.23.2\n"}, {"go": "1.23.2"}),
    ],
)
def test_each_stack_reads_its_own_marker(
    tmp_path: Path, files: dict[str, str], expected: dict[str, str]
) -> None:
    assert detect_targets(_write(tmp_path, files)) == expected


@pytest.mark.parametrize(
    "files",
    [
        {"global.json": "{broken"},
        {"global.json": '{"sdk": "10.0"}'},
        {".nvmrc": "lts/*\n", "package.json": "{broken"},
        {".python-version": "system\n", "pyproject.toml": "[project\n"},
        {"Cargo.toml": "[package\n"},
        {"Cargo.toml": '[package]\nname = "x"\n'},
    ],
)
def test_a_marker_that_says_nothing_readable_gives_no_version(
    tmp_path: Path, files: dict[str, str]
) -> None:
    assert detect_targets(_write(tmp_path, files)) == {}


def test_unreadable_markers_give_no_version(tmp_path: Path, monkeypatch) -> None:
    _write(
        tmp_path,
        {
            ".nvmrc": "22\n",
            ".python-version": "3.12\n",
            "go.mod": "go 1.22\n",
            "App.csproj": "<TargetFramework>net8.0</TargetFramework>",
        },
    )
    real = Path.read_text

    def read_text(self: Path, *args, **kwargs):
        if self.name in {".nvmrc", ".python-version", "go.mod", "App.csproj"}:
            raise PermissionError("locked")
        return real(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", read_text)
    assert detect_targets(tmp_path) == {}


def test_a_detector_that_breaks_does_not_break_the_others(
    tmp_path: Path, monkeypatch
) -> None:
    def broken(project_dir: Path) -> str | None:
        raise RuntimeError("unexpected layout")

    monkeypatch.setitem(project._DETECTORS, "dotnet", broken)
    _write(tmp_path, {".nvmrc": "20\n"})
    assert detect_targets(tmp_path) == {"node": "20"}


def test_project_files_stop_at_their_limit(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(project, "_MAX_PROJECT_FILES", 3)
    _write(tmp_path, {f"p{i}/P{i}.csproj": "<Project/>" for i in range(5)})
    assert len(dotnet_project_files(tmp_path)) == 3
