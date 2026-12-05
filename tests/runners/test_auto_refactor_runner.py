"""The Auto-Refactor runner the desktop app starts: it lists the files worth
reading, asks its agent to analyze, plan and (only when asked) execute, and
prints one JSON result line the app parses.

The agent is the runner's own placeholder until a real one exists, so the
analysis finds nothing; the tests also give it an agent that fails at each
step, and run ``main`` the way the app does.
"""

from __future__ import annotations

import json
import runpy
import sys
from pathlib import Path

import pytest
import runners.auto_refactor_runner as runner_module
from runners.auto_refactor_runner import AutoRefactorRunner, main

MARK = "__AUTO_REFACTOR_RESULT__:"


@pytest.fixture(autouse=True)
def _model(monkeypatch):
    monkeypatch.setattr(
        runner_module, "get_model_info_for_logs", lambda: {"model_label": "m"}
    )


@pytest.fixture
def project(tmp_path: Path) -> Path:
    (tmp_path / "src").mkdir()
    (tmp_path / "src" / "big.py").write_text("x = 1\n" * 30, encoding="utf-8")
    (tmp_path / "src" / "small.ts").write_text("let a = 1\n", encoding="utf-8")
    (tmp_path / "README.md").write_text("not code\n", encoding="utf-8")
    (tmp_path / "node_modules").mkdir()
    (tmp_path / "node_modules" / "dep.js").write_text("x", encoding="utf-8")
    (tmp_path / "bad.py").write_bytes(b"\xff\xfe not utf-8")
    return tmp_path


def _ready(project: Path, **kwargs) -> AutoRefactorRunner:
    runner = AutoRefactorRunner(str(project), **kwargs)
    runner.setup()
    return runner


def test_setup_gives_the_agent_the_model_and_a_thinking_level(project) -> None:
    runner = _ready(project, model="opus")

    assert runner.agent.config == {"model": "opus", "thinking_level": "medium"}
    assert runner.project_context.get_summary() == {"test": "summary"}
    assert runner.memory["memory_dir"] == project / "memory"
    runner.memory["clear"]()


def test_only_readable_source_files_are_listed_largest_first(project, capsys):
    files = _ready(project)._get_project_files()

    assert [f["path"] for f in files] == [
        str(Path("src") / "big.py"),
        str(Path("src") / "small.ts"),
    ]
    assert files[0]["lines"] == 31 and files[0]["extension"] == ".py"
    assert "Could not read" in capsys.readouterr().out


def test_a_full_analysis_previews_without_executing(project) -> None:
    result = _ready(project).run_full_analysis()

    assert result["status"] == "success"
    assert result["execution"]["auto_executed"] is False
    assert result["summary"] == {
        "issues_found": 0,
        "files_analyzed": 2,
        "refactoring_items": 0,
        "quick_wins": 0,
        "estimated_effort": "1 hour",
        "risk_level": "Medium",
    }


def test_the_summary_counts_high_priority_items_as_quick_wins(project) -> None:
    summary = _ready(project)._generate_summary(
        {"analysis": {"issues": [1, 2, 3]}, "files_analyzed": 4},
        {"plan": {"items": [{"priority": "high"}, {"priority": "low"}]}},
        {"execution": {"risk_assessment": {"overall_risk": "Low"}}},
    )

    assert summary["issues_found"] == 3 and summary["quick_wins"] == 1
    assert summary["risk_level"] == "Low"
    assert summary["estimated_effort"] == "Unknown"


class _Failing:
    def __init__(self, at: str):
        self.at = at

    def analyze_code(self, **kwargs):
        if self.at == "analyze":
            raise RuntimeError("model unreachable")
        return {"issues": []}

    def plan_refactoring(self, **kwargs):
        if self.at == "plan":
            raise RuntimeError("plan refused")
        return {"items": []}

    def execute_refactoring(self, **kwargs):
        raise RuntimeError("cannot write")


def test_an_analysis_that_fails_stops_the_run(project) -> None:
    runner = _ready(project)
    runner.agent = _Failing("analyze")

    result = runner.run_full_analysis()

    assert result == {
        "status": "error",
        "error": "model unreachable",
        "files_analyzed": 0,
    }


def test_a_plan_that_fails_stops_the_run(project) -> None:
    runner = _ready(project)
    runner.agent = _Failing("plan")

    assert runner.run_full_analysis() == {"status": "error", "error": "plan refused"}


def test_an_execution_that_fails_is_reported(project, capsys) -> None:
    runner = _ready(project)
    runner.agent = _Failing("execute")

    result = runner.execute_refactoring({"items": []}, auto_execute=True)

    assert result == {"status": "error", "error": "cannot write", "auto_executed": True}
    assert "Auto-execution disabled" not in capsys.readouterr().out


# -- main --------------------------------------------------------------------------------


def _main(monkeypatch, *argv: str) -> None:
    monkeypatch.setattr(sys, "argv", ["auto_refactor_runner", *argv])
    main()


def _result(out: str, mark: str = MARK) -> dict:
    start = out.index(mark) + len(mark)
    decoder = json.JSONDecoder()
    return decoder.raw_decode(out[start:].lstrip())[0]


def test_main_prints_the_result_line(project, monkeypatch, capsys) -> None:
    _main(monkeypatch, "--project-dir", str(project))

    out = capsys.readouterr().out
    assert _result(out)["status"] == "success"
    assert "__AUTO_REFACTOR_EXECUTION__" not in out


def test_main_executes_only_when_asked(project, monkeypatch, capsys) -> None:
    _main(monkeypatch, "--project-dir", str(project), "--auto-execute")

    out = capsys.readouterr().out
    assert _result(out, "__AUTO_REFACTOR_EXECUTION__:")["auto_executed"] is True


def test_main_refuses_a_missing_project(tmp_path, monkeypatch, capsys) -> None:
    with pytest.raises(SystemExit) as stopped:
        _main(monkeypatch, "--project-dir", str(tmp_path / "gone"))

    assert stopped.value.code == 1
    assert "does not exist" in capsys.readouterr().out


def test_without_its_dependencies_main_answers_an_empty_result(
    project, monkeypatch, capsys
) -> None:
    monkeypatch.setattr(runner_module, "_AVAILABLE", False)

    with pytest.raises(SystemExit) as stopped:
        _main(monkeypatch, "--project-dir", str(project))

    assert stopped.value.code == 0
    result = _result(capsys.readouterr().out)
    assert result["status"] == "error"
    assert result["summary"]["estimated_effort"] == "N/A"


@pytest.mark.parametrize(
    ("error", "said"),
    [
        (KeyboardInterrupt(), "interrupted by user"),
        (RuntimeError("disk full"), "Fatal error: disk full"),
    ],
)
def test_main_stops_on_an_interruption_or_a_crash(
    project, monkeypatch, capsys, error, said
) -> None:
    def broken(self):
        raise error

    monkeypatch.setattr(AutoRefactorRunner, "setup", broken)

    with pytest.raises(SystemExit) as stopped:
        _main(monkeypatch, "--project-dir", str(project))

    assert stopped.value.code == 1
    assert said in capsys.readouterr().out


def test_the_runner_as_a_script_masks_secrets_first(
    project, monkeypatch, capsys
) -> None:
    import foundation.log_redaction as redaction

    installed = []
    monkeypatch.setattr(
        redaction, "install_global_redaction", lambda: installed.append(True)
    )
    monkeypatch.setattr(sys, "path", list(sys.path))
    monkeypatch.setattr(
        sys, "argv", ["auto_refactor_runner", "--project-dir", str(project)]
    )

    runpy.run_path(runner_module.__file__, run_name="__main__")

    assert installed == [True]
    assert MARK in capsys.readouterr().out


def test_without_its_modules_the_runner_still_loads(monkeypatch, capsys) -> None:
    monkeypatch.setattr(sys, "path", list(sys.path))
    monkeypatch.setitem(sys.modules, "core.model_info", None)
    monkeypatch.setitem(sys.modules, "memory", None)

    namespace = runpy.run_path(runner_module.__file__, run_name="imported")

    assert namespace["_AVAILABLE"] is False
    assert namespace["get_model_info_for_logs"]() == "test-model"
    assert "Import error" in capsys.readouterr().out
