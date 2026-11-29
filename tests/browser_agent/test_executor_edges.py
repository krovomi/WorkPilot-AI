"""The E2E test executor: discovery, every runner's report and fallback, and the other stacks."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

import pytest
from browser_agent import e2e_stacks
from browser_agent import test_executor as executor_module
from browser_agent.models import TestInfo

Executor = executor_module.TestExecutor


def _write(root: Path, rel: str, text: str = "") -> Path:
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def _playwright_report() -> str:
    def spec(title, status, error=None):
        result = {"status": status, "duration": 12}
        if error:
            result["error"] = {"message": error}
        return {
            "title": title,
            "file": "e2e/login.spec.ts",
            "tests": [{"results": [result]}],
        }

    return json.dumps(
        {
            "suites": [
                {
                    "specs": [spec("logs in", "expected")],
                    "suites": [
                        {
                            "specs": [
                                spec("rejects", "unexpected", "boom"),
                                spec("later", "skipped"),
                            ]
                        }
                    ],
                }
            ]
        }
    )


def _pytest_report() -> str:
    return json.dumps(
        {
            "tests": [
                {
                    "nodeid": "e2e/test_shop.py::test_buy",
                    "outcome": "passed",
                    "duration": 0.5,
                },
                {
                    "nodeid": "e2e/test_shop.py::test_flaky",
                    "outcome": "xfailed",
                    "duration": 0.1,
                },
                {
                    "nodeid": "e2e/test_shop.py::test_pay",
                    "outcome": "failed",
                    "duration": 0.2,
                    "call": {"longrepr": "AssertionError"},
                },
            ]
        }
    )


@pytest.fixture
def project(tmp_path: Path) -> Path:
    _write(tmp_path, "e2e/login.spec.ts")
    _write(tmp_path, "e2e/test_shop.py")
    _write(tmp_path, "e2e/checkout.cy.ts")
    _write(tmp_path, "e2e/app_test.go")
    return tmp_path


def _fake_run(monkeypatch, answers: dict[str, object]):
    """``subprocess.run`` answering by the tool the command names."""
    calls: list[list[str]] = []

    def run(cmd, **kwargs):
        calls.append(cmd)
        tool = next(
            key
            for key in answers
            if key in cmd[1:3] or Path(cmd[0]).name.startswith(key)
        )
        answer = answers[tool]
        if isinstance(answer, BaseException):
            raise answer
        return answer

    monkeypatch.setattr(executor_module.subprocess, "run", run)
    return calls


class TestDiscovery:
    def test_npx_falls_back_to_its_bare_name(self, monkeypatch):
        monkeypatch.setattr(executor_module.shutil, "which", lambda name: None)
        assert executor_module._resolve_npx() in ("npx", "npx.cmd")

    def test_a_root_that_cannot_be_listed_has_no_folder(self, tmp_path):
        file = _write(tmp_path, "not-a-folder")
        assert executor_module._on_disk(file, "e2e") is None

    def test_each_file_is_listed_once_with_its_runner(self, project):
        _write(project, "e2e/test_cart_test.py")  # two patterns, one file
        found = {t.path: t.type for t in Executor(project).discover_tests()}
        assert found == {
            "e2e/login.spec.ts": "playwright",
            "e2e/test_shop.py": "pytest",
            "e2e/test_cart_test.py": "pytest",
            "e2e/checkout.cy.ts": "cypress",
            "e2e/app_test.go": "go",
        }

    def test_nothing_to_run_is_an_empty_run(self, tmp_path):
        result = Executor(tmp_path).run_tests()
        assert (result.total, result.results) == (0, [])


class TestRun:
    def test_every_runner_report_is_read(self, project, monkeypatch):
        calls = _fake_run(
            monkeypatch,
            {
                "playwright": subprocess.CompletedProcess(
                    [], 1, _playwright_report(), ""
                ),
                "pytest": subprocess.CompletedProcess([], 1, _pytest_report(), ""),
                "cypress": subprocess.CompletedProcess([], 0, "", ""),
                "go": subprocess.CompletedProcess([], 1, "FAIL ./e2e", ""),
            },
        )
        result = Executor(project).run_tests()
        statuses = sorted((r.name, r.status) for r in result.results)
        assert statuses == [
            ("app_test", "failed"),
            ("checkout.cy", "passed"),
            ("later", "skipped"),
            ("logs in", "passed"),
            ("rejects", "failed"),
            ("test_buy", "passed"),
            ("test_flaky", "skipped"),
            ("test_pay", "failed"),
        ]
        assert (result.total, result.passed, result.failed, result.skipped) == (
            8,
            3,
            3,
            2,
        )
        rejects = next(r for r in result.results if r.name == "rejects")
        assert rejects.error_message == "boom" and rejects.duration_ms == 12
        assert len(calls) == 4

    def test_only_the_files_asked_for_run_given_either_way(self, project, monkeypatch):
        calls = _fake_run(
            monkeypatch,
            {
                "playwright": subprocess.CompletedProcess([], 0, "{}", ""),
                "pytest": subprocess.CompletedProcess([], 0, "{}", ""),
            },
        )
        Executor(project).run_tests(
            ["e2e/login.spec.ts", str(project / "e2e" / "test_shop.py")]
        )
        assert [c[-1] for c in calls] == ["e2e/login.spec.ts", "e2e/test_shop.py"]

    def test_an_unreadable_report_falls_back_to_the_exit_code(
        self, project, monkeypatch
    ):
        _fake_run(
            monkeypatch,
            {
                "playwright": subprocess.CompletedProcess(
                    [], 1, "not json", "browser crashed"
                ),
                "pytest": subprocess.CompletedProcess([], 0, "1 passed", ""),
            },
        )
        result = Executor(project).run_tests(["e2e/login.spec.ts", "e2e/test_shop.py"])
        by_name = {r.name: r for r in result.results}
        assert by_name["login.spec"].status == "failed"
        assert by_name["login.spec"].error_message == "browser crashed"
        assert (
            by_name["test_shop"].status == "passed"
            and by_name["test_shop"].error_message is None
        )

    def test_runners_that_hang_or_are_missing_are_errors(self, project, monkeypatch):
        _fake_run(
            monkeypatch,
            {
                "playwright": subprocess.TimeoutExpired("npx", 300),
                "pytest": subprocess.TimeoutExpired("python", 300),
            },
        )
        result = Executor(project).run_tests(["e2e/login.spec.ts", "e2e/test_shop.py"])
        assert {r.status for r in result.results} == {"error"}
        assert all("timed out" in r.error_message for r in result.results)
        _fake_run(monkeypatch, {"playwright": FileNotFoundError("npx")})
        (missing,) = Executor(project).run_tests(["e2e/login.spec.ts"]).results
        assert (
            missing.status == "error"
            and "npm install @playwright/test" in missing.error_message
        )


class TestOtherStacks:
    def test_gradle_runs_each_class_through_its_wrapper_or_the_installed_tool(
        self, tmp_path, monkeypatch
    ):
        monkeypatch.setattr(e2e_stacks, "is_windows", lambda: False)
        monkeypatch.setattr(e2e_stacks.shutil, "which", lambda name: None)
        files = ["src/test/LoginIT.kt", "src/test/CartTest.java"]
        assert e2e_stacks._jvm(tmp_path, files) == [
            ["gradle", "test", "--tests", "CartTest", "--tests", "LoginIT"]
        ]
        _write(tmp_path, "gradlew")
        assert e2e_stacks._jvm(tmp_path, files)[0][0] == str(tmp_path / "gradlew")

    def test_laravel_browser_tests_run_through_dusk(self, tmp_path, monkeypatch):
        monkeypatch.setattr(e2e_stacks.shutil, "which", lambda name: None)
        assert (
            e2e_stacks._phpunit(tmp_path, ["tests/Browser/LoginTest.php"])[0][1]
            == "vendor/bin/phpunit"
        )
        _write(tmp_path, "artisan")
        assert e2e_stacks._phpunit(tmp_path, ["tests/Browser/LoginTest.php"]) == [
            ["php", "artisan", "dusk", "tests/Browser/LoginTest.php"]
        ]
        assert (
            e2e_stacks._phpunit(tmp_path, ["tests/Unit/MathTest.php"])[0][1]
            == "vendor/bin/phpunit"
        )

    def test_a_stack_run_reads_exit_codes_and_timeouts(self, tmp_path, monkeypatch):
        tests = [
            TestInfo(name="a_test", path="a_test.go", type="go"),
            TestInfo(name="b_test", path="b_test.go", type="go"),
        ]
        answers = iter(
            [
                subprocess.CompletedProcess([], 0, "ok", ""),
                subprocess.CompletedProcess([], 2, "", "panic: nil map"),
                subprocess.TimeoutExpired("go", 600),
            ]
        )

        def run(cmd, **kwargs):
            answer = next(answers)
            if isinstance(answer, BaseException):
                raise answer
            return answer

        monkeypatch.setattr(e2e_stacks.subprocess, "run", run)
        passed = e2e_stacks.run_kind(tmp_path, "go", tests)
        assert [r.status for r in passed] == ["passed", "passed"] and passed[
            0
        ].error_message is None
        failed = e2e_stacks.run_kind(tmp_path, "go", tests)
        assert {r.status for r in failed} == {"failed"} and "panic: nil map" in failed[
            0
        ].error_message
        timed_out = e2e_stacks.run_kind(tmp_path, "go", tests)
        assert timed_out[0].status == "error" and timed_out[0].duration_ms == 300_000


def test_a_run_of_pytest_files_alone_starts_no_playwright(project, monkeypatch):
    calls = _fake_run(
        monkeypatch,
        {"pytest": subprocess.CompletedProcess([], 0, _pytest_report(), "")},
    )
    result = Executor(project).run_tests(["e2e/test_shop.py"])
    assert len(calls) == 1 and result.total == 3
