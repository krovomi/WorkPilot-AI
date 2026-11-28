"""Where build output is looked for, at the edges of what the walk can see."""

from __future__ import annotations

from pathlib import Path

from rea import artifacts
from rea.artifacts import Artifact, find_artifacts


def _touch(root: Path, rel: str) -> Path:
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"\0")
    return path


def _found(project: Path) -> dict[str, str]:
    return {a.relative(project.resolve()): a.kind for a in find_artifacts(project)}


def test_an_artifact_outside_the_project_is_named_by_its_file(tmp_path: Path):
    artifact = Artifact(path=tmp_path / "elsewhere" / "app.apk", kind="android")

    assert artifact.relative(tmp_path / "project") == "app.apk"


def test_a_build_folder_is_read_only_up_to_its_bound(tmp_path: Path):
    for n in range(3):
        _touch(tmp_path, f"dist/page{n}.html")
    _touch(tmp_path, "dist/sub/zz.js")  # walked after the top-level files

    assert artifacts._holds_scripts(tmp_path / "dist", limit=2) is False
    assert artifacts._holds_scripts(tmp_path / "dist") is True


def test_a_release_folder_that_cannot_be_listed_has_no_executable(tmp_path: Path):
    assert artifacts._rust_executables(tmp_path / "target" / "release") == []


def test_wasm_and_packages_count_only_inside_a_build_folder(tmp_path: Path):
    _touch(tmp_path, "pkg/app_bg.wasm")
    _touch(tmp_path, "assets/sample.wasm")
    _touch(tmp_path, "src/Lib/bin/Release/Lib.1.0.0.nupkg")

    assert _found(tmp_path) == {
        "pkg/app_bg.wasm": "wasm",
        "src/Lib/bin/Release/Lib.1.0.0.nupkg": "dotnet",
    }


def test_an_artifact_is_kept_once_and_never_outside_the_project(
    tmp_path: Path, monkeypatch
):
    project = tmp_path / "project"
    release = project / "target" / "release"
    exe = _touch(release, "server.exe")
    inner = _touch(release, "bundle/inner.exe")
    outside = _touch(tmp_path, "outside.exe")

    # Whatever a reader hands back, the walk adds a file once, keeps nothing
    # under an artifact it already holds, and nothing outside the project.
    monkeypatch.setattr(
        artifacts,
        "_rust_executables",
        lambda folder: [release / "bundle", inner, exe, exe, outside],
    )

    assert _found(project) == {
        "target/release/bundle": "rust",
        "target/release/server.exe": "rust",
    }
