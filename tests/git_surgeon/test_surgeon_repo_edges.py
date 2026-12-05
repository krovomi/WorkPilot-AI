"""The surgeon on a real repository at its edges: revisions that are not commits, ranges that are empty or too long, signed and pushed commits, branches git refuses, a replay that does not end on the same files."""

from __future__ import annotations

import importlib
import os
import subprocess
from datetime import UTC, datetime
from pathlib import Path

import pytest
from git_surgeon import branches as surgeon_branches
from git_surgeon import rewrite
from git_surgeon.branches import delete_merged, list_branches
from git_surgeon.commits import (
    SurgeonError,
    default_base,
    default_branch,
    git,
    read_range,
    verify,
)
from git_surgeon.history_analyzer import (
    HistoryAnalyzer,
    HistoryIssueType,
    SurgeryAction,
    SurgeryPlan,
)

# The package exports a function named ``apply``: the module is read by its name.
surgeon_apply = importlib.import_module("git_surgeon.apply")
NOW = datetime(2026, 6, 1, tzinfo=UTC)


def _env() -> dict[str, str]:
    # A git hook exports GIT_* variables (index, author): the test's repo ignores them.
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    env.update(
        GIT_AUTHOR_NAME="Ana",
        GIT_AUTHOR_EMAIL="ana@example.test",
        GIT_COMMITTER_NAME="Ana",
        GIT_COMMITTER_EMAIL="ana@example.test",
    )
    return env


def _git(root: Path, *args: str, stdin: str | None = None) -> str:
    result = subprocess.run(
        ["git", *args],
        cwd=root,
        check=True,
        capture_output=True,
        text=True,
        input=stdin,
        env=_env(),
    )
    return result.stdout.strip()


def _commit(root: Path, message: str, files: dict[str, str]) -> str:
    for rel, text in files.items():
        path = root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
    _git(root, "add", "-A")
    _git(root, "commit", "-q", "-m", message)
    return _git(root, "rev-parse", "HEAD")


def _init(root: Path, branch: str = "main") -> Path:
    root.mkdir()
    _git(root, "init", "-q", "-b", branch)
    _git(root, "config", "user.name", "Ana")
    _git(root, "config", "user.email", "ana@example.test")
    _git(root, "config", "commit.gpgsign", "false")
    return root


@pytest.fixture(autouse=True)
def _no_hook_git_env(monkeypatch):
    for name in list(os.environ):
        if name.startswith("GIT_"):
            monkeypatch.delenv(name)


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    root = _init(tmp_path / "repo")
    _commit(root, "chore: init", {"src/app.py": "a\n"})
    _git(root, "checkout", "-q", "-b", "feature")
    _commit(
        root, "feat: add the cart", {"src/app.py": "a\nb\n", "tests/test_app.py": "t\n"}
    )
    return root


def _sign_head(root: Path) -> str:
    """HEAD written again with a signature header, as a signed commit carries one."""
    raw = _git(root, "cat-file", "commit", "HEAD").split("\n")
    at = next(i for i, line in enumerate(raw) if line.startswith("committer "))
    raw[at + 1 : at + 1] = [
        "gpgsig -----BEGIN PGP SIGNATURE-----",
        " ",
        " -----END PGP SIGNATURE-----",
    ]
    # Bytes, not text: on Windows a text pipe turns each LF into CRLF and git
    # refuses the object.
    sha = (
        subprocess.run(
            ["git", "hash-object", "-t", "commit", "-w", "--stdin"],
            cwd=root,
            check=True,
            capture_output=True,
            input=("\n".join(raw) + "\n").encode("utf-8"),
            env=_env(),
        )
        .stdout.decode("utf-8")
        .strip()
    )
    _git(root, "update-ref", "refs/heads/feature", sha)
    return sha


# -- revisions and ranges ---------------------------------------------------------


def test_a_failing_command_or_a_revision_that_is_not_a_commit_is_refused(repo: Path):
    with pytest.raises(SurgeonError):
        git(repo, "rev-parse", "--verify", "no-such-ref")
    with pytest.raises(SurgeonError, match="not a revision"):
        verify(repo, "main..feature")
    with pytest.raises(SurgeonError, match="no commit named"):
        verify(repo, "no-such-ref")


def test_an_empty_or_too_long_range_is_refused(repo: Path):
    with pytest.raises(SurgeonError, match="no commit between"):
        read_range(repo, "HEAD", "HEAD")
    _commit(repo, "feat: one more", {"src/b.py": "b\n"})
    with pytest.raises(SurgeonError, match="at most"):
        read_range(repo, "main", "HEAD", limit=1)


def test_the_default_branch_is_origins_head_first(repo: Path):
    _git(repo, "update-ref", "refs/remotes/origin/main", "main")
    _git(repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
    assert default_branch(repo) == "origin/main"


def test_without_a_usual_branch_there_is_no_default_and_no_base(tmp_path: Path):
    root = _init(tmp_path / "repo", branch="work")
    _commit(root, "chore: init", {"a.txt": "a\n"})
    assert default_branch(root) == ""
    with pytest.raises(SurgeonError, match="no default branch"):
        default_base(root)
    listing = list_branches(root, now=NOW)
    assert listing["defaultBranch"] == ""
    assert [b["merged"] for b in listing["branches"]] == [False]


def test_a_branch_with_no_commit_of_its_own_has_no_base(repo: Path):
    _git(repo, "checkout", "-q", "main")
    with pytest.raises(SurgeonError, match="no commit of its own"):
        default_base(repo)


def test_a_signed_and_pushed_commit_is_warned_about(repo: Path):
    _commit(repo, "add more of the cart", {"src/cart.py": "c\n"})
    signed = _sign_head(repo)
    _git(repo, "update-ref", "refs/remotes/origin/feature", signed)
    assert [c.signed for c in read_range(repo, "main", "HEAD")] == [False, True]
    plan = rewrite.make_plan(repo, "main")
    codes = {w["code"]: w for w in plan["warnings"]}
    assert set(codes) == {"signed", "pushed"}
    assert codes["pushed"]["remotes"] == ["origin/feature"]


def test_a_commit_no_remote_can_be_asked_about_has_no_remote(repo: Path):
    assert rewrite._remotes_holding(repo, "f" * 40) == []


# -- applying a plan ----------------------------------------------------------------


def test_a_branch_name_that_does_not_hold_or_exists_is_refused(repo: Path):
    with pytest.raises(SurgeonError, match="not a branch name"):
        surgeon_apply.branch_name(repo, "bad..name", "feature", NOW)
    with pytest.raises(SurgeonError, match="already exists"):
        surgeon_apply.branch_name(repo, "main", "feature", NOW)


def test_a_commit_git_cannot_record_is_refused(repo: Path):
    head = _git(repo, "rev-parse", "HEAD")
    commit = read_range(repo, "main", "HEAD")[0]
    with pytest.raises(SurgeonError):
        surgeon_apply._record(repo, "f" * 40, "feat: x", commit)
    assert _git(repo, "rev-parse", "HEAD") == head


def test_a_split_whose_first_part_names_no_file_still_ends_on_the_same_files(
    repo: Path,
):
    head = _git(repo, "rev-parse", "HEAD")
    plan = [
        {"kind": "split", "sources": [head], "message": "chore: prepare", "paths": []},
        {
            "kind": "split",
            "sources": [head],
            "message": "feat: add the cart",
            "paths": [],
        },
    ]
    result = surgeon_apply.apply_plan(repo, "main", head, plan, now=NOW)
    assert result["commits"] == 2 and result["treeMatches"] is True
    assert _git(repo, "rev-parse", "HEAD") == head


def test_a_replay_that_ends_on_other_files_names_no_branch(repo: Path, monkeypatch):
    head = _git(repo, "rev-parse", "HEAD")
    base = _git(repo, "rev-parse", "main")
    monkeypatch.setattr(surgeon_apply, "_replay", lambda *_args: (base, []))
    plan = [{"kind": "keep", "sources": [head], "message": "feat: add the cart"}]
    with pytest.raises(SurgeonError, match="files differ"):
        surgeon_apply.apply_plan(repo, "main", head, plan, branch="surgeon/x", now=NOW)
    assert "surgeon/x" not in _git(repo, "branch", "--list")
    assert len(_git(repo, "worktree", "list").splitlines()) == 1


# -- branches -------------------------------------------------------------------------


def test_lines_git_did_not_write_as_asked_are_passed_over(repo: Path, monkeypatch):
    real = surgeon_branches.git

    def noisy(root, *args, **kwargs):
        out = real(root, *args, **kwargs)
        if args[0] == "for-each-ref":
            out += "half\x00a line\nold\x00not-a-date\x00\x00\n"
        return out

    monkeypatch.setattr(surgeon_branches, "git", noisy)
    rows = {b["name"]: b for b in list_branches(repo, now=NOW)["branches"]}
    assert "half" not in rows
    assert rows["old"]["ageDays"] == 0 and rows["old"]["stale"] is False


def test_a_list_that_is_not_one_or_names_unknown_branches_is_refused(repo: Path):
    with pytest.raises(SurgeonError, match="no branch list"):
        delete_merged(repo, "feature")
    assert delete_merged(repo, ["nope", 3]) == {
        "deleted": [],
        "refused": {"nope": "unknown", "3": "unknown"},
    }


def test_a_branch_merged_elsewhere_than_here_is_left_to_git(repo: Path):
    # "old" is merged into main, not into the branch checked out: git keeps it.
    _git(repo, "checkout", "-q", "main")
    _git(repo, "checkout", "-q", "-b", "old")
    _commit(repo, "feat: old work", {"old.txt": "o\n"})
    _git(repo, "checkout", "-q", "main")
    _git(repo, "merge", "-q", "--ff-only", "old")
    _git(repo, "checkout", "-q", "feature")
    assert delete_merged(repo, ["old"]) == {
        "deleted": [],
        "refused": {"old": "git_refused"},
    }
    assert "old" in _git(repo, "branch", "--list", "old")


# -- the history analyzer ----------------------------------------------------------------


def test_the_history_analyzer_finds_large_files_secrets_and_messy_messages(
    repo: Path,
):
    _commit(
        repo,
        "wip: settings",
        {
            "settings.py": 'password = "correct-horse-battery"  # pragma: allowlist secret\n'
        },
    )
    _git(repo, "commit", "-q", "--allow-empty", "--allow-empty-message", "-m", "")
    analyzer = HistoryAnalyzer(repo)
    blobs = analyzer._find_large_blobs(threshold_mb=0)
    assert {b.file_path for b in blobs} >= {"settings.py", "src/app.py"}
    plan = analyzer.analyze()
    kinds = {i.issue_type for i in plan.issues}
    assert kinds == {HistoryIssueType.SENSITIVE_DATA, HistoryIssueType.MESSY_COMMITS}
    assert plan.requires_force_push is True
    assert plan.estimated_size_savings_mb == 0
    assert len(plan.actions) == len(plan.issues)
    assert plan.summary == "1 messy_commits, 1 sensitive_data"


def test_the_history_analyzer_outside_a_repository_finds_nothing(tmp_path: Path):
    plan = HistoryAnalyzer(tmp_path).analyze()
    assert plan.issues == [] and plan.summary == "Clean history"
    assert plan.requires_force_push is False


def test_the_history_analyzer_without_git_finds_nothing(repo: Path, monkeypatch):
    import git_surgeon.history_analyzer as module

    def missing(*_args, **_kwargs):
        raise OSError("git is gone")

    monkeypatch.setattr(module.subprocess, "run", missing)
    assert HistoryAnalyzer(repo).analyze().issues == []


def test_a_size_git_cannot_give_is_no_size(repo: Path, monkeypatch):
    import git_surgeon.history_analyzer as module

    real = subprocess.run

    def run(args, **kwargs):
        if args[:2] == ["git", "cat-file"]:
            raise subprocess.TimeoutExpired(args, 5)
        return real(args, **kwargs)

    monkeypatch.setattr(module.subprocess, "run", run)
    assert HistoryAnalyzer(repo)._find_large_blobs(threshold_mb=0) == []


def test_the_issues_of_a_plan_can_be_replaced():
    plan = SurgeryPlan()
    plan.issues = []
    assert plan.findings == [] and SurgeryAction.DROP.value == "drop"
