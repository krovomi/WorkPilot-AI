"""The pre-commit hooks at their edges: a module that is not there, a scanner or archive that fails, an architecture report that drifts or does not hold, git that cannot stage."""

from __future__ import annotations

import io
import json
import os
import subprocess
import sys
from pathlib import Path

import hooks.precommit as precommit
import pytest
from hooks.precommit import (
    HOOK_EXIT_INFRASTRUCTURE_ERROR,
    HOOK_EXIT_OK,
    HOOK_EXIT_VIOLATION,
    _git_stage,
    run_attribution_update,
    run_drift_check,
    run_gen_tests_check,
    run_license_check,
)

JUNIT = '<?xml version="1.0"?><testsuites><testsuite name="s">{cases}</testsuite></testsuites>'


def _junit(path: Path, names: list[str], failed: bool = False) -> Path:
    body = "<failure>boom</failure>" if failed else ""
    cases = "".join(
        f'<testcase classname="x" name="{n}" time="0.01">{body}</testcase>'
        for n in names
    )
    path.write_text(JUNIT.format(cases=cases), encoding="utf-8")
    return path


def _package_json(root: Path) -> None:
    (root / "package.json").write_text(
        json.dumps({"name": "demo", "license": "MIT", "dependencies": {"react": "1"}}),
        encoding="utf-8",
    )


# -- a module that is not there ---------------------------------------------------


@pytest.mark.parametrize(
    ("module", "run", "words"),
    [
        ("license_governance", run_license_check, "[license-check]"),
        ("architecture_drift", run_drift_check, "[drift-check]"),
        ("generational_tests", run_gen_tests_check, "[gen-tests-check]"),
        ("license_governance", run_attribution_update, "[attribution-update]"),
    ],
)
def test_a_check_whose_module_is_missing_lets_the_commit_through(
    tmp_path: Path, monkeypatch, module, run, words
):
    monkeypatch.setitem(sys.modules, module, None)
    err = io.StringIO()
    assert run(tmp_path, stderr=err) == HOOK_EXIT_OK
    assert words in err.getvalue() and "not available" in err.getvalue()


# -- scanners that fail ---------------------------------------------------------------


class _BrokenScanner:
    def __init__(self, **_kwargs) -> None:
        pass

    def scan(self):
        raise RuntimeError("manifest unreadable")


def test_a_license_scanner_that_fails_is_an_infrastructure_error(
    tmp_path: Path, monkeypatch
):
    import license_governance

    monkeypatch.setattr(license_governance, "LicenseScanner", _BrokenScanner)
    err = io.StringIO()
    assert run_license_check(tmp_path, stderr=err) == HOOK_EXIT_INFRASTRUCTURE_ERROR
    assert "scanner error" in err.getvalue()
    assert (
        run_attribution_update(tmp_path, stderr=err) == HOOK_EXIT_INFRASTRUCTURE_ERROR
    )


def test_an_attribution_that_cannot_be_written_is_an_infrastructure_error(
    tmp_path: Path, monkeypatch
):
    import license_governance

    def refuse(*_args, **_kwargs):
        raise OSError("read-only")

    monkeypatch.setattr(license_governance, "write_attribution", refuse)
    _package_json(tmp_path)
    err = io.StringIO()
    rc = run_attribution_update(tmp_path, stderr=err)
    assert rc == HOOK_EXIT_INFRASTRUCTURE_ERROR
    assert "write failed" in err.getvalue()


# -- architecture drift ------------------------------------------------------------------


def _violation(index: int, severity: str = "error") -> dict:
    return {
        "type": "layer_violation",
        "severity": severity,
        "file": f"src/domain/m{index}.py",
        "line": index,
        "import_target": "infrastructure.db",
        "rule": "domain must not import infrastructure",
        "description": f"domain module {index} imports the database",
    }


def _baseline(root: Path, violations: list[dict]) -> None:
    path = root / ".workpilot" / "architecture" / "baseline.json"
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps({"violations": violations}), encoding="utf-8")


def _report(root: Path, payload: object) -> Path:
    path = root / "architecture-report.json"
    path.write_text(json.dumps(payload), encoding="utf-8")
    return path


def test_new_errors_over_the_baseline_block_the_commit(tmp_path: Path):
    _baseline(tmp_path, [_violation(0)])
    report = _report(
        tmp_path,
        {
            "status": "rejected",
            "violations": [_violation(i) for i in range(12)],
            "warnings": [],
        },
    )
    err = io.StringIO()
    rc = run_drift_check(tmp_path, current_report=report, stderr=err)
    assert rc == HOOK_EXIT_VIOLATION
    text = err.getvalue()
    assert "BLOCKED — severity=critical" in text
    assert "new_violations=11" in text and "... and 1 more" in text
    assert "  - layer_violation in src/domain/m" in text


def test_a_report_with_no_new_violation_passes(tmp_path: Path, capsys):
    _baseline(tmp_path, [_violation(0)])
    report = _report(
        tmp_path,
        {"violations": [], "warnings": [_violation(1, "warning")]},
    )
    assert run_drift_check(tmp_path, current_report=report) == HOOK_EXIT_OK
    assert "OK — severity=low (new=1, resolved=1)" in capsys.readouterr().out
    err = io.StringIO()
    rc = run_drift_check(tmp_path, current_report=report, block_on="low", stderr=err)
    assert rc == HOOK_EXIT_VIOLATION


@pytest.mark.parametrize(
    "payload",
    [
        "not json",
        ["a list"],
        {"violations": "none"},
        {"violations": [{"type": "layer_violation"}]},
    ],
)
def test_a_report_that_does_not_hold_is_an_infrastructure_error(
    tmp_path: Path, payload
):
    _baseline(tmp_path, [])
    path = tmp_path / "architecture-report.json"
    if isinstance(payload, str):
        path.write_text(payload, encoding="utf-8")
    else:
        path.write_text(json.dumps(payload), encoding="utf-8")
    err = io.StringIO()
    rc = run_drift_check(tmp_path, current_report=path, stderr=err)
    assert rc == HOOK_EXIT_INFRASTRUCTURE_ERROR
    assert "could not read current report" in err.getvalue()


# -- generational tests -----------------------------------------------------------------


def test_an_archive_that_cannot_be_read_lets_the_commit_through(
    tmp_path: Path, monkeypatch
):
    import generational_tests

    def broken(_self):
        raise OSError("archive locked")

    monkeypatch.setattr(
        generational_tests.GenerationalArchive, "list_generations", broken
    )
    err = io.StringIO()
    junit = _junit(tmp_path / "junit.xml", ["ok"])
    assert run_gen_tests_check(tmp_path, junit_xml=junit, stderr=err) == HOOK_EXIT_OK
    assert "could not read archive" in err.getvalue()


def test_a_comparison_that_fails_is_an_infrastructure_error(
    tmp_path: Path, monkeypatch
):
    import generational_tests

    junit = _junit(tmp_path / "junit.xml", ["ok"])
    generational_tests.GenerationalArchive(project_dir=tmp_path).capture(
        "v1", junit_xml=junit
    )

    def broken(_self, *_args, **_kwargs):
        raise ValueError("generation unreadable")

    monkeypatch.setattr(generational_tests.GenerationalArchive, "compare", broken)
    err = io.StringIO()
    rc = run_gen_tests_check(tmp_path, junit_xml=junit, stderr=err)
    assert rc == HOOK_EXIT_INFRASTRUCTURE_ERROR
    assert "compare failed" in err.getvalue()


def test_many_regressions_are_listed_ten_at_most(tmp_path: Path):
    from generational_tests import GenerationalArchive

    names = [f"t{i}" for i in range(12)]
    GenerationalArchive(project_dir=tmp_path).capture(
        "v1", junit_xml=_junit(tmp_path / "base.xml", names)
    )
    err = io.StringIO()
    rc = run_gen_tests_check(
        tmp_path, junit_xml=_junit(tmp_path / "now.xml", names, failed=True), stderr=err
    )
    assert rc == HOOK_EXIT_VIOLATION
    assert "... and 2 more" in err.getvalue()


# -- staging the attribution ------------------------------------------------------------


def _clean_git_env(monkeypatch) -> None:
    for name in list(os.environ):
        if name.startswith("GIT_"):
            monkeypatch.delenv(name)


def test_the_attribution_is_staged_in_a_repository(tmp_path: Path, monkeypatch, capsys):
    _clean_git_env(monkeypatch)
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    _package_json(tmp_path)
    assert run_attribution_update(tmp_path) == HOOK_EXIT_OK
    assert "+ staged" in capsys.readouterr().out
    staged = subprocess.run(
        ["git", "-C", str(tmp_path), "diff", "--cached", "--name-only"],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.split()
    assert staged == ["ATTRIBUTION.md"]


def test_without_git_or_a_repository_nothing_is_staged(tmp_path: Path, monkeypatch):
    _clean_git_env(monkeypatch)
    target = tmp_path / "ATTRIBUTION.md"
    target.write_text("# Attribution\n", encoding="utf-8")
    err = io.StringIO()
    # Not a repository: git refuses quietly.
    monkeypatch.setenv("GIT_CEILING_DIRECTORIES", str(tmp_path.parent))
    assert _git_stage(target, stderr=err) is False
    assert err.getvalue() == ""

    monkeypatch.setattr(precommit.shutil, "which", lambda _name: None)
    assert _git_stage(target, stderr=err) is False

    monkeypatch.setattr(precommit.shutil, "which", lambda _name: "/usr/bin/git")

    def broken(*_args, **_kwargs):
        raise OSError("cannot run git")

    monkeypatch.setattr(precommit.subprocess, "run", broken)
    assert _git_stage(target, stderr=err) is False
    assert "git add failed" in err.getvalue()
