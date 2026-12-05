"""Red team parts at their edges: the payload catalog, the prompt (existing
tests, missing role file, endpoints, model input, warnings), the reports
(unreadable, oversized, TRX outcomes that are not results) and the surface
(files of no language, unreadable, past the target limit)."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest
from red_team import engine, prompt, reports, surface
from red_team.payloads import render_catalog
from red_team.reports import find_result, read_reports
from red_team.surface import MAX_TARGETS, Surface, Target, attack_surface


def test_the_catalog_skips_an_unknown_kind() -> None:
    text = render_catalog(("no-such-kind", "number"))
    assert text.startswith("- **number**")
    assert "no-such-kind" not in text


def test_git_status_failing_in_the_copy_stops_the_run(tmp_path: Path) -> None:
    with pytest.raises(OSError, match="git status failed"):
        engine._status(tmp_path)  # not a git repository


# --- the prompt --------------------------------------------------------------------


def test_existing_tests_are_sampled_up_to_their_limit(tmp_path: Path) -> None:
    deep = tmp_path
    for level in range(7):
        deep = deep / f"d{level}"
    deep.mkdir(parents=True)
    (deep / "test_too_deep.py").write_text("", encoding="utf-8")
    (tmp_path / "tests").mkdir()
    for i in range(prompt.MAX_EXAMPLES + 3):
        (tmp_path / "tests" / f"test_{i:02}.py").write_text("", encoding="utf-8")
    found = prompt._existing_tests(tmp_path)
    assert len(found) == prompt.MAX_EXAMPLES
    assert not any("too_deep" in f for f in found)


def test_an_unreadable_folder_is_passed_over(tmp_path: Path, monkeypatch) -> None:
    (tmp_path / "locked").mkdir()
    (tmp_path / "tests").mkdir()
    (tmp_path / "tests" / "test_a.py").write_text("", encoding="utf-8")
    real = Path.iterdir

    def iterdir(self: Path):
        if self.name == "locked":
            raise PermissionError("locked")
        return real(self)

    monkeypatch.setattr(Path, "iterdir", iterdir)
    assert prompt._existing_tests(tmp_path) == ["tests/test_a.py"]


def test_the_prompt_names_routes_model_input_and_warnings(
    tmp_path: Path, monkeypatch
) -> None:
    monkeypatch.setattr(prompt, "PROMPT_FILE", tmp_path / "missing.md")
    found = Surface(
        targets=[
            Target(path="api.py", language="python", endpoint=True, llm=True),
        ],
        warnings=[{"path": "api.py", "line": 3, "message": "checked then used"}],
    )
    text = prompt.build_prompt(found, tmp_path)
    assert text.startswith("## YOUR ROLE - RED TEAM AGENT")
    assert "serves HTTP routes" in text
    assert "try the injection mode" in text
    assert "`api.py`: (read the file)" not in text
    assert "- `api.py:3`: checked then used" in text


# --- reports -------------------------------------------------------------------------


def test_reports_that_cannot_be_read_give_no_result(
    tmp_path: Path, monkeypatch
) -> None:
    folder = tmp_path / "a-folder.xml"
    folder.mkdir()
    big = tmp_path / "big.xml"
    big.write_text("<testsuite/>", encoding="utf-8")
    locked = tmp_path / "locked.xml"
    locked.write_text("<testsuite/>", encoding="utf-8")
    monkeypatch.setattr(reports, "MAX_REPORT_BYTES", 5)
    assert read_reports([folder, big]) == []
    monkeypatch.setattr(reports, "MAX_REPORT_BYTES", 1024)
    real = Path.read_bytes

    def read_bytes(self: Path) -> bytes:
        if self.name == "locked.xml":
            raise PermissionError("locked")
        return real(self)

    monkeypatch.setattr(Path, "read_bytes", read_bytes)
    assert read_reports([locked]) == []


def test_a_trx_result_that_did_not_run_is_left_out(tmp_path: Path) -> None:
    trx = tmp_path / "r.trx"
    trx.write_text(
        '<TestRun xmlns="http://microsoft.com/schemas/VisualStudio/TeamTest/2010">'
        "<Results>"
        '<UnitTestResult testName="Attack.NotRun" outcome="NotExecuted"/>'
        '<UnitTestResult testName="Attack.Ran" outcome="Passed"/>'
        "</Results></TestRun>",
        encoding="utf-8",
    )
    assert [(r.name, r.passed) for r in read_reports([trx])] == [("Attack.Ran", True)]


def test_a_test_name_without_letters_matches_nothing() -> None:
    assert find_result("()", [reports.TestResult("x", True)]) is None


# --- the surface -------------------------------------------------------------------------


def _git(cwd: Path, *args: str) -> None:
    subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True)


@pytest.fixture
def project(tmp_path: Path) -> Path:
    root = tmp_path / "p"
    root.mkdir()
    _git(root, "init", "-q", "-b", "main")
    _git(root, "config", "user.email", "t@example.com")
    _git(root, "config", "user.name", "t")
    (root / "README.md").write_text("x\n", encoding="utf-8")
    _git(root, "add", "-A")
    _git(root, "commit", "-q", "-m", "base")
    return root


def _base(root: Path) -> str:
    return subprocess.run(
        ["git", "rev-parse", "HEAD"], cwd=root, capture_output=True, text=True
    ).stdout.strip()


def test_files_of_no_language_or_unreadable_are_not_attacked(
    project: Path, monkeypatch
) -> None:
    (project / "bad.py").write_text("x = 1\n", encoding="utf-8")
    _git(project, "add", "-A")
    _git(project, "commit", "-q", "-m", "bad")
    base = _base(project)
    # Julia is mutated but not attacked: a language the red team has no rules for.
    (project / "calc.jl").write_text("f(x) = x + 1\n", encoding="utf-8")
    (project / "bad.py").write_bytes(b"x = '\xff'\n")
    (project / "big.py").write_text("x = 1\n" * 10, encoding="utf-8")
    monkeypatch.setattr(surface, "MAX_FILE_BYTES", 30)
    found = attack_surface(project, base, ["calc.jl", "bad.py", "big.py"])
    assert found.targets == []


def test_targets_stop_at_their_limit(project: Path) -> None:
    base = _base(project)
    names = [f"m{i:02}.py" for i in range(MAX_TARGETS + 2)]
    for name in names:
        (project / name).write_text("def f():\n    return 1\n", encoding="utf-8")
    found = attack_surface(project, base, names)
    assert len(found.targets) == MAX_TARGETS


def test_concurrent_code_without_a_shared_write_has_no_warning() -> None:
    text = "import threading\n\ndef run():\n    return 1\n"
    assert surface._shared_state("a.py", text, text.splitlines(), {3, 4}) == []
