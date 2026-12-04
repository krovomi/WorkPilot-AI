"""The bench judge's edges: each stack's command, missing toolchains, links, timeouts, reports."""

from __future__ import annotations

import json
import os
import signal
import sys
from pathlib import Path

import pytest
from bench import judge
from bench import reports as reports_module
from bench.judge import (
    Suite,
    _end_tree,
    _js_bin,
    _python,
    command_for,
    custom_suite,
    detect_suites,
    judge_env,
    link_dependencies,
    run_suites,
    timeout_seconds,
    unlink_dependencies,
)
from bench.layout import BenchError, check_run_id, read_json, write_json
from bench.reports import (
    parse_go_json,
    parse_jest_json,
    parse_junit,
    parse_trx,
    read_report,
)


def _write(root: Path, rel: str, text: str) -> Path:
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def _link(link: Path, target: Path) -> None:
    try:
        link.symlink_to(target, target_is_directory=target.is_dir())
    except (OSError, NotImplementedError):
        pytest.skip("symlinks need privileges on this platform")


def _tools(monkeypatch, **found: str | None) -> None:
    monkeypatch.setattr(judge, "find_executable", lambda name: found.get(name))


class TestSettings:
    def test_a_timeout_that_is_not_a_number_is_the_default(self, monkeypatch):
        monkeypatch.setenv(judge.TIMEOUT_ENV, "soon")
        assert timeout_seconds() == judge.DEFAULT_TIMEOUT

    def test_a_src_folder_goes_on_the_path(self, tmp_path):
        (tmp_path / "src").mkdir()
        assert judge_env(tmp_path)["PYTHONPATH"].split(os.pathsep) == [
            str(tmp_path),
            str(tmp_path / "src"),
        ]

    @pytest.mark.parametrize(
        ("judge_value", "message"),
        [
            ([1], "judge must be an object"),
            (
                {"argv": ["x", "{report}"], "report": "junit", "output": 3},
                "must be strings",
            ),
        ],
    )
    def test_a_custom_judge_is_checked(self, tmp_path, judge_value, message):
        _write(tmp_path, ".workpilot/bench.json", json.dumps({"judge": judge_value}))
        with pytest.raises(BenchError, match=message):
            custom_suite(tmp_path)


class TestDetect:
    def test_go_and_dotnet_tests_find_their_module(self, tmp_path):
        _write(tmp_path, "svc/go.mod", "module x\n")
        _write(tmp_path, "svc/pkg/a_test.go", "package pkg\n")
        _write(tmp_path, "App.Tests/App.Tests.csproj", "<Project/>")
        _write(tmp_path, "App.Tests/UnitTest.cs", "class T {}")
        suites = detect_suites(
            tmp_path, tmp_path, ["svc/pkg/a_test.go", "App.Tests/UnitTest.cs"]
        )
        assert [(s.kind, s.cwd, s.files) for s in suites] == [
            ("go", "svc", ["./pkg"]),
            ("dotnet", "App.Tests", ["App.Tests.csproj"]),
        ]

    @pytest.mark.parametrize(
        ("name", "message"),
        [
            ("pkg/a_test.go", "no go.mod above it"),
            ("Tests/A.cs", "no .csproj above it"),
            ("spec/a_spec.rb", "no judge for this kind of test"),
        ],
    )
    def test_a_test_without_its_toolchain_files_is_refused(
        self, tmp_path, name, message
    ):
        _write(tmp_path, name, "x")
        with pytest.raises(BenchError, match=message):
            detect_suites(tmp_path, tmp_path, [name])

    def test_nothing_to_run_is_refused(self, tmp_path):
        with pytest.raises(BenchError, match="no runnable test"):
            detect_suites(tmp_path, tmp_path, [])


class TestPython:
    def test_the_project_venv_comes_first(self, tmp_path, monkeypatch):
        monkeypatch.setattr(judge, "is_windows", lambda: False)
        python = _write(tmp_path, "venv/bin/python", "")
        assert _python(tmp_path) == str(python)

    def test_else_the_python_on_the_path(self, tmp_path, monkeypatch):
        _tools(monkeypatch, python="/usr/bin/python")
        assert _python(tmp_path) == "/usr/bin/python"

    def test_no_python_is_an_error(self, tmp_path, monkeypatch):
        _tools(monkeypatch)
        with pytest.raises(BenchError, match="no Python"):
            _python(tmp_path)


class TestLinks:
    def test_missing_sources_and_folders_are_skipped(self, tmp_path):
        project, copy = tmp_path / "p", tmp_path / "c"
        (project / "web" / "node_modules").mkdir(parents=True)
        copy.mkdir()
        link_dependencies(
            project, copy, "web"
        )  # copy/web is missing, no root node_modules
        assert not (copy / "web").exists() and not (copy / "node_modules").exists()

    def test_a_link_already_made_is_kept(self, tmp_path):
        project, copy = tmp_path / "p", tmp_path / "c"
        (project / "node_modules").mkdir(parents=True)
        copy.mkdir()
        _link(copy / "node_modules", project / "node_modules")
        link_dependencies(project, copy, ".")
        assert (copy / "node_modules").resolve() == (project / "node_modules").resolve()

    def test_an_unresolvable_link_is_set_aside_unless_the_aside_exists(
        self, tmp_path, monkeypatch
    ):
        project, copy = tmp_path / "p", tmp_path / "c"
        (project / "node_modules").mkdir(parents=True)
        (copy / "node_modules").mkdir(parents=True)
        (copy / "node_modules.agent").mkdir()
        real = Path.resolve

        def resolve(self, *args, **kwargs):
            if self == copy / "node_modules":
                raise OSError("loop")
            return real(self, *args, **kwargs)

        monkeypatch.setattr(Path, "resolve", resolve)
        with pytest.raises(BenchError, match="node_modules.agent already exists"):
            link_dependencies(project, copy, ".")

    def test_windows_gets_a_junction(self, tmp_path, monkeypatch):
        project, copy = tmp_path / "p", tmp_path / "c"
        (project / "node_modules").mkdir(parents=True)
        copy.mkdir()
        calls: list[list[str]] = []
        monkeypatch.setattr(judge, "is_windows", lambda: True)
        monkeypatch.setattr(
            judge.subprocess, "run", lambda argv, **kwargs: calls.append(argv)
        )
        link_dependencies(project, copy, ".")
        assert calls and calls[0][:4] == ["cmd", "/c", "mklink", "/J"]

    def test_a_junction_is_removed_and_a_failure_ignored(self, tmp_path, monkeypatch):
        folder = tmp_path / "node_modules"
        folder.mkdir()
        (folder / "kept").write_text("x", encoding="utf-8")
        monkeypatch.setattr(os.path, "isjunction", lambda p: True, raising=False)
        unlink_dependencies(tmp_path, [])  # rmdir of a non-empty folder fails
        assert (folder / "kept").exists()


class TestCommands:
    def _package(self, root: Path, runner: str, bin_field) -> None:
        _write(
            root, f"node_modules/{runner}/package.json", json.dumps({"bin": bin_field})
        )

    def test_the_runner_comes_from_the_project(self, tmp_path):
        self._package(tmp_path, "vitest", {"vitest": "vitest.mjs"})
        script = _write(tmp_path, "node_modules/vitest/vitest.mjs", "")
        assert _js_bin(tmp_path, ".", "vitest") == script.resolve()

    @pytest.mark.parametrize(
        ("bin_field", "message"),
        [
            ({"other": "x.js"}, "declares no executable"),
            ("bin/jest.js", "executable is missing"),
        ],
    )
    def test_a_runner_without_its_script_is_refused(self, tmp_path, bin_field, message):
        self._package(tmp_path, "jest", bin_field)
        with pytest.raises(BenchError, match=message):
            _js_bin(tmp_path, ".", "jest")

    def test_a_runner_not_installed_is_refused(self, tmp_path):
        with pytest.raises(BenchError, match="not installed"):
            _js_bin(tmp_path, "web", "vitest")

    @pytest.mark.parametrize("runner", ["vitest", "jest"])
    def test_js_commands(self, tmp_path, monkeypatch, runner):
        project, copy = tmp_path / "p", tmp_path / "c"
        self._package(project, runner, "cli.js")
        _write(project, f"node_modules/{runner}/cli.js", "")
        copy.mkdir()
        _tools(monkeypatch, node="/bin/node")
        suite = Suite(kind=runner, cwd=".", report="jest-json", files=["a.test.ts"])
        argv = command_for(suite, project, copy, tmp_path / "r.json")
        assert argv[0] == "/bin/node" and argv[-1] == "a.test.ts"
        assert ("run" in argv) == (runner == "vitest")

    @pytest.mark.parametrize(
        ("kind", "message"),
        [
            ("vitest", "no Node.js"),
            ("go", "no Go toolchain"),
            ("dotnet", "no .NET SDK"),
            ("ruby", "unknown suite kind"),
        ],
    )
    def test_a_missing_toolchain_is_an_error(
        self, tmp_path, monkeypatch, kind, message
    ):
        _tools(monkeypatch)
        suite = Suite(kind=kind, cwd=".", report="junit", files=["x"])
        with pytest.raises(BenchError, match=message):
            command_for(suite, tmp_path, tmp_path, tmp_path / "r")

    def test_go_and_dotnet_commands(self, tmp_path, monkeypatch):
        _tools(monkeypatch, go="/bin/go", dotnet="/bin/dotnet")
        report = tmp_path / "out" / "r.trx"
        go = command_for(
            Suite("go", ".", "go-json", ["./pkg"]), tmp_path, tmp_path, report
        )
        assert go == ["/bin/go", "test", "-json", "-count=1", "./pkg"]
        dotnet = command_for(
            Suite("dotnet", ".", "trx", ["A.csproj"]), tmp_path, tmp_path, report
        )
        assert dotnet[:3] == ["/bin/dotnet", "test", "A.csproj"]
        assert "trx;LogFileName=r.trx" in dotnet and str(report.parent) in dotnet


class _Process:
    pid = 999_999_999

    def __init__(self) -> None:
        self.killed = False

    def kill(self) -> None:
        self.killed = True


class TestRun:
    def test_ending_a_tree_that_is_gone(self, monkeypatch):
        monkeypatch.setattr(judge, "is_windows", lambda: False)

        def gone(pid, sig):
            raise ProcessLookupError

        monkeypatch.setattr(judge.os, "killpg", gone, raising=False)
        # Windows has neither process groups nor SIGKILL: the POSIX leg is faked there.
        monkeypatch.setattr(judge.signal, "SIGKILL", 9, raising=False)
        process = _Process()
        _end_tree(process)
        assert process.killed

    def test_ending_a_tree_on_windows(self, monkeypatch):
        calls: list[list[str]] = []
        monkeypatch.setattr(judge, "is_windows", lambda: True)
        monkeypatch.setattr(
            judge.subprocess, "run", lambda argv, **kw: calls.append(argv)
        )
        process = _Process()
        _end_tree(process)
        assert calls[0][:3] == ["taskkill", "/T", "/F"] and process.killed

    @pytest.mark.skipif(not hasattr(signal, "SIGKILL"), reason="POSIX process groups")
    def test_a_suite_past_its_time_is_stopped(self, tmp_path, monkeypatch):
        monkeypatch.setattr(judge, "timeout_seconds", lambda: 0.5)
        suite = Suite(
            kind="custom",
            cwd=".",
            report="go-json",
            argv=[sys.executable, "-c", "import time; time.sleep(30)"],
        )
        outcome = run_suites(
            [suite], tmp_path, tmp_path, tmp_path / "s", tmp_path / "log"
        )
        assert outcome.timed_out and "ran past" in outcome.errors[0]

    def test_custom_output_errors_and_missing_folders(self, tmp_path, monkeypatch):
        copy = tmp_path / "copy"
        copy.mkdir()
        _write(copy, "out/report.xml", "stale")
        script = (
            "import pathlib; pathlib.Path('out/report.xml').write_text("
            "'<testsuite><testcase name=\"t\"/></testsuite>')"
        )
        custom = Suite(
            "custom",
            ".",
            "junit",
            argv=[sys.executable, "-c", script],
            output="out/report.xml",
        )
        go = Suite(
            "custom",
            ".",
            "go-json",
            argv=[sys.executable, "-c", 'print(\'{"Test": "T", "Action": "pass"}\')'],
        )
        missing = Suite("custom", "gone", "junit", argv=["x", "{report}"])
        _tools(monkeypatch)
        no_go = Suite("go", ".", "go-json", files=["./..."])
        outcome = run_suites(
            [custom, go, missing, no_go],
            tmp_path,
            copy,
            tmp_path / "s",
            tmp_path / "log",
        )
        assert outcome.results == {"[custom:.] t": "pass", "[custom:.] ?/T": "pass"}
        assert "gone is missing in the copy" in outcome.errors
        assert any("no Go toolchain" in e for e in outcome.errors)


class TestReports:
    def test_reports_that_cannot_be_read(self, tmp_path, monkeypatch):
        assert read_report("junit", tmp_path / "missing.xml", tmp_path) == {}
        big = _write(tmp_path, "big.json", "{}")
        monkeypatch.setattr(reports_module, "MAX_REPORT_BYTES", 1)
        assert read_report("jest-json", big, tmp_path) == {}

    def test_a_report_that_raises_on_read(self, tmp_path, monkeypatch):
        report = _write(tmp_path, "r.json", "{}")

        def refuse(self):
            raise PermissionError("denied")

        monkeypatch.setattr(Path, "read_bytes", refuse)
        assert read_report("jest-json", report, tmp_path) == {}

    def test_each_format_is_read_and_an_unknown_one_is_empty(self, tmp_path):
        trx = _write(
            tmp_path,
            "r.trx",
            '<TestRun><Results><UnitTestResult testName="A" outcome="Passed"/></Results></TestRun>',
        )
        assert read_report("trx", trx, tmp_path) == {"A": "pass"}
        go = _write(
            tmp_path, "r.jsonl", '{"Package": "p", "Test": "T", "Action": "fail"}\n'
        )
        assert read_report("go-json", go, tmp_path) == {"p/T": "fail"}
        jest = _write(
            tmp_path,
            "r.json",
            json.dumps(
                {
                    "testResults": [
                        {
                            "name": "",
                            "assertionResults": [{"title": "a", "status": "passed"}],
                        }
                    ]
                }
            ),
        )
        assert read_report("jest-json", jest, tmp_path) == {"? > a": "pass"}
        assert read_report("tap", jest, tmp_path) == {}

    def test_malformed_parts_are_skipped(self, tmp_path):
        assert parse_junit(b'<testsuite><testcase classname="c"/></testsuite>') == {}
        assert parse_jest_json(b"not json", tmp_path) == {}
        assert parse_jest_json(b"[]", tmp_path) == {}
        jest = {
            "testResults": [
                3,
                {
                    "name": "/elsewhere/a.test.ts",
                    "assertionResults": [5, {"title": ""}],
                },
            ]
        }
        assert parse_jest_json(json.dumps(jest).encode(), tmp_path) == {}
        assert parse_trx(b"<not xml") == {}
        assert parse_trx(b'<TestRun><UnitTestResult outcome="Passed"/></TestRun>') == {}
        assert parse_go_json(b'{not json}\n[1]\n{"Test": 3}\n') == {}

    def test_a_file_outside_the_root_keeps_its_name(self, tmp_path):
        data = json.dumps(
            {
                "testResults": [
                    {
                        "name": "/elsewhere/a.test.ts",
                        "assertionResults": [{"title": "t", "status": "passed"}],
                    }
                ]
            }
        ).encode()
        assert parse_jest_json(data, tmp_path) == {"a.test.ts > t": "pass"}


class TestLayout:
    def test_an_invalid_run_id_is_refused(self):
        with pytest.raises(BenchError, match="invalid run id"):
            check_run_id("../x")

    def test_links_are_neither_read_nor_written(self, tmp_path):
        real = _write(tmp_path, "real.json", "{}")
        _link(tmp_path / "link.json", real)
        assert read_json(tmp_path / "link.json") is None
        with pytest.raises(BenchError, match="symbolic link"):
            write_json(tmp_path / "link.json", {})
