"""`suite_runner`: the converted reports of a real run, and the inputs it shrugs off."""

from __future__ import annotations

import json
import xml.etree.ElementTree as ET
from pathlib import Path

import pytest
from suite_runner import converters, dotnet, trx
from suite_runner import runs as tr
from suite_runner.only import dotnet_filters


class _Process:
    pid = 1

    def wait(self, timeout: float | None = None) -> int:
        return 0

    def poll(self) -> int:
        return 0


def _run(tmp_path: Path, cid: str, command: str, write) -> tr.RunOutcome:
    out_dir = tmp_path / "run"

    def popen(argv, **kwargs):
        write(out_dir, kwargs["stdout"])
        return _Process()

    return tr.run_once(
        tr.TestCommand(cid, cid, command),
        tmp_path,
        out_dir,
        timeout_s=60,
        popen=popen,
    )


def _names(report: Path) -> list[str]:
    return [case.get("name", "") for case in ET.parse(report).iter("testcase")]


def test_a_jest_run_is_turned_into_junit(tmp_path: Path) -> None:
    def write(out_dir: Path, _sink) -> None:
        data = {
            "testResults": [
                {
                    "name": str(tmp_path / "a.test.js"),
                    "assertionResults": [{"title": "adds", "status": "passed"}],
                }
            ]
        }
        (out_dir / "jest.json").write_text(json.dumps(data), encoding="utf-8")

    outcome = _run(tmp_path, "jest", "npx jest", write)
    assert [p.name for p in outcome.reports] == ["junit.xml"]
    assert _names(outcome.reports[0]) == ["adds"]


def test_a_go_run_is_read_from_its_own_output(tmp_path: Path) -> None:
    def write(_out_dir: Path, sink) -> None:
        event = {"Action": "pass", "Package": "x", "Test": "TestOk", "Elapsed": 0.1}
        sink.write(json.dumps(event) + "\n")
        sink.flush()

    outcome = _run(tmp_path, "go", "go test ./...", write)
    assert _names(outcome.reports[0]) == ["TestOk"]


def test_an_rspec_or_dart_run_without_its_file_has_no_report(tmp_path: Path) -> None:
    def nothing(_out_dir: Path, _sink) -> None:
        return None

    assert _run(tmp_path, "rspec", "bundle exec rspec", nothing).reports == []
    assert _run(tmp_path, "dart", "dart test", nothing).reports == []


def test_a_broken_composer_file_names_no_package(tmp_path: Path) -> None:
    (tmp_path / "composer.json").write_text("{broken", encoding="utf-8")
    assert tr._composer_packages(tmp_path) == set()


def test_a_jest_report_keeps_what_it_can_read(tmp_path: Path) -> None:
    source = tmp_path / "jest.json"
    source.write_text("[1]", encoding="utf-8")
    assert converters.jest_json_to_junit(source, tmp_path / "j.xml") is None
    data = {
        "testResults": [
            "odd",
            {"name": "/elsewhere/b.test.js", "assertionResults": ["odd"]},
            {
                "name": "",
                "assertionResults": [{"title": "kept", "status": "passed"}],
            },
        ]
    }
    source.write_text(json.dumps(data), encoding="utf-8")
    report = converters.jest_json_to_junit(source, tmp_path / "j.xml", tmp_path)
    assert report is not None and _names(report) == ["kept"]
    assert converters._relative("/elsewhere/b.test.js", tmp_path) == (
        "/elsewhere/b.test.js"
    )
    assert converters._relative("a.js", None) == "a.js"


def test_a_skipped_dart_test_is_a_skip(tmp_path: Path) -> None:
    events = [
        {"type": "suite", "suite": {"id": 0, "path": "test/a_test.dart"}},
        {"type": "testStart", "test": {"id": 1, "name": "later", "suiteID": 0}},
        {"type": "testDone", "testID": 1, "result": "success", "skipped": True},
    ]
    report = converters.dart_json_to_junit(
        [json.dumps(e) for e in events], tmp_path / "j.xml"
    )
    assert report is not None
    (case,) = ET.parse(report).iter("testcase")
    assert case.find("skipped") is not None


def test_an_rspec_example_that_is_not_an_object_is_skipped(tmp_path: Path) -> None:
    source = tmp_path / "rspec.json"
    example = {"file_path": "./spec/a_spec.rb", "full_description": "A adds"}
    source.write_text(
        json.dumps({"examples": ["odd", {**example, "status": "passed"}]}),
        encoding="utf-8",
    )
    report = converters.rspec_json_to_junit(source, tmp_path / "j.xml")
    assert report is not None and _names(report) == ["A adds"]


def test_a_solution_folder_and_an_unresolvable_project_are_left_out(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    line = (
        'Project("{{2150E333-8FDC-42A3-9474-1A3956D46DE8}}") = "{0}", "{1}", "{{0}}"\n'
    )
    solution = tmp_path / "App.sln"
    solution.write_text(
        line.format("src", "src") + line.format("A", "A\\A.csproj"), encoding="utf-8"
    )
    assert dotnet.solution_projects(solution) == [(tmp_path / "A" / "A.csproj")]

    def broken(_self, *_args, **_kwargs):
        raise OSError("loop")

    monkeypatch.setattr(Path, "resolve", broken)
    assert dotnet.solution_projects(solution) == []


def test_an_unreadable_project_or_global_json_is_not_trusted(tmp_path: Path) -> None:
    assert dotnet._read(tmp_path) == ""
    (tmp_path / "global.json").write_text("{broken", encoding="utf-8")
    assert dotnet._uses_mtp(tmp_path) is False


def test_a_trx_duration_that_is_not_a_time_is_zero() -> None:
    result = ET.Element("UnitTestResult", {"duration": "aa:bb:cc"})
    assert trx.duration_ms(result) == 0.0


def test_dotnet_filters_need_a_usable_name() -> None:
    assert dotnet_filters([]) == {}
    assert dotnet_filters(["x::---"])["xunit_v3"] == []
