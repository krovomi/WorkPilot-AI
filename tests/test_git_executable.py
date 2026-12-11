"""Tests for git_executable module - environment isolation and git executable finding."""

import os
import subprocess
from unittest.mock import patch

import pytest
from foundation.git_executable import (
    GIT_ENV_VARS_TO_CLEAR,
    get_git_executable,
    get_isolated_git_env,
    run_git,
    safe_git_env,
)


class TestGetIsolatedGitEnv:
    """Tests for get_isolated_git_env() function."""

    def test_clears_git_dir(self):
        """GIT_DIR should be removed from the environment."""
        base_env = {"GIT_DIR": "/some/path", "PATH": "/usr/bin"}
        env = get_isolated_git_env(base_env)
        assert "GIT_DIR" not in env
        assert env["PATH"] == "/usr/bin"

    def test_clears_git_work_tree(self):
        """GIT_WORK_TREE should be removed from the environment."""
        base_env = {"GIT_WORK_TREE": "/some/worktree", "HOME": "/home/user"}
        env = get_isolated_git_env(base_env)
        assert "GIT_WORK_TREE" not in env
        assert env["HOME"] == "/home/user"

    def test_clears_all_git_env_vars(self):
        """All variables in GIT_ENV_VARS_TO_CLEAR should be removed."""
        # Create env with all the git vars set
        base_env = {var: f"value_{var}" for var in GIT_ENV_VARS_TO_CLEAR}
        base_env["PATH"] = "/usr/bin"
        base_env["HOME"] = "/home/user"

        env = get_isolated_git_env(base_env)

        # None of the git vars should remain
        for var in GIT_ENV_VARS_TO_CLEAR:
            assert var not in env, f"{var} should have been cleared"

        # Non-git vars should be preserved
        assert env["PATH"] == "/usr/bin"
        assert env["HOME"] == "/home/user"

    def test_sets_husky_zero(self):
        """HUSKY should be set to '0' to disable user hooks."""
        env = get_isolated_git_env({"PATH": "/usr/bin"})
        assert env["HUSKY"] == "0"

    def test_husky_overrides_existing_value(self):
        """HUSKY=0 should override any existing HUSKY value."""
        base_env = {"HUSKY": "1", "PATH": "/usr/bin"}
        env = get_isolated_git_env(base_env)
        assert env["HUSKY"] == "0"

    def test_does_not_modify_original_env(self):
        """The original environment dict should not be modified."""
        base_env = {"GIT_DIR": "/some/path", "PATH": "/usr/bin"}
        original_git_dir = base_env["GIT_DIR"]

        get_isolated_git_env(base_env)

        assert base_env["GIT_DIR"] == original_git_dir

    def test_uses_os_environ_by_default(self):
        """When no base_env is provided, should use os.environ."""
        with patch.dict(os.environ, {"GIT_DIR": "/test/path"}, clear=False):
            env = get_isolated_git_env()
            assert "GIT_DIR" not in env

    def test_preserves_unrelated_vars(self):
        """Environment variables not in the clear list should be preserved."""
        base_env = {
            "PATH": "/usr/bin",
            "HOME": "/home/user",
            "LANG": "en_US.UTF-8",
            "CUSTOM_VAR": "custom_value",
            "GIT_DIR": "/should/be/cleared",
        }

        env = get_isolated_git_env(base_env)

        assert env["PATH"] == "/usr/bin"
        assert env["HOME"] == "/home/user"
        assert env["LANG"] == "en_US.UTF-8"
        assert env["CUSTOM_VAR"] == "custom_value"


class TestGitEnvVarsToClear:
    """Tests for the GIT_ENV_VARS_TO_CLEAR constant."""

    def test_contains_git_dir(self):
        """GIT_DIR must be in the list."""
        assert "GIT_DIR" in GIT_ENV_VARS_TO_CLEAR

    def test_contains_git_work_tree(self):
        """GIT_WORK_TREE must be in the list."""
        assert "GIT_WORK_TREE" in GIT_ENV_VARS_TO_CLEAR

    def test_contains_git_index_file(self):
        """GIT_INDEX_FILE must be in the list."""
        assert "GIT_INDEX_FILE" in GIT_ENV_VARS_TO_CLEAR

    def test_contains_author_identity_vars(self):
        """Author identity variables must be in the list."""
        assert "GIT_AUTHOR_NAME" in GIT_ENV_VARS_TO_CLEAR
        assert "GIT_AUTHOR_EMAIL" in GIT_ENV_VARS_TO_CLEAR
        assert "GIT_AUTHOR_DATE" in GIT_ENV_VARS_TO_CLEAR

    def test_contains_committer_identity_vars(self):
        """Committer identity variables must be in the list."""
        assert "GIT_COMMITTER_NAME" in GIT_ENV_VARS_TO_CLEAR
        assert "GIT_COMMITTER_EMAIL" in GIT_ENV_VARS_TO_CLEAR
        assert "GIT_COMMITTER_DATE" in GIT_ENV_VARS_TO_CLEAR


class TestRunGit:
    """Tests for run_git() function."""

    def test_uses_isolated_env_by_default(self):
        """run_git should use isolated environment by default."""
        with patch("foundation.git_executable.subprocess.run") as mock_run:
            mock_run.return_value = subprocess.CompletedProcess(
                args=["git", "status"], returncode=0, stdout="", stderr=""
            )

            run_git(["status"])

            # Check that env was passed and doesn't contain GIT_DIR
            call_kwargs = mock_run.call_args.kwargs
            assert "env" in call_kwargs
            assert "GIT_DIR" not in call_kwargs["env"]
            assert call_kwargs["env"]["HUSKY"] == "0"

    def test_respects_isolate_env_false(self):
        """run_git with isolate_env=False keeps the environment, plus the safe settings."""
        with patch("foundation.git_executable.subprocess.run") as mock_run:
            mock_run.return_value = subprocess.CompletedProcess(
                args=["git", "status"], returncode=0, stdout="", stderr=""
            )

            run_git(["status"], isolate_env=False)

            call_kwargs = mock_run.call_args.kwargs
            # The process environment is kept as it is (nothing isolated);
            # only WorkPilot's own git settings are added.
            assert call_kwargs["env"] == safe_git_env(os.environ)

    def test_allows_custom_env(self):
        """run_git should accept custom environment."""
        custom_env = {"PATH": "/custom/path", "CUSTOM": "value"}

        with patch("foundation.git_executable.subprocess.run") as mock_run:
            mock_run.return_value = subprocess.CompletedProcess(
                args=["git", "status"], returncode=0, stdout="", stderr=""
            )

            run_git(["status"], env=custom_env)

            call_kwargs = mock_run.call_args.kwargs
            assert call_kwargs["env"] == safe_git_env(custom_env)

    def test_handles_timeout(self):
        """run_git should handle timeout gracefully."""
        with patch("foundation.git_executable.subprocess.run") as mock_run:
            mock_run.side_effect = subprocess.TimeoutExpired(cmd="git", timeout=60)

            result = run_git(["status"], timeout=60)

            assert result.returncode == -1
            assert "timed out" in result.stderr

    def test_handles_file_not_found(self):
        """run_git should handle missing git executable gracefully."""
        with patch("foundation.git_executable.subprocess.run") as mock_run:
            mock_run.side_effect = FileNotFoundError()

            result = run_git(["status"])

            assert result.returncode == -1
            assert "not found" in result.stderr


class TestGetGitExecutable:
    """Tests for get_git_executable() function."""

    def test_returns_string(self):
        """get_git_executable should return a string path."""
        result = get_git_executable()
        assert isinstance(result, str)
        assert len(result) > 0

    def test_caches_result(self):
        """get_git_executable should cache the result."""
        # Call twice and verify same result
        result1 = get_git_executable()
        result2 = get_git_executable()
        assert result1 == result2


class TestFindGitExecutable:
    """Where git is looked for, in order, on each OS."""

    @pytest.fixture
    def finder(self, monkeypatch, tmp_path):
        from foundation import git_executable as module

        monkeypatch.delenv("CLAUDE_CODE_GIT_BASH_PATH", raising=False)
        monkeypatch.setattr(module.shutil, "which", lambda _name: None)
        monkeypatch.setattr(module, "is_windows", lambda: False)
        monkeypatch.setattr(module, "_cached_git_path", None)
        return module

    def _git_for_windows(self, root):
        bash = root / "Git" / "bin" / "bash.exe"
        bash.parent.mkdir(parents=True)
        bash.write_bytes(b"")
        return bash

    @pytest.mark.parametrize("sub", ["cmd/git.exe", "bin/git.exe"])
    def test_the_bash_the_app_names_leads_to_its_git(
        self, finder, monkeypatch, tmp_path, sub
    ):
        bash = self._git_for_windows(tmp_path)
        git = tmp_path / "Git" / sub
        git.parent.mkdir(parents=True, exist_ok=True)
        git.write_bytes(b"")
        monkeypatch.setenv("CLAUDE_CODE_GIT_BASH_PATH", str(bash))

        assert finder._find_git_executable() == str(git)

    def test_a_bash_without_git_beside_it_is_passed_over(
        self, finder, monkeypatch, tmp_path
    ):
        monkeypatch.setenv(
            "CLAUDE_CODE_GIT_BASH_PATH", str(self._git_for_windows(tmp_path))
        )
        monkeypatch.setattr(finder.shutil, "which", lambda _name: "/usr/bin/git")
        assert finder._find_git_executable() == "/usr/bin/git"

    def test_a_named_bash_that_does_not_exist(self, finder, monkeypatch, tmp_path):
        monkeypatch.setenv(
            "CLAUDE_CODE_GIT_BASH_PATH", str(tmp_path / "nope" / "bash.exe")
        )
        assert finder._check_bash_path() is None

    def test_an_unreadable_bash_path(self, finder, monkeypatch, tmp_path):
        def denied(_path):
            raise PermissionError("denied")

        monkeypatch.setenv("CLAUDE_CODE_GIT_BASH_PATH", str(tmp_path / "bash.exe"))
        monkeypatch.setattr(finder.Path, "exists", denied)
        assert finder._check_bash_path() is None

    def test_elsewhere_without_git_on_the_path(self, finder):
        assert finder._find_git_executable() == "git"

    def test_windows_looks_in_the_usual_install_folders(self, finder, monkeypatch):
        monkeypatch.setattr(finder, "is_windows", lambda: True)
        installed = r"C:\Program Files (x86)\Git\cmd\git.exe"
        monkeypatch.setattr(finder.os.path, "isfile", lambda path: path == installed)

        assert finder._find_git_executable() == installed

    def test_nothing_found_falls_back_to_the_bare_name(self, finder, monkeypatch):
        monkeypatch.setattr(finder, "is_windows", lambda: True)
        monkeypatch.setattr(finder, "_check_windows_git_paths", lambda: None)
        assert finder._find_git_executable() == "git"

    def test_a_candidate_that_cannot_be_checked_is_skipped(
        self, finder, monkeypatch, tmp_path
    ):
        real = tmp_path / "git.exe"
        real.write_bytes(b"")
        checked: list[str] = []

        def isfile(path):
            checked.append(path)
            if path == "broken":
                raise OSError("denied")
            return path == str(real)

        monkeypatch.setattr(finder.os.path, "isfile", isfile)
        assert finder._find_existing_file(["broken", "missing", str(real)]) == str(real)
        assert finder._find_existing_file(["missing"]) is None
        assert checked[:3] == ["broken", "missing", str(real)]
