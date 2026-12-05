"""The flaky test detective at its edges: systems, a history that cannot be read or grows too long, tests that are not flaky enough, files that cannot be read."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from flaky_test_detective import history, insights
from flaky_test_detective.flaky_analyzer import (
    FlakyAnalyzer,
    FlakyCause,
    FlakyConfidence,
    FlakyReport,
    TestRun,
)
from flaky_test_detective.history import HISTORY_FILE, current_os, load_history, record
from flaky_test_detective.insights import (
    TestLocation,
    find_test_files,
    locate_test,
    source_causes,
)


def _write(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")


@pytest.mark.parametrize(
    ("windows", "macos", "expected"),
    [(True, False, "windows"), (False, True, "macos")],
)
def test_the_system_is_named(monkeypatch, windows, macos, expected):
    import foundation.platform as platform

    monkeypatch.setattr(platform, "is_windows", lambda: windows)
    monkeypatch.setattr(platform, "is_macos", lambda: macos)
    assert current_os() == expected


def test_a_history_that_cannot_be_read_starts_again(tmp_path: Path):
    _write(tmp_path / HISTORY_FILE, "{not json")
    assert load_history(tmp_path) == {}


def test_the_history_keeps_the_tests_seen_last(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(history, "_MAX_TESTS", 2)
    record(tmp_path, {"a": (2, 1)}, at="2026-01-01", os_name="linux", ci=False)
    record(tmp_path, {"b": (2, 1)}, at="2026-01-02", os_name="linux", ci=False)
    kept = record(tmp_path, {"c": (2, 1)}, at="2026-01-03", os_name="linux", ci=False)
    assert set(kept) == {"b", "c"}
    saved = json.loads((tmp_path / HISTORY_FILE).read_text(encoding="utf-8"))
    assert set(saved["tests"]) == {"b", "c"}


def test_a_history_that_cannot_be_written_is_still_returned(tmp_path: Path):
    # The folder the file goes in is a file: the write fails, the answer stays.
    _write(tmp_path / HISTORY_FILE.parent, "")
    kept = record(tmp_path, {"a": (3, 1)}, at="2026-01-01", os_name="linux", ci=False)
    assert set(kept) == {"a"}


def _runs(name: str, passed: list[bool], error: str = "") -> list[TestRun]:
    return [
        TestRun(test_name=name, passed=ok, error_message="" if ok else error)
        for ok in passed
    ]


def test_only_tests_with_enough_runs_that_both_pass_and_fail_are_flaky():
    analyzer = FlakyAnalyzer(flakiness_threshold=0.3, min_runs=3)
    runs = [
        *_runs("too_few", [True, False]),
        *_runs("always_green", [True] * 4),
        *_runs("rarely", [True, True, True, True, False]),
        *_runs("flaky", [True, False, False, True], "something odd"),
    ]
    report = analyzer.analyze(runs)
    assert [f.test_name for f in report.findings] == ["flaky"]
    [finding] = report.findings
    assert finding.probable_cause is FlakyCause.UNKNOWN
    assert finding.confidence is FlakyConfidence.LOW


def test_the_old_name_of_the_findings_still_writes_them():
    report = FlakyReport()
    report.flaky_tests = ["x"]  # type: ignore[list-item]
    assert report.findings == ["x"]


def test_folders_that_cannot_be_listed_links_and_other_files_are_passed_over(
    tmp_path: Path, monkeypatch
):
    _write(tmp_path / "tests" / "test_cart.py", "def test_a():\n    pass\n")
    _write(tmp_path / "tests" / "README.md", "# Tests\n")
    _write(tmp_path / "locked" / "test_hidden.py", "def test_b():\n    pass\n")
    try:
        (tmp_path / "tests" / "test_link.py").symlink_to(
            tmp_path / "tests" / "test_cart.py"
        )
    except (OSError, NotImplementedError):
        pass  # no links here: the other cases still hold
    iterdir = Path.iterdir

    def locked(self):
        if self.name == "locked":
            raise PermissionError("locked")
        return iterdir(self)

    monkeypatch.setattr(Path, "iterdir", locked)
    assert find_test_files(tmp_path) == ["tests/test_cart.py"]


def test_a_test_in_a_file_that_cannot_be_read_or_is_a_link_is_not_found(
    tmp_path: Path, monkeypatch
):
    _write(tmp_path / "tests" / "test_a.py", "def test_gone():\n    pass\n")
    files = ["tests/test_a.py"]
    try:
        (tmp_path / "tests" / "test_b.py").symlink_to(tmp_path / "tests" / "test_a.py")
        files.append("tests/test_b.py")
    except (OSError, NotImplementedError):
        # No symbolic links here: the unreadable file is still checked.
        files = ["tests/test_a.py"]
    read_text = Path.read_text

    def unreadable(self, *args, **kwargs):
        if self.name == "test_a.py":
            raise OSError("locked")
        return read_text(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", unreadable)
    assert locate_test(tmp_path, "test_gone", files) is None
    assert locate_test(tmp_path, "", files) is None


@pytest.mark.parametrize(
    ("name", "body_end"),
    [
        # A Python test that runs to the end of its file.
        ("tests/test_end.py::test_last", "    assert True"),
        # A test in a file named by its module, found without a container.
        ("test_last", "    assert True"),
    ],
)
def test_a_python_test_at_the_end_of_its_file(tmp_path: Path, name, body_end):
    _write(
        tmp_path / "tests" / "test_end.py",
        "def test_first():\n    pass\n\n\ndef test_last():\n    x = 1\n    assert True",
    )
    location = locate_test(tmp_path, name)
    assert location is not None
    assert location.body.endswith(body_end)


def test_a_braced_test_that_never_closes_is_read_to_the_end(tmp_path: Path):
    _write(
        tmp_path / "web" / "cart.test.ts",
        "it('adds', async () =>\n  expect(add()).toBe(true)\n",
    )
    location = locate_test(tmp_path, "adds", ["web/cart.test.ts"])
    assert location is not None and "expect(add())" in location.body


def test_a_container_of_dots_alone_gives_no_hint(tmp_path: Path):
    _write(tmp_path / "tests" / "test_x.py", "def test_dot():\n    pass\n")
    assert insights._container_hints("") == []
    assert insights._container_hints("..") == [""]
    assert locate_test(tmp_path, "test_dot", ["tests/test_x.py"]) is not None


def test_a_cause_keeps_three_lines_of_evidence_at_most():
    body = "\n".join(["def test_slow():"] + ["    time.sleep(1)"] * 5)
    location = TestLocation(path="tests/test_slow.py", line=10, body=body, source=body)
    causes = source_causes(location)
    timing = [c for c in causes if len(c.evidence) == 3]
    assert timing, causes
