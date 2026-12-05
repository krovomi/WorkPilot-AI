"""The bench runner: one command per call, one JSON line back.

The bench itself is tested in tests/bench/; here the runner's routing of
each command and its refusals, with the bench functions as stand-ins.
"""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[2] / "apps" / "backend"


@pytest.fixture
def mod():
    path = BACKEND / "runners" / "bench_runner.py"
    spec = importlib.util.spec_from_file_location("bench_runner_under_test", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def project(tmp_path: Path) -> Path:
    (tmp_path / ".git").mkdir()
    return tmp_path


def _call(mod, monkeypatch, capsys, *argv) -> tuple[int, dict]:
    monkeypatch.setattr(sys, "argv", ["bench_runner.py", *argv])
    code = 0
    try:
        mod.main()
    except SystemExit as exit_info:
        code = exit_info.code
    return code, json.loads(capsys.readouterr().out.strip().splitlines()[-1])


def test_table_answers_the_bench_table(mod, project, monkeypatch, capsys) -> None:
    monkeypatch.setattr(mod, "table", lambda p: [{"model": "m", "passed": 3}])
    code, out = _call(mod, monkeypatch, capsys, "table", "--project-dir", str(project))
    assert code == 0
    assert out == {"data": {"table": [{"model": "m", "passed": 3}]}}


def test_prepare_passes_specs_engines_and_commits(mod, project, monkeypatch, capsys):
    seen = {}

    def prepare(project_dir, specs, engines, commits, run_id):
        seen.update(specs=specs, engines=engines, commits=commits, run_id=run_id)
        return {"runId": "r1"}

    monkeypatch.setattr(mod, "prepare", prepare)
    code, out = _call(
        mod,
        monkeypatch,
        capsys,
        "prepare",
        "--project-dir",
        str(project),
        "--specs",
        '["001-x"]',
        "--engines",
        '[{"provider": "claude", "model": "sonnet", "effort": "low"}]',
        "--run-id",
        "r1",
    )
    assert code == 0
    assert out == {"data": {"runId": "r1"}}
    assert seen["specs"] == ["001-x"]
    assert seen["run_id"] == "r1"
    assert len(seen["engines"]) == 1


def test_judge_and_discard_need_a_run_id(mod, project, monkeypatch, capsys) -> None:
    code, out = _call(
        mod, monkeypatch, capsys, "discard", "--project-dir", str(project)
    )
    assert code == 2
    assert out == {"error": "--run-id is required"}


def test_judge_reads_the_build_outcome(mod, project, monkeypatch, capsys) -> None:
    seen = {}

    def judge_build(project_dir, run_id, build, outcome, **kwargs):
        seen.update(run_id=run_id, build=build, outcome=outcome, **kwargs)
        return {"verdict": "pass"}

    monkeypatch.setattr(mod, "judge_build", judge_build)
    code, out = _call(
        mod,
        monkeypatch,
        capsys,
        "judge",
        "--project-dir",
        str(project),
        "--run-id",
        "r1",
        "--build",
        "b3",
        "--outcome",
        "ended",
        "--exit-code",
        "0",
    )
    assert code == 0
    assert out == {"data": {"verdict": "pass"}}
    assert seen == {
        "run_id": "r1",
        "build": "b3",
        "outcome": "ended",
        "exit_code": 0,
        "started_at": None,
        "ended_at": None,
    }


def test_discard_removes_the_run(mod, project, monkeypatch, capsys) -> None:
    monkeypatch.setattr(mod, "discard", lambda p, run_id: {"discarded": run_id})
    code, out = _call(
        mod,
        monkeypatch,
        capsys,
        "discard",
        "--project-dir",
        str(project),
        "--run-id",
        "r9",
    )
    assert code == 0
    assert out == {"data": {"discarded": "r9"}}


def test_a_folder_that_is_not_a_repository_is_refused(
    mod, tmp_path, monkeypatch, capsys
):
    code, out = _call(mod, monkeypatch, capsys, "table", "--project-dir", str(tmp_path))
    assert code == 2
    assert out == {"error": "the project is not a git repository"}


@pytest.mark.parametrize(
    ("specs", "error"),
    [
        ("{not json", "specs is not JSON"),
        ("[" + '"a",' * 6000 + '"a"]', "specs is too long"),
    ],
)
def test_specs_must_be_short_json(
    mod, project, monkeypatch, capsys, specs, error
) -> None:
    code, out = _call(
        mod,
        monkeypatch,
        capsys,
        "discover",
        "--project-dir",
        str(project),
        "--specs",
        specs,
    )
    assert code == 2
    assert out == {"error": error}


def test_an_unexpected_failure_is_named(mod, project, monkeypatch, capsys) -> None:
    def broken(project_dir):
        raise KeyError("rows")

    monkeypatch.setattr(mod, "table", broken)
    code, out = _call(mod, monkeypatch, capsys, "table", "--project-dir", str(project))
    assert code == 1
    assert out == {"error": "KeyError: 'rows'"}


def test_discover_reads_specs_and_commits(mod, project, monkeypatch, capsys) -> None:
    seen = {}

    def discover(project_dir, specs, commits):
        seen.update(specs=specs, commits=commits)
        return [{"spec": specs[0]}]

    monkeypatch.setattr(mod, "discover", discover)
    code, out = _call(
        mod,
        monkeypatch,
        capsys,
        "discover",
        "--project-dir",
        str(project),
        "--specs",
        '["001-x"]',
        "--commits",
        '{"001-x": "' + "a" * 40 + '"}',
    )
    assert code == 0
    assert out == {"data": {"cases": [{"spec": "001-x"}]}}
    assert seen["specs"] == ["001-x"]
    assert seen["commits"] == {"001-x": "a" * 40}
