"""Red team engine edges, on a real git project: what a session renames,
deletes or adds outside the tests is put back, a manifest that is missing or
odd, attacks the runner never reports, a stack without a machine report (the
attack file run alone), and runs that cannot complete."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest
from red_team import engine, load_record, write_record
from red_team.engine import MANIFEST, MAX_ATTACKS, run_red_team
from suite_runner import runs

SOURCE = "def unit_price(total, quantity):\n    return total / quantity\n"
ATTACK = (
    "from shop import unit_price\n\n"
    "def test_red_team_zero():\n"
    "    assert unit_price(10, 0) == 0\n"
)
ENTRY = {"mode": "edge", "test": "test_red_team_zero", "file": "tests/test_rt.py"}


def _git(cwd: Path, *args: str) -> str:
    return subprocess.run(
        ["git", *args], cwd=cwd, check=True, capture_output=True, text=True
    ).stdout.strip()


@pytest.fixture(autouse=True)
def this_python(monkeypatch):
    monkeypatch.setattr(runs, "_python", lambda _root: sys.executable)


@pytest.fixture
def repo(tmp_path):
    root = tmp_path / "repo"
    root.mkdir()
    _git(root, "init", "-q", "-b", "main")
    _git(root, "config", "user.email", "t@example.com")
    _git(root, "config", "user.name", "t")
    (root / "pytest.ini").write_text("[pytest]\npythonpath = .\n", encoding="utf-8")
    (root / "shop.py").write_text(
        "def unit_price(t, q):\n    return 0\n", encoding="utf-8"
    )
    (root / "notes.txt").write_text("notes\n", encoding="utf-8")
    (root / "keep.txt").write_text("keep\n", encoding="utf-8")
    _git(root, "add", "-A")
    _git(root, "commit", "-q", "-m", "base")
    base = _git(root, "rev-parse", "HEAD")
    (root / "shop.py").write_text(SOURCE, encoding="utf-8")
    return root, base


def _session(files: dict[str, str], manifest=None, before=None):
    async def session(copy: Path, prompt: str) -> None:
        if before is not None:
            before(copy)
        for path, text in files.items():
            (copy / path).parent.mkdir(parents=True, exist_ok=True)
            (copy / path).write_text(text, encoding="utf-8")
        if manifest is not None:
            (copy / MANIFEST).write_text(json.dumps(manifest), encoding="utf-8")

    return session


async def test_what_a_session_moves_or_adds_outside_the_tests_is_put_back(repo):
    root, base = repo

    def tamper(copy: Path) -> None:
        _git(copy, "mv", "notes.txt", "renamed.txt")
        (copy / "keep.txt").unlink()

    report = await run_red_team(
        root,
        base,
        ["shop.py"],
        session=_session(
            {"tests/test_rt.py": ATTACK, "helper.py": "x = 1\n"},
            {"attacks": ["not an object", ENTRY]},
            before=tamper,
        ),
    )
    assert sorted(report.restored) == ["helper.py", "keep.txt", "renamed.txt"]
    assert [a.outcome for a in report.attacks] == ["crash"]


async def test_a_session_without_a_manifest_lists_no_attack(repo):
    root, base = repo
    report = await run_red_team(
        root, base, ["shop.py"], session=_session({"tests/test_rt.py": ATTACK})
    )
    assert report.status == "unknown"
    assert MANIFEST in report.reason


async def test_attacks_stop_at_their_limit_and_unreported_ones_are_not_run(repo):
    root, base = repo
    many = [
        {**ENTRY, "test": f"test_red_team_missing_{i}"} for i in range(MAX_ATTACKS + 3)
    ]
    report = await run_red_team(
        root,
        base,
        ["shop.py"],
        session=_session({"tests/test_rt.py": ATTACK}, {"attacks": many}),
    )
    assert len(report.attacks) == MAX_ATTACKS
    assert {a.outcome for a in report.attacks} == {"not_run"}
    assert report.attacks[0].detail == "the runner did not report this test"


async def test_without_a_session_and_without_previous_attacks_nothing_runs(repo):
    root, base = repo
    report = await run_red_team(root, base, ["shop.py"], session=None)
    assert (report.status, report.reason) == (
        "unknown",
        "no session to write the attacks",
    )


async def test_an_attack_file_that_cannot_be_read_back_is_not_kept(repo, monkeypatch):
    root, base = repo
    real = Path.read_bytes

    def read_bytes(self: Path) -> bytes:
        if self.name == "test_rt.py" and "red-team" not in str(self):
            raise PermissionError("locked")
        return real(self)

    async def session(copy: Path, prompt: str) -> None:
        (copy / "tests").mkdir()
        (copy / "tests" / "test_rt.py").write_text(ATTACK, encoding="utf-8")
        (copy / MANIFEST).write_text(json.dumps({"attacks": [ENTRY]}), encoding="utf-8")
        monkeypatch.setattr(Path, "read_bytes", read_bytes)

    report = await run_red_team(root, base, ["shop.py"], session=session)
    assert report.files == {}


async def test_a_run_that_reports_nothing_and_fails_is_unknown(repo, monkeypatch):
    root, base = repo
    monkeypatch.setattr(
        runs,
        "run_once",
        lambda *a, **k: runs.RunOutcome(exit_code=None, error="pytest is missing"),
    )
    report = await run_red_team(
        root,
        base,
        ["shop.py"],
        session=_session({"tests/test_rt.py": ATTACK}, {"attacks": [ENTRY]}),
    )
    assert report.status == "unknown"
    assert report.reason == "the red team could not run: pytest is missing"


# --- a stack without a machine report: the attack file alone -------------------


@pytest.fixture
def console(monkeypatch):
    """No reporting runner here: the attack file is run alone by Python."""
    monkeypatch.setattr(runs, "detect_test_commands", lambda root: [])

    def command(copy: Path, file: str, files: list[str]):
        return [sys.executable, str(copy / file)], copy

    monkeypatch.setattr(engine, "command_for_tests", command)


@pytest.mark.parametrize(
    ("body", "outcome"),
    [
        ("print('all good')\n", "resistant"),
        (
            "import sys\nprint('test_red_team_zero failed: ZeroDivisionError')\n"
            "sys.exit(1)\n",
            "unexpected",
        ),
        (
            "print('test test_red_team_zero ... FAILED')\n"
            'print("---- test_red_team_zero stdout ----")\n'
            "print(\"thread 'main' panicked at src/lib.rs:3:5:\")\n",
            "unexpected",
        ),
    ],
)
async def test_the_exit_code_or_the_console_judges_the_attack(
    repo, console, body: str, outcome: str
):
    root, base = repo
    report = await run_red_team(
        root,
        base,
        ["shop.py"],
        session=_session({"tests/test_rt.py": body}, {"attacks": [ENTRY]}),
    )
    assert [a.outcome for a in report.attacks] == [outcome]


async def test_a_stack_without_a_test_command_cannot_run(repo, monkeypatch):
    root, base = repo
    monkeypatch.setattr(runs, "detect_test_commands", lambda root: [])
    monkeypatch.setattr(engine, "command_for_tests", lambda *a: None)
    report = await run_red_team(
        root,
        base,
        ["shop.py"],
        session=_session({"tests/test_rt.py": ATTACK}, {"attacks": [ENTRY]}),
    )
    assert (
        report.reason
        == "the red team could not run: no test command for tests/test_rt.py"
    )


async def test_an_attack_run_that_hangs_cannot_complete(repo, console):
    root, base = repo
    report = await run_red_team(
        root,
        base,
        ["shop.py"],
        session=_session(
            {"tests/test_rt.py": "import time\ntime.sleep(30)\n"}, {"attacks": [ENTRY]}
        ),
        run_timeout=0.5,
    )
    assert report.status == "unknown"
    assert "the test run failed to complete" in report.reason


def test_attack_files_are_named_relative_to_their_own_project(tmp_path):
    copy = tmp_path
    (copy / "api").mkdir()
    files = ["api/tests/test_a.py", "web/test_b.py"]
    assert engine._localise(copy, copy / "api", files) == ["tests/test_a.py"]


# --- the record --------------------------------------------------------------------


def test_a_record_that_cannot_be_written_leaves_no_temporary_file(
    tmp_path, monkeypatch
):
    def refuse(src, dst):
        raise OSError("disk full")

    monkeypatch.setattr("red_team.os.replace", refuse)
    with pytest.raises(OSError, match="disk full"):
        write_record(tmp_path, {"status": "pass"})
    assert list(tmp_path.iterdir()) == []


def test_a_damaged_record_reads_as_never_run(tmp_path):
    from red_team import RECORD_FILE

    (tmp_path / RECORD_FILE).write_text("{broken", encoding="utf-8")
    assert load_record(tmp_path) is None
