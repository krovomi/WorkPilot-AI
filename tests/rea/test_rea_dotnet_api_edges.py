"""The .NET public API comparison where a build, a tree or a record lets it down."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

from rea import ReaLauncher
from rea.dotnet_api import (
    FAIL,
    UNCHECKED,
    DotnetBuilder,
    ProjectOutputs,
    compare_outputs,
    load_record,
    pair_tfms,
    projects_in,
)
from rea.managed_api import COMPATIBLE, ApiDiff

LAUNCHER = ReaLauncher(
    argv=("node", "rea.mjs"),
    source="installed",
    node_version="22.23.4",
    version="6.9.0",
)


def _project(tmp_path: Path) -> Path:
    tree = tmp_path / "tree"
    (tree / "src/Lib").mkdir(parents=True)
    (tree / "src/Lib/Lib.csproj").write_text("<Project/>", encoding="utf-8")
    return tree


def _answering(monkeypatch, answer):
    """``dotnet build`` succeeds; each MSBuild query gets ``answer(args)``."""

    def run(self, tree, args):
        if args[0] == "build":
            return subprocess.CompletedProcess(args, 0, "", "")
        return answer(list(args))

    monkeypatch.setattr(DotnetBuilder, "_run", run)
    return DotnetBuilder("dotnet", timeout=5)


def test_a_folder_that_cannot_be_listed_holds_no_project(tmp_path: Path):
    assert projects_in(tmp_path / "missing") == []


def test_a_linked_folder_is_not_followed(tmp_path: Path):
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "Far.csproj").write_text("<Project/>", encoding="utf-8")
    tree = _project(tmp_path)
    (tree / "linked").symlink_to(outside, target_is_directory=True)

    assert projects_in(tree) == ["src/Lib/Lib.csproj"]


def test_an_unknown_framework_ranks_below_every_known_one():
    assert pair_tfms(["uap10.0"], ["net8.0"]) == [("uap10.0", "net8.0")]
    assert pair_tfms(["uap10.0", "net48"], ["net8.0"]) == [("net48", "net8.0")]


def test_the_real_launch_reports_a_failed_build(tmp_path: Path):
    # Any program that is not dotnet fails the build: the launch itself runs.
    built = DotnetBuilder(sys.executable, timeout=60)(
        _project(tmp_path), "src/Lib/Lib.csproj"
    )

    assert not built.library and built.error.startswith("dotnet build failed")


def test_a_failed_property_query_is_the_projects_error(tmp_path, monkeypatch):
    builder = _answering(
        monkeypatch,
        lambda args: subprocess.CompletedProcess(args, 1, "", "MSB1009: no project"),
    )

    built = builder(_project(tmp_path), "src/Lib/Lib.csproj")

    assert built.error.startswith("dotnet msbuild failed") and "MSB1009" in built.error


def test_properties_msbuild_did_not_print_are_an_error(tmp_path, monkeypatch):
    builder = _answering(
        monkeypatch,
        lambda args: subprocess.CompletedProcess(args, 0, '{"Items": {}}', ""),
    )

    built = builder(_project(tmp_path), "src/Lib/Lib.csproj")

    assert built.error == "dotnet msbuild printed no properties"


def test_a_library_that_names_no_framework_has_no_output(tmp_path, monkeypatch):
    builder = _answering(
        monkeypatch,
        lambda args: subprocess.CompletedProcess(
            args, 0, json.dumps({"Properties": {"OutputType": "Library"}}), ""
        ),
    )

    built = builder(_project(tmp_path), "src/Lib/Lib.csproj")

    assert built.library and built.outputs == {}
    assert built.error == "the project names no target framework"


def test_a_build_that_outlasts_its_time_is_reported(tmp_path, monkeypatch):
    def slow(self, tree, args):
        raise subprocess.TimeoutExpired(args, self.timeout)

    monkeypatch.setattr(DotnetBuilder, "_run", slow)

    built = DotnetBuilder("dotnet", timeout=7)(_project(tmp_path), "src/Lib/Lib.csproj")

    assert built.error == "dotnet did not finish in 7 s"


def _compare(before, after):
    def diff(left, right, **_):
        return ApiDiff(status=COMPATIBLE, public_members=1)

    return compare_outputs(before, after, ["L.csproj"], launcher=LAUNCHER, diff=diff)


def test_a_library_that_became_an_application_breaks():
    lib = ProjectOutputs(library=True, outputs={"net9.0": "/a/L.dll"})

    report = _compare({"L.csproj": lib}, {"L.csproj": ProjectOutputs(library=False)})

    assert report.status == FAIL
    assert report.assemblies[0].breaking[0]["detail"] == "no longer a library"


def test_a_dropped_framework_is_noted_next_to_the_shared_one():
    before = ProjectOutputs(
        library=True, outputs={"net8.0": "/a/8/L.dll", "net9.0": "/a/9/L.dll"}
    )
    after = ProjectOutputs(library=True, outputs={"net9.0": "/b/9/L.dll"})

    report = _compare({"L.csproj": before}, {"L.csproj": after})

    assert "L.csproj no longer targets net8.0" in report.notes
    assert [(a.before, a.after) for a in report.assemblies] == [("net9.0", "net9.0")]


def test_a_library_left_without_assemblies_is_unchecked():
    before = ProjectOutputs(library=True, outputs={"net9.0": "/a/L.dll"})

    report = _compare({"L.csproj": before}, {"L.csproj": ProjectOutputs(library=True)})

    assert report.status == UNCHECKED
    assert "no target framework to compare" in report.unchecked


def test_a_missing_or_broken_record_reads_as_none(tmp_path: Path):
    assert load_record(tmp_path) is None
    (tmp_path / "dotnet_public_api.json").write_text("{broken", encoding="utf-8")
    assert load_record(tmp_path) is None
    (tmp_path / "dotnet_public_api.json").write_text("[1]", encoding="utf-8")
    assert load_record(tmp_path) is None
