"""The generational archive routes: a folder that is refused, a generation deleted, a label or an archive that does not hold."""

from __future__ import annotations

from pathlib import Path

import pytest
from generational_tests import api as gen_api
from generational_tests.api import (
    CaptureRequest,
    CompareRequest,
    capture,
    compare,
    delete,
    list_generations,
)

JUNIT = (
    '<testsuite name="s"><testcase classname="pkg.T" name="ok" time="0.1"/></testsuite>'
)


def test_a_folder_that_does_not_exist_is_refused_by_every_route(tmp_path: Path):
    missing = str(tmp_path / "missing")
    answers = [
        list_generations(missing),
        capture(CaptureRequest(project_path=missing, label="v1", report=JUNIT)),
        compare(
            CompareRequest(project_path=missing, baseline_label="v1", report=JUNIT)
        ),
        delete("v1", missing),
    ]
    for answer in answers:
        assert answer["success"] is False
        assert str(tmp_path) not in answer["error"]


def test_a_generation_is_captured_then_deleted(tmp_path: Path):
    project = str(tmp_path)
    captured = capture(CaptureRequest(project_path=project, label="v1", report=JUNIT))
    assert captured["success"]
    first, second = delete("v1", project), delete("v1", project)
    assert first == {"success": True, "deleted": True}
    assert second == {"success": True, "deleted": False}
    listed = list_generations(project)
    assert listed["generations"] == []


def test_a_label_that_does_not_hold_is_refused(tmp_path: Path):
    project = str(tmp_path)
    bad = "../escape"
    captured = capture(CaptureRequest(project_path=project, label=bad, report=JUNIT))
    compared = compare(
        CompareRequest(
            project_path=project, baseline_label="never-captured", report=JUNIT
        )
    )
    deleted = delete(bad, project)
    assert captured["success"] is False
    assert compared["success"] is False
    assert deleted["success"] is False


def test_an_archive_that_breaks_is_reported_without_its_detail(
    tmp_path: Path, monkeypatch
):
    class Broken:
        def __init__(self, **_kwargs):
            raise OSError("/home/someone/archive")

    monkeypatch.setattr(gen_api, "GenerationalArchive", Broken)
    project = str(tmp_path)
    answers = [
        list_generations(project),
        capture(CaptureRequest(project_path=project, label="v1", report=JUNIT)),
        compare(
            CompareRequest(project_path=project, baseline_label="v1", report=JUNIT)
        ),
        delete("v1", project),
    ]
    for answer in answers:
        assert answer["success"] is False
        assert "/home/someone" not in answer["error"]


@pytest.mark.parametrize("route", ["capture", "compare"])
def test_an_empty_report_answers_its_code(tmp_path: Path, route):
    project = str(tmp_path)
    if route == "capture":
        answer = capture(CaptureRequest(project_path=project, label="v1", report=" "))
    else:
        answer = compare(
            CompareRequest(project_path=project, baseline_label="v1", report=" ")
        )
    assert answer["success"] is False
    assert answer["error"].startswith("report.")


def test_a_comparison_needs_a_run_to_compare(tmp_path: Path):
    from generational_tests import GenerationalArchive, parse_junit_xml

    archive = GenerationalArchive(project_dir=tmp_path)
    archive.capture("v1", outcomes=parse_junit_xml(JUNIT))
    with pytest.raises(ValueError, match="current_outcomes"):
        archive.compare("v1")
