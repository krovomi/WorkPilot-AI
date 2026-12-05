"""The mutation gate's failure paths: a diff git cannot give, a copy that
cannot be made, a native tool without a report, odd reports and mutants."""

from __future__ import annotations

import importlib
import os
import subprocess
import sys
import types
from pathlib import Path

import pytest
from mutation_gate import engine, load_record, native, sandbox, scope
from mutation_gate.engine import MutationReport, run_command, run_mutation_gate
from mutation_gate.mutator import Mutant, _string_end, mutants_for
from mutation_gate.native import native_plan, read_cargo_mutants, read_mutation_report


def _git(cwd: Path, *args: str) -> str:
    return subprocess.run(
        ["git", *args], cwd=cwd, check=True, capture_output=True, text=True
    ).stdout.strip()


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    root = tmp_path / "repo"
    root.mkdir()
    _git(root, "init", "-q", "-b", "main")
    _git(root, "config", "user.email", "t@example.com")
    _git(root, "config", "user.name", "t")
    (root / ".gitignore").write_text("node_modules/\n", encoding="utf-8")
    (root / "shop.py").write_text("def ok(a):\n    return a > 1\n", encoding="utf-8")
    _git(root, "add", "-A")
    _git(root, "commit", "-q", "-m", "base")
    return root


def _completed(code: int, stdout: str = "", stderr: str = ""):
    return subprocess.CompletedProcess([], code, stdout=stdout, stderr=stderr)


# --------------------------------------------------------------------------
# run_command
# --------------------------------------------------------------------------


def test_a_missing_program_exits_127(tmp_path: Path) -> None:
    assert run_command(["no-such-program-xyz"], tmp_path, 5) == (127, 0.0)


def test_a_command_past_its_timeout_is_killed(tmp_path: Path) -> None:
    code, took = run_command(
        [sys.executable, "-c", "import time; time.sleep(30)"], tmp_path, 0.5
    )
    assert code is None
    assert took < 20


# --------------------------------------------------------------------------
# run_mutation_gate verdicts that never run a mutant
# --------------------------------------------------------------------------


def test_a_diff_git_cannot_give_is_unknown(
    repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken(*args, **kwargs):
        raise OSError("bad revision")

    monkeypatch.setattr(engine, "changed_lines", broken)
    report = run_mutation_gate(repo, "HEAD", ["shop.py"], threshold=60)
    assert report.status == "unknown"
    assert "the diff could not be read: bad revision" in report.reason


def test_changed_lines_without_an_operator_pass(
    repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(engine, "changed_lines", lambda *a: {"shop.py": {1}})
    report = run_mutation_gate(repo, "HEAD", ["shop.py"], threshold=60)
    assert (report.status, report.reason) == (
        "pass",
        "the changed lines hold no operator to invert",
    )


def test_a_scratch_copy_that_fails_is_unknown(
    repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(engine, "changed_lines", lambda *a: {"shop.py": {2}})

    def no_copy(project_dir):
        raise OSError("disk full")

    monkeypatch.setattr(engine, "scratch_copy", no_copy)
    report = run_mutation_gate(repo, "HEAD", ["shop.py"], threshold=60)
    assert report.status == "unknown"
    assert report.reason == "the scratch copy could not be made: disk full"


def test_unreadable_source_is_left_out(tmp_path: Path) -> None:
    (tmp_path / "bin.py").write_bytes(b"\xff\xfe\x00")
    assert engine._read(tmp_path / "bin.py") is None


def test_a_native_run_replaces_the_generic_engine(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(engine, "_run_native", lambda *a: True)
    report = MutationReport(status="unknown")
    engine._run_all(tmp_path, [], [], report, 0.0, {})
    assert report.results == []


def test_a_mutant_of_a_file_that_changed_is_not_run(tmp_path: Path) -> None:
    (tmp_path / "a.py").write_text("x = 1\n", encoding="utf-8")
    mutant = Mutant("a.py", 1, 2, "==", "!=", "compare")
    assert engine._run_one(tmp_path, mutant, ["true"], tmp_path, 0.0, 0.0) == "not-run"


def test_a_score_with_a_mutant_not_run_is_unknown() -> None:
    report = MutationReport(status="unknown", threshold=50)
    report.results = [
        {"outcome": "killed"},
        {"outcome": "survived"},
        {"outcome": "not-run"},
    ]
    scored = engine._score(report)
    assert (scored.status, scored.score) == ("unknown", 50)
    assert scored.reason == "some mutants could not be run"


# --------------------------------------------------------------------------
# The native engine, around its tool
# --------------------------------------------------------------------------


def test_native_is_skipped_for_two_project_roots(tmp_path: Path) -> None:
    for name in ("a", "b"):
        (tmp_path / name).mkdir()
        (tmp_path / name / "package.json").write_text("{}", encoding="utf-8")
    report = MutationReport(status="unknown")
    assert (
        engine._run_native(tmp_path, {"a/x.js": {1}, "b/y.js": {1}}, report, 0) is False
    )


def _stryker_project(tmp_path: Path) -> Path:
    root = tmp_path / "copy"
    pkg = root / "web"
    pkg.mkdir(parents=True)
    (pkg / "package.json").write_text(
        '{"devDependencies": {"@stryker-mutator/core": "8"}}', encoding="utf-8"
    )
    return root


def test_native_report_without_results_falls_back(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = _stryker_project(tmp_path)
    monkeypatch.setattr(engine, "run_git", lambda *a, **k: _completed(1))

    def tool_wrote(argv, cwd, timeout):
        (cwd / "reports" / "mutation").mkdir(parents=True)
        (cwd / "reports" / "mutation" / "mutation.json").write_text(
            '{"files": {}}', encoding="utf-8"
        )
        return 0, 1.0

    monkeypatch.setattr(engine, "run_command", tool_wrote)
    report = MutationReport(status="unknown")
    assert engine._run_native(root, {"web/a.js": {1}}, report, 0) is False


def test_native_results_are_given_the_package_prefix(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = _stryker_project(tmp_path)
    monkeypatch.setattr(engine, "run_git", lambda *a, **k: _completed(0, "diff"))

    def tool_wrote(argv, cwd, timeout):
        (cwd / "reports" / "mutation").mkdir(parents=True)
        (cwd / "reports" / "mutation" / "mutation.json").write_text(
            '{"files": {"a.js": {"mutants": [{"status": "Killed",'
            ' "location": {"start": {"line": 3}}}]}}}',
            encoding="utf-8",
        )
        return 0, 1.0

    monkeypatch.setattr(engine, "run_command", tool_wrote)
    report = MutationReport(status="unknown")
    assert engine._run_native(root, {"web/a.js": {3}}, report, 0) is True
    assert report.engine == "stryker"
    assert report.results[0]["path"] == "web/a.js"
    assert (tmp_path / "task.diff").read_text(encoding="utf-8") == "diff"


def test_native_plan_edges(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    assert native_plan(tmp_path, {}, None) is None
    (tmp_path / "package.json").write_text("{bad", encoding="utf-8")
    assert native._devdeps(tmp_path) == {}
    (tmp_path / "package.json").write_text("[]", encoding="utf-8")
    assert native._devdeps(tmp_path) == {}
    monkeypatch.setattr(native.shutil, "which", lambda name: "/bin/cargo-mutants")
    plan = native_plan(tmp_path, {"src/lib.rs": {1}}, tmp_path / "task.diff")
    assert plan.engine == "cargo-mutants"
    assert "--in-diff" in plan.argv


def test_reports_skip_entries_that_are_not_mutants() -> None:
    assert read_mutation_report({"files": {"a.ts": {"mutants": ["x"]}}}) == []
    assert read_cargo_mutants({"outcomes": ["x"]}) == []
    assert (
        read_cargo_mutants(
            {"outcomes": [{"summary": "CaughtMutant", "scenario": "Baseline"}]}
        )
        == []
    )


# --------------------------------------------------------------------------
# The scratch copy
# --------------------------------------------------------------------------


def test_dependency_folders_are_linked_then_unlinked(repo: Path) -> None:
    (repo / "node_modules" / "lib").mkdir(parents=True)
    (repo / "node_modules" / "lib" / "index.js").write_text("", encoding="utf-8")
    with sandbox.scratch_copy(repo) as copy:
        link = copy / "node_modules"
        assert link.is_symlink()
        assert (link / "lib" / "index.js").is_file()
    assert not copy.exists()
    # Unlinking never touched what the link pointed at.
    assert (repo / "node_modules" / "lib" / "index.js").is_file()


def test_an_untracked_link_is_not_copied(repo: Path, tmp_path: Path) -> None:
    outside = tmp_path / "secret.txt"
    outside.write_text("x", encoding="utf-8")
    os.symlink(outside, repo / "link.txt")
    with sandbox.scratch_copy(repo) as copy:
        assert not (copy / "link.txt").exists()


def test_a_folder_that_is_not_a_repository(tmp_path: Path) -> None:
    with pytest.raises(OSError, match="git worktree add failed"):
        with sandbox.scratch_copy(tmp_path):
            pass


@pytest.mark.parametrize(
    ("failing", "message"), [("diff", "git diff failed"), ("apply", "git apply failed")]
)
def test_pending_changes_that_cannot_be_carried(
    repo: Path, monkeypatch: pytest.MonkeyPatch, failing: str, message: str
) -> None:
    real = importlib.import_module("foundation.git_executable").run_git

    def run_git(args, cwd, timeout=None):
        if args[0] == failing:
            if failing == "apply":
                return _completed(1, stderr="corrupt patch")
            return _completed(1)
        if args[0] == "diff":
            Path(args[2].split("=", 1)[1]).write_text("garbage\n", encoding="utf-8")
            return _completed(0)
        return real(args, cwd=cwd, timeout=timeout)

    monkeypatch.setattr(sandbox, "run_git", run_git)
    with pytest.raises(OSError, match=message):
        with sandbox.scratch_copy(repo):
            pass


def test_dependency_walk_skips_an_unreadable_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / "pkg").mkdir()
    real = os.scandir

    def scandir(path):
        if Path(path).name == "pkg":
            raise PermissionError("denied")
        return real(path)

    monkeypatch.setattr(sandbox.os, "scandir", scandir)
    assert sandbox._dependency_dirs(tmp_path) == []


def test_link_failure_outside_windows_is_raised(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(*args, **kwargs):
        raise OSError("no symlinks")

    monkeypatch.setattr(sandbox.os, "symlink", refuse)
    monkeypatch.setattr(sandbox, "is_windows", lambda: False)
    with pytest.raises(OSError, match="no symlinks"):
        sandbox._link_dir(tmp_path, tmp_path / "link")


def test_link_failure_on_windows_makes_a_junction(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    made: list[tuple[str, str]] = []

    def refuse(*args, **kwargs):
        raise OSError("privilege not held")

    fake = types.ModuleType("_winapi")
    fake.CreateJunction = lambda target, link: made.append((target, link))
    monkeypatch.setitem(sys.modules, "_winapi", fake)
    monkeypatch.setattr(sandbox.os, "symlink", refuse)
    monkeypatch.setattr(sandbox, "is_windows", lambda: True)
    sandbox._link_dir(tmp_path / "node_modules", tmp_path / "link")
    assert made == [(str(tmp_path / "node_modules"), str(tmp_path / "link"))]


def test_unlink_removes_a_junction_like_an_empty_folder(tmp_path: Path) -> None:
    junction = tmp_path / "junction"
    junction.mkdir()
    sandbox._unlink_dir(junction)
    assert not junction.exists()


# --------------------------------------------------------------------------
# Mutator, scope and the record
# --------------------------------------------------------------------------


def test_mutant_key() -> None:
    assert Mutant("a.py", 2, 4, ">", "<=", "x").key == "a.py:2:4:<="


def test_string_ends() -> None:
    # C# verbatim string: "" is an escaped quote.
    text = '@"a""b" + 1'
    assert _string_end(text, 1, "slash") == 7
    # An unterminated string ends with its line, or with the file.
    assert _string_end('"abc\nx', 0, "slash") == 4
    assert _string_end("`abc", 0, "slash") == 4


def test_mutants_skip_lines_out_of_range_and_overlapping_matches() -> None:
    assert mutants_for("a.py", "x = 1\n", {0, 99}) == []
    found = mutants_for("a.py", "ok = a >= b\n", {1})
    assert [m.original for m in found].count(">=") == 1
    assert not any(m.original == ">" for m in found)


def test_scope_git_failure_and_unreadable_untracked(
    repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        scope, "run_git", lambda *a, **k: _completed(128, stderr="bad object")
    )
    with pytest.raises(OSError, match="git diff failed: bad object"):
        scope.changed_lines(repo, "nope", ["shop.py"])


def test_scope_skips_an_untracked_file_it_cannot_read(repo: Path) -> None:
    (repo / "new.py").write_bytes(b"\xff\xfe")
    assert scope.changed_lines(repo, "HEAD", ["new.py"]) == {}


def test_a_record_that_is_not_json(tmp_path: Path) -> None:
    (tmp_path / "mutation_gate.json").write_text("{nope", encoding="utf-8")
    assert load_record(tmp_path) is None
