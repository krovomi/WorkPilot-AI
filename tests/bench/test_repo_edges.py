"""The bench's git side: failures, deleted tests, pull requests asked of gh, copies."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest
from bench import repo
from bench.layout import BenchError
from bench.repo import (
    git,
    isolated_copy,
    merge_of_branch,
    merge_of_pr,
    overlay_tests,
    read_blob,
    reset_agent_tests,
    safe_destination,
)

PR = "https://github.com/acme/app/pull/7"


def _git(cwd: Path, *args: str) -> str:
    return subprocess.run(
        [
            "git",
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@t.invalid",
            "-c",
            "commit.gpgsign=false",
            *args,
        ],
        cwd=cwd,
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()


def _write(root: Path, rel: str, text: str) -> Path:
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


@pytest.fixture
def project(tmp_path) -> Path:
    root = tmp_path / "project"
    root.mkdir()
    _git(root, "init", "-q", "-b", "main")
    _write(root, "tests/test_a.py", "def test_a():\n    pass\n")
    _write(root, "tests/test_b.py", "def test_b():\n    pass\n")
    _git(root, "add", "-A")
    _git(root, "commit", "-q", "-m", "base")
    return root


def _head(root: Path) -> str:
    return _git(root, "rev-parse", "HEAD")


class TestGit:
    def test_a_failure_names_the_command_and_its_last_line(self, tmp_path):
        with pytest.raises(BenchError, match="git rev-parse failed"):
            git(["rev-parse", "HEAD"], tmp_path)

    def test_a_silent_failure_gives_the_exit_code(self, monkeypatch, tmp_path):
        monkeypatch.setattr(
            repo,
            "run_git",
            lambda args, cwd, timeout=120: SimpleNamespace(
                returncode=3, stdout="", stderr=""
            ),
        )
        with pytest.raises(BenchError, match="exit 3"):
            git(["status"], tmp_path)

    def test_a_deleted_test_is_listed_as_deleted(self, project):
        base = _head(project)
        (project / "tests" / "test_b.py").unlink()
        _git(project, "commit", "-q", "-am", "drop b")
        changes = repo.test_changes(project, base, _head(project))
        assert changes.deleted == ["tests/test_b.py"] and changes.changed == []

    def test_a_repository_without_branches_has_no_merge(self, tmp_path):
        _git(tmp_path, "init", "-q")
        assert merge_of_branch(tmp_path, "001-x") == (None, "")

    def test_a_missing_blob_is_an_error(self, project):
        with pytest.raises(BenchError, match="cannot read nope.py"):
            read_blob(project, _head(project), "nope.py")


class TestPullRequest:
    def _gh(self, monkeypatch, result=None, error=None):
        monkeypatch.setattr(repo, "find_executable", lambda name: "/bin/gh")

        real = subprocess.run

        def run(argv, **kwargs):
            if argv[0] != "/bin/gh":
                return real(argv, **kwargs)
            if error:
                raise error
            return result

        monkeypatch.setattr(repo.subprocess, "run", run)

    def test_a_url_that_is_not_a_pull_request_or_no_gh(self, project, monkeypatch):
        assert merge_of_pr(project, "file:///etc/passwd") is None
        monkeypatch.setattr(repo, "find_executable", lambda name: None)
        assert merge_of_pr(project, PR) is None

    @pytest.mark.parametrize(
        "result",
        [
            SimpleNamespace(returncode=1, stdout=""),
            SimpleNamespace(returncode=0, stdout="not json"),
            SimpleNamespace(returncode=0, stdout=json.dumps({"state": "OPEN"})),
            SimpleNamespace(
                returncode=0,
                stdout=json.dumps({"state": "MERGED", "mergeCommit": {"oid": "x"}}),
            ),
        ],
    )
    def test_an_answer_that_names_no_merge_commit(self, project, monkeypatch, result):
        self._gh(monkeypatch, result=result)
        assert merge_of_pr(project, PR) is None

    def test_gh_that_does_not_answer(self, project, monkeypatch):
        self._gh(monkeypatch, error=subprocess.TimeoutExpired("gh", 30))
        assert merge_of_pr(project, PR) is None

    def test_the_merge_commit_is_resolved_in_the_project(self, project, monkeypatch):
        sha = _head(project)
        data = {"state": "MERGED", "mergeCommit": {"oid": sha}}
        self._gh(
            monkeypatch, result=SimpleNamespace(returncode=0, stdout=json.dumps(data))
        )
        assert merge_of_pr(project, PR) == sha


class TestCopies:
    def test_a_destination_that_exists_is_refused(self, project, tmp_path):
        (tmp_path / "copy").mkdir()
        with pytest.raises(BenchError, match="already exists"):
            isolated_copy(project, _head(project), tmp_path / "copy", 1)

    def test_a_commit_git_will_not_fetch_by_id_comes_through_a_ref(
        self, project, tmp_path, monkeypatch
    ):
        sha = _head(project)
        real = repo.run_git

        def run_git(args, cwd, timeout=120):
            if args[0] == "fetch" and args[-1] == sha:
                return SimpleNamespace(returncode=1, stdout="", stderr="not allowed")
            return real(args, cwd=cwd, timeout=timeout)

        monkeypatch.setattr(repo, "run_git", run_git)
        isolated_copy(project, sha, tmp_path / "copy", 1)
        assert _head(tmp_path / "copy") == sha
        assert _git(project, "for-each-ref", "refs/workpilot-bench") == ""

    def test_a_copy_at_another_commit_is_refused(self, project, tmp_path, monkeypatch):
        sha = _head(project)
        real = repo.git

        def fake_git(args, cwd, timeout=120):
            if args == ["rev-parse", "HEAD"]:
                return "0" * 40 + "\n"
            return real(args, cwd, timeout)

        monkeypatch.setattr(repo, "git", fake_git)
        with pytest.raises(BenchError, match="the copy is at"):
            isolated_copy(project, sha, tmp_path / "copy", 1)

    def test_agent_tests_go_back_to_the_base(self, project):
        base = _head(project)
        _write(project, "tests/test_a.py", "def test_a():\n    assert False\n")
        (project / "tests" / "test_b.py").unlink()
        (project / "tests" / "test_b.py").mkdir()  # an empty folder where the test was
        reset = reset_agent_tests(project, base, repo.TestChanges())
        assert reset == ["tests/test_a.py", "tests/test_b.py"]
        assert "assert False" not in (project / "tests" / "test_a.py").read_text(
            encoding="utf-8"
        )
        assert (project / "tests" / "test_b.py").is_file()

    def test_a_file_where_a_folder_should_be_is_refused(self, tmp_path):
        _write(tmp_path, "tests", "a file")
        with pytest.raises(BenchError, match="a file stands where a folder should be"):
            safe_destination(tmp_path, "tests/test_a.py")

    def test_overlay_removes_deleted_tests_and_replaces_links_and_folders(
        self, project, tmp_path
    ):
        target = _head(project)
        copy = tmp_path / "copy"
        _write(copy, "tests/gone.py", "x")
        (copy / "tests" / "gone_dir").mkdir()
        (copy / "tests" / "test_a.py").mkdir()
        try:
            (copy / "tests" / "test_b.py").symlink_to(tmp_path)
        except (OSError, NotImplementedError):
            _write(copy, "tests/test_b.py", "stale")
        changes = repo.TestChanges(
            changed=["tests/test_a.py", "tests/test_b.py"],
            deleted=["tests/gone.py", "tests/gone_dir"],
        )
        overlay_tests(project, target, copy, changes)
        assert not (copy / "tests" / "gone.py").exists()
        assert not (copy / "tests" / "gone_dir").exists()
        assert (
            (copy / "tests" / "test_a.py")
            .read_text(encoding="utf-8")
            .startswith("def test_a")
        )
        assert not (copy / "tests" / "test_b.py").is_symlink()
