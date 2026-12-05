"""The goal at its edges: a command that does not parse or never stops, a gate that fails, files that cannot be read or written, a spend that cannot be counted."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

import goal.check as goal_check
import goal.protect as goal_protect
import pytest
from goal.check import GoalRun, _kill_group, command_script, run_goal
from goal.gate import (
    RESULT_FILENAME,
    GoalVerdict,
    _task_branch_settings,
    evaluate_goal,
    fix_request,
    fork_bases,
    record_verdict,
)
from goal.protect import changed_paths, matches, protected_changes
from goal.spec import GoalConfigError, GoalSpec, parse_goal
from goal.spend import task_spend

# -- the command ---------------------------------------------------------------------


def test_a_command_that_does_not_parse_names_no_script_and_does_not_run(
    tmp_path: Path,
):
    spec = GoalSpec(command='pytest "unclosed')
    assert command_script(spec, tmp_path) is None
    run = run_goal(spec, tmp_path)
    assert run.status == "error" and "cannot be parsed" in run.detail
    empty = run_goal(GoalSpec(command="   "), tmp_path)
    assert empty.status == "error" and empty.detail == "the command is empty"


def test_a_path_that_is_not_a_file_is_not_the_script(tmp_path: Path):
    (tmp_path / "scripts").mkdir()
    assert command_script(GoalSpec(command="./scripts run"), tmp_path) is None


class _Stuck:
    """A process that never answers in time."""

    pid = 2_000_000_000
    returncode = None

    def __init__(self, *_args, **_kwargs) -> None:
        self.waits = 0

    def communicate(self, timeout=None):
        raise subprocess.TimeoutExpired("goal", timeout)

    def wait(self, timeout=None):
        self.waits += 1
        raise subprocess.TimeoutExpired("goal", timeout)


def test_a_group_already_gone_is_left_alone():
    _kill_group(_Stuck())  # no such group: nothing to kill, no exception


def test_a_group_that_outlives_both_signals_is_given_up(monkeypatch):
    sent: list[int] = []
    # The POSIX leg runs on every OS: Windows has neither os.killpg nor SIGKILL.
    monkeypatch.setattr(goal_check, "is_windows", lambda: False)
    monkeypatch.setattr(goal_check.signal, "SIGKILL", 9, raising=False)
    monkeypatch.setattr(
        goal_check.os, "killpg", lambda _pid, sig: sent.append(sig), raising=False
    )
    process = _Stuck()
    _kill_group(process)
    assert len(sent) == 2 and process.waits == 2


def test_a_hang_whose_output_never_comes_is_unmet_without_output(tmp_path: Path):
    run = run_goal(GoalSpec(command="pytest -q", timeout_s=10), tmp_path, popen=_Stuck)
    assert run.status == "unmet" and run.timed_out is True
    assert run.output_tail == ""


def test_a_command_that_says_nothing_has_no_output(tmp_path: Path):
    class Silent:
        returncode = 0

        def __init__(self, *_args, **_kwargs) -> None:
            pass

        def communicate(self, timeout=None):
            return None, None

    run = run_goal(GoalSpec(command="pytest -q"), tmp_path, popen=Silent)
    assert run.status == "met" and run.output_tail == ""


# -- the gate ------------------------------------------------------------------------


def test_only_an_unmet_goal_gives_the_fixer_an_issue():
    assert GoalVerdict("met", "ok").issues() == []


def test_a_metadata_file_that_is_not_an_object_has_no_base(tmp_path: Path):
    (tmp_path / "task_metadata.json").write_text("[]", encoding="utf-8")
    assert _task_branch_settings(tmp_path) == (None, False)


def test_the_default_branch_of_the_environment_is_a_fork_base(
    tmp_path: Path, monkeypatch
):
    monkeypatch.setenv("DEFAULT_BRANCH", "trunk")
    assert fork_bases(tmp_path, None)[:2] == ["origin/trunk", "trunk"]


def test_a_runner_that_fails_is_an_error_not_a_crash(tmp_path: Path):
    def broken(_spec, _worktree):
        raise RuntimeError("runner down")

    verdict = evaluate_goal(
        GoalSpec(command="pytest"), tmp_path, tmp_path, runner=broken
    )
    assert verdict.status == "error" and "runner down" in verdict.reason


def test_a_fix_request_without_output_has_no_output_section(tmp_path: Path):
    verdict = GoalVerdict(
        "unmet", "exited 1", spec=GoalSpec(command="pytest"), run=GoalRun("unmet", 1)
    )
    text = fix_request(verdict, tmp_path)
    assert "End of the command's output" not in text
    assert "## What to do" in text


def _plan(spec_dir: Path, text: str) -> Path:
    path = spec_dir / "implementation_plan.json"
    path.write_text(text, encoding="utf-8")
    return path


def test_a_verdict_is_never_written_through_a_link(tmp_path: Path):
    outside = tmp_path / "outside.json"
    outside.write_text("{}", encoding="utf-8")
    spec_dir = tmp_path / "spec"
    spec_dir.mkdir()
    try:
        (spec_dir / RESULT_FILENAME).symlink_to(outside)
    except (OSError, NotImplementedError):
        pytest.skip("symbolic links cannot be created here")
    plan = _plan(spec_dir, "{}")
    record_verdict(GoalVerdict("met", "ok"), spec_dir)
    assert outside.read_text(encoding="utf-8") == "{}"
    assert json.loads(plan.read_text(encoding="utf-8"))["goal"]["status"] == "met"


def test_a_verdict_that_cannot_be_written_is_not_raised(tmp_path: Path):
    record_verdict(GoalVerdict("met", "ok"), tmp_path / "missing")
    spec_dir = tmp_path / "spec"
    spec_dir.mkdir()
    (spec_dir / "goal_result.json.partial").mkdir()  # the write fails here
    plan = _plan(spec_dir, "{}")
    (spec_dir / "implementation_plan.json.goal-partial").mkdir()
    record_verdict(GoalVerdict("met", "ok"), spec_dir)
    assert not (spec_dir / RESULT_FILENAME).exists()
    assert json.loads(plan.read_text(encoding="utf-8")) == {}


def test_a_plan_that_is_not_an_object_is_left_as_it_is(tmp_path: Path):
    plan = _plan(tmp_path, "[1]")
    record_verdict(GoalVerdict("met", "ok"), tmp_path)
    assert plan.read_text(encoding="utf-8") == "[1]"
    assert (tmp_path / RESULT_FILENAME).is_file()


# -- protected paths -------------------------------------------------------------------


def test_without_git_the_change_set_is_unknown(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(
        goal_protect, "get_git_executable", lambda: str(tmp_path / "no-git")
    )
    assert changed_paths(tmp_path, ["main"]) is None


@pytest.mark.parametrize("failing", ["diff", "ls-files"])
def test_a_change_set_git_cannot_list_is_unknown(tmp_path: Path, monkeypatch, failing):
    def fake(_worktree, *args):
        if args[0] == "merge-base":
            return 0, "f" * 40 + "\n"
        return (1, "") if args[0] == failing else (0, "")

    monkeypatch.setattr(goal_protect, "_git", fake)
    assert changed_paths(tmp_path, ["main"]) is None


def test_no_protected_path_is_no_change_and_one_letter_wildcards_hold(tmp_path: Path):
    assert protected_changes(tmp_path, ["main"], []) == []
    assert matches("tests/a1.py", "tests/a?.py")
    assert not matches("tests/a/1.py", "tests/a?.py")


def test_a_protected_path_that_is_too_long_is_refused():
    with pytest.raises(GoalConfigError, match="too long"):
        parse_goal({"command": "pytest", "protected": ["a" * 600]})


# -- spending ---------------------------------------------------------------------------


def _spec_dir(project: Path) -> Path:
    spec_dir = project / ".workpilot" / "specs" / "001-x"
    spec_dir.mkdir(parents=True)
    return spec_dir


def test_a_session_with_no_cost_and_no_tokens_is_no_spend(tmp_path: Path):
    spec_dir = _spec_dir(tmp_path)
    (tmp_path / ".workpilot" / "cost_data.json").write_text(
        json.dumps({"usages": [{"spec_id": "001-x", "cost": 0}]}), encoding="utf-8"
    )
    spend = task_spend(spec_dir)
    assert (spend.usd, spend.complete) == (0.0, True)


def test_a_ledger_whose_place_cannot_be_resolved_is_passed_over(
    tmp_path: Path, monkeypatch
):
    spec_dir = _spec_dir(tmp_path)
    resolve = Path.resolve

    def unresolvable(self, *args, **kwargs):
        if self.name == "cost_data.json":
            raise OSError("loop")
        return resolve(self, *args, **kwargs)

    monkeypatch.setattr(Path, "resolve", unresolvable)
    assert task_spend(spec_dir).usd == 0.0
