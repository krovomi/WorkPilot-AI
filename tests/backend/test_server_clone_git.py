"""Git run by the server in a project's clone (``server/services/clone_git.py``).

A clone and its workspaces are written by the project's runs. The server
runs git there only when the clone's own git settings are a clone's, and
always with hooks off, no file system monitor and the clone transports only.
"""

from __future__ import annotations

import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from server.services import clone_git
from server.services.clone_git import (
    CloneGitRefused,
    check_clone_git,
    hardened_env,
    refusal_of,
    server_clone_refusal,
)


def _git(cwd: Path, *args: str) -> str:
    return subprocess.run(
        ["git", *args],
        cwd=cwd,
        check=True,
        capture_output=True,
        text=True,
        encoding="utf-8",
    ).stdout


@pytest.fixture
def clone(tmp_path: Path) -> Path:
    repo = tmp_path / "clone"
    repo.mkdir()
    _git(repo, "init", "-q", "-b", "main")
    _git(repo, "config", "user.name", "Test")
    _git(repo, "config", "user.email", "test@example.invalid")
    _git(repo, "remote", "add", "origin", "https://example.invalid/team/app.git")
    (repo / "a.txt").write_text("one\n", encoding="utf-8")
    _git(repo, "add", "a.txt")
    _git(repo, "commit", "-q", "-m", "first")
    return repo


def _link(link: Path, target: Path) -> None:
    try:
        link.symlink_to(target)
    except (OSError, NotImplementedError):
        pytest.skip("symlinks need privileges on this platform")


def _set(repo: Path, key: str, value: str) -> None:
    _git(repo, "config", key, value)


def test_a_plain_clone_passes(clone: Path) -> None:
    _set(clone, "branch.main.remote", "origin")
    _set(clone, "branch.main.merge", "refs/heads/main")
    _set(clone, "advice.detachedHead", "false")
    check_clone_git(clone)


def test_a_hook_manager_setting_passes(clone: Path) -> None:
    # husky writes it on install; the server's own setting overrides it.
    _set(clone, "core.hooksPath", ".husky/_")
    check_clone_git(clone)


@pytest.mark.parametrize(
    ("key", "value"),
    [
        ("diff.external", "/bin/true"),
        ("diff.custom.textconv", "/bin/true"),
        ("filter.custom.clean", "/bin/true"),
        ("filter.custom.process", "/bin/true"),
        ("core.sshCommand", "/bin/true"),
        ("core.askPass", "/bin/true"),
        ("core.gitProxy", "/bin/true"),
        ("core.worktree", "/elsewhere"),
        ("credential.helper", "!/bin/true"),
        ("include.path", "/elsewhere/config"),
        ("includeIf.gitdir:/x/.path", "/elsewhere/config"),
        ("remote.origin.uploadpack", "/bin/true"),
        ("remote.origin.url", "file:///elsewhere"),
        ("remote.other.url", "ext::sh -c true"),
        ("submodule.lib.update", "!/bin/true"),
        ("extensions.worktreeConfig", "true"),
        ("http.proxy", "http://127.0.0.1:1"),
    ],
)
def test_a_setting_that_can_start_or_redirect_is_refused(
    clone: Path, key: str, value: str
) -> None:
    _set(clone, key, value)
    with pytest.raises(CloneGitRefused):
        check_clone_git(clone)


def test_refusal_reads_names_as_git_lists_them() -> None:
    assert refusal_of("remote.my.fork.url", "https://example.invalid/x.git") is None
    assert refusal_of("remote.my.fork.url", "-oProxyCommand=x") is not None
    assert refusal_of("branch.feat/x.merge", "refs/heads/feat/x") is None
    assert refusal_of("color.diff.meta", "blue") is None
    assert refusal_of("merge.ours.driver", "true") is not None
    assert refusal_of("bare", None) is not None


def test_borrowed_objects_are_refused(clone: Path, tmp_path: Path) -> None:
    other = tmp_path / "other"
    other.mkdir()
    (clone / ".git" / "objects" / "info").mkdir(parents=True, exist_ok=True)
    (clone / ".git" / "objects" / "info" / "alternates").write_text(
        f"{other}\n", encoding="utf-8"
    )
    with pytest.raises(CloneGitRefused):
        check_clone_git(clone)


def test_an_include_is_refused_without_being_followed(
    clone: Path, tmp_path: Path
) -> None:
    included = tmp_path / "included"
    included.write_text("[core]\n\tbare = false\n", encoding="utf-8")
    _set(clone, "include.path", str(included))
    with pytest.raises(CloneGitRefused, match="include"):
        check_clone_git(clone)


def test_a_real_workspace_passes(clone: Path) -> None:
    workspace = clone / ".workpilot" / "worktrees" / "tasks" / "001-card"
    _git(clone, "worktree", "add", "-q", "-b", "card", str(workspace))
    check_clone_git(workspace)


def test_a_workspace_pointing_at_another_git_folder_is_refused(
    clone: Path, tmp_path: Path
) -> None:
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    _git(elsewhere, "init", "-q")
    _set(elsewhere, "diff.external", "/bin/true")
    workspace = clone / ".workpilot" / "worktrees" / "tasks" / "001-card"
    workspace.mkdir(parents=True)
    (workspace / ".git").write_text(f"gitdir: {elsewhere / '.git'}\n", encoding="utf-8")
    with pytest.raises(CloneGitRefused):
        check_clone_git(workspace)


def test_a_workspace_whose_commondir_leaves_the_clone_is_refused(
    clone: Path, tmp_path: Path
) -> None:
    workspace = clone / ".workpilot" / "worktrees" / "tasks" / "001-card"
    _git(clone, "worktree", "add", "-q", "-b", "card", str(workspace))
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    _git(elsewhere, "init", "-q")
    gitdir = clone / ".git" / "worktrees" / "001-card"
    (gitdir / "commondir").write_text(f"{elsewhere / '.git'}\n", encoding="utf-8")
    with pytest.raises(CloneGitRefused):
        check_clone_git(workspace)


def test_the_hardened_env_runs_no_hook(clone: Path, tmp_path: Path) -> None:
    marker = tmp_path / "ran"
    hooks = clone / "hooks"
    hooks.mkdir()
    hook = hooks / "pre-commit"
    hook.write_text(f"#!/bin/sh\ntouch '{marker}'\n", encoding="utf-8")
    hook.chmod(0o755)
    _set(clone, "core.hooksPath", str(hooks))
    subprocess.run(
        ["git", "commit", "-q", "--allow-empty", "-m", "second"],
        cwd=clone,
        env=hardened_env(),
        check=True,
        capture_output=True,
    )
    assert not marker.exists()


def test_the_hardened_env_refuses_a_local_transport(
    clone: Path, tmp_path: Path
) -> None:
    result = subprocess.run(
        ["git", "ls-remote", f"file://{clone}"],
        cwd=tmp_path,
        env=hardened_env(),
        capture_output=True,
        text=True,
    )
    assert result.returncode != 0


def test_the_hardened_env_keeps_earlier_command_settings() -> None:
    env = hardened_env(
        {"GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": "a.b", "GIT_CONFIG_VALUE_0": "c"}
    )
    assert env["GIT_CONFIG_KEY_0"] == "a.b"
    assert env["GIT_CONFIG_KEY_1"] == "core.hooksPath"
    assert int(env["GIT_CONFIG_COUNT"]) == 1 + len(clone_git.HARDENED_SETTINGS)


def test_only_a_server_holds_a_project_to_it(
    clone: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _set(clone, "diff.external", "/bin/true")
    monkeypatch.setattr(
        "server.config.get_settings", lambda: SimpleNamespace(server_mode=False)
    )
    assert server_clone_refusal(clone) is None
    monkeypatch.setattr(
        "server.config.get_settings", lambda: SimpleNamespace(server_mode=True)
    )
    assert server_clone_refusal(clone) is not None


def test_card_changes_are_not_read_with_a_clone_program(
    clone: Path, tmp_path: Path
) -> None:
    from shared_board.review import _changes

    marker = tmp_path / "ran"
    program = tmp_path / "program.sh"
    program.write_text(f"#!/bin/sh\ntouch '{marker}'\n", encoding="utf-8")
    program.chmod(0o755)
    workspace = clone / ".workpilot" / "worktrees" / "tasks" / "001-card"
    _git(clone, "worktree", "add", "-q", "-b", "workpilot/001-card", str(workspace))
    (workspace / "a.txt").write_text("two\n", encoding="utf-8")
    _git(workspace, "commit", "-q", "-am", "change")
    _set(clone, "diff.external", str(program))
    with pytest.raises(HTTPException) as refused:
        _changes(clone, "main", "001-card")
    assert refused.value.status_code == 409
    assert not marker.exists()


def test_card_changes_of_a_plain_clone_are_read(clone: Path) -> None:
    from shared_board.review import _changes

    workspace = clone / ".workpilot" / "worktrees" / "tasks" / "001-card"
    _git(clone, "worktree", "add", "-q", "-b", "workpilot/001-card", str(workspace))
    (workspace / "a.txt").write_text("two\n", encoding="utf-8")
    _git(workspace, "commit", "-q", "-am", "change")
    changes = _changes(clone, "main", "001-card")
    assert changes["exists"] is True
    assert [f["path"] for f in changes["files"]] == ["a.txt"]


def test_a_folder_outside_any_repository_is_refused(tmp_path: Path) -> None:
    lone = tmp_path / "lone"
    lone.mkdir()
    with pytest.raises(CloneGitRefused, match="not inside"):
        check_clone_git(lone)


def test_a_linked_git_folder_is_refused(clone: Path, tmp_path: Path) -> None:
    linked = tmp_path / "linked"
    linked.mkdir()
    _link(linked / ".git", clone / ".git")
    with pytest.raises(CloneGitRefused, match="link"):
        check_clone_git(linked)


def test_a_git_file_naming_nothing_is_refused(clone: Path) -> None:
    workspace = clone / "ws"
    workspace.mkdir()
    (workspace / ".git").write_text("not a pointer\n", encoding="utf-8")
    with pytest.raises(CloneGitRefused, match="names no git folder"):
        check_clone_git(workspace)


def test_a_git_file_naming_a_missing_folder_is_refused(clone: Path) -> None:
    workspace = clone / "ws"
    workspace.mkdir()
    (workspace / ".git").write_text(
        f"gitdir: {clone / '.git' / 'worktrees' / 'gone'}\n", encoding="utf-8"
    )
    with pytest.raises(CloneGitRefused, match="cannot be read"):
        check_clone_git(workspace)


def test_a_linked_settings_file_is_refused(clone: Path, tmp_path: Path) -> None:
    real = tmp_path / "config"
    real.write_text((clone / ".git" / "config").read_text(encoding="utf-8"))
    (clone / ".git" / "config").unlink()
    _link(clone / ".git" / "config", real)
    with pytest.raises(CloneGitRefused, match="link"):
        check_clone_git(clone)


def test_no_settings_file_is_no_setting(clone: Path) -> None:
    (clone / ".git" / "config").unlink()
    check_clone_git(clone)


def test_a_settings_file_too_large_is_refused(
    clone: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(clone_git, "_MAX_CONFIG_BYTES", 1)
    with pytest.raises(CloneGitRefused, match="too large"):
        check_clone_git(clone)


def test_an_unparsable_settings_file_is_refused(clone: Path) -> None:
    (clone / ".git" / "config").write_text("[core\n", encoding="utf-8")
    with pytest.raises(CloneGitRefused, match="could not be read"):
        check_clone_git(clone)


def test_settings_cannot_be_read_without_git(
    clone: Path, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(clone_git.shutil, "which", lambda _: str(tmp_path / "nogit"))
    with pytest.raises(CloneGitRefused, match="could not be read"):
        check_clone_git(clone)


def test_a_setting_without_value_is_read(clone: Path) -> None:
    config = clone / ".git" / "config"
    config.write_text(
        config.read_text(encoding="utf-8") + "[core]\n\tbare\n", encoding="utf-8"
    )
    check_clone_git(clone)


def test_an_unreadable_command_count_starts_over() -> None:
    env = hardened_env({"GIT_CONFIG_COUNT": "many"})
    assert env["GIT_CONFIG_KEY_0"] == "core.hooksPath"


def test_the_default_env_drops_what_relocates_a_repository(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("GIT_DIR", "/elsewhere")
    assert "GIT_DIR" not in hardened_env()


def _refusing(monkeypatch: pytest.MonkeyPatch, module: object) -> None:
    monkeypatch.setattr(module, "server_clone_refusal", lambda _path: "refused")


def test_build_comparison_reads_no_refused_clone(
    clone: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from shared_features import build_compare, build_compare_segments

    _refusing(monkeypatch, build_compare)
    _refusing(monkeypatch, build_compare_segments)
    assert build_compare.size_bucket(clone) == "unknown"
    assert build_compare_segments.team_bucket(clone) == "unknown"


def test_waves_read_no_refused_clone(
    clone: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from server.services import clone_git as module
    from shared_features.waves import git_reads

    _refusing(monkeypatch, module)
    assert git_reads.git_run(clone, ["status"], timeout=10) is None


async def test_a_refused_clone_is_not_fetched(clone: Path) -> None:
    from server.services.repos import RepoError, fetch_project

    _set(clone, "core.sshCommand", "/bin/true")
    with pytest.raises(RepoError, match="refused"):
        await fetch_project(str(clone))


async def test_a_plain_clone_is_fetched(clone: Path, tmp_path: Path) -> None:
    from server.services.repos import fetch_project

    # No remote to reach: an empty list of remotes fetches nothing.
    _git(clone, "remote", "remove", "origin")
    await fetch_project(str(clone))
