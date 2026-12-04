"""A multi-repo orchestration on repositories that are odd or missing.

`test_multi_repo_runner.py` runs the three steps on two tidy repositories;
here a repository is gone, has a broken `package.json`, is a Python project
or a monorepo with workspaces; a check runs before anything completed or
without a manifest; a brief names a pull request, a vanished worktree or a
huge diff; and the detector meets a repository it cannot diff, one with no
checkout, and dependencies that do not concern it.
"""

from __future__ import annotations

import asyncio
import json
import subprocess
from pathlib import Path

import pytest
from orchestration import BreakingChangeDetector, CrossRepoSpecManager
from orchestration import orchestrator as orchestrator_module
from orchestration.orchestrator import MultiRepoOrchestrator
from orchestration.repo_graph import DependencyType, RepoDependency, RepoDependencyGraph


def _git(repo: Path, *args: str) -> None:
    subprocess.run(["git", *args], cwd=str(repo), check=True, capture_output=True)


def _orchestrator(tmp_path: Path, repos: list[dict] | None = None):
    return MultiRepoOrchestrator(tmp_path / "orch", repos or [], "Rename b")


def _analyse(tmp_path: Path, path: Path) -> dict:
    orch = _orchestrator(tmp_path)
    return asyncio.run(orch._analyze_single_repo("repo", path))


def test_a_repository_that_is_gone_is_unknown(tmp_path: Path) -> None:
    analysis = _analyse(tmp_path, tmp_path / "gone")
    assert analysis["project_type"] == "unknown"
    assert analysis["dependencies"] == []


def test_a_broken_package_json_lists_no_dependency(tmp_path: Path) -> None:
    repo = tmp_path / "web"
    repo.mkdir()
    (repo / "package.json").write_text("{ not json", encoding="utf-8")
    assert _analyse(tmp_path, repo)["dependencies"] == []


def test_a_python_project_lists_its_requirements(tmp_path: Path) -> None:
    repo = tmp_path / "api"
    repo.mkdir()
    (repo / "requirements.txt").write_text(
        "# pinned\nfastapi==0.120.0\nuvicorn[standard]>=0.30\n\nshared-lib<=2\n",
        encoding="utf-8",
    )
    (repo / "pyproject.toml").write_text("[project]\n", encoding="utf-8")
    analysis = _analyse(tmp_path, repo)
    assert analysis["project_type"] == "python"
    assert analysis["dependencies"] == ["fastapi", "uvicorn", "shared-lib"]


def test_a_python_project_without_requirements_lists_none(tmp_path: Path) -> None:
    repo = tmp_path / "api"
    repo.mkdir()
    (repo / "setup.py").write_text("", encoding="utf-8")
    analysis = _analyse(tmp_path, repo)
    assert (analysis["project_type"], analysis["dependencies"]) == ("python", [])


def test_requirements_that_cannot_be_read_list_none(tmp_path: Path) -> None:
    repo = tmp_path / "api"
    (repo / "requirements.txt").mkdir(parents=True)  # a folder, not a file
    analysis = _analyse(tmp_path, repo)
    assert (analysis["project_type"], analysis["dependencies"]) == ("python", [])


def test_a_monorepo_publishes_its_workspace_packages(tmp_path: Path) -> None:
    repo = tmp_path / "mono"
    for name, content in {
        "packages/ui": {"name": "@acme/ui"},
        "packages/broken": None,
        "packages/nameless": {"private": True},
        "apps/site": {"name": "@acme/site"},
    }.items():
        folder = repo / name
        folder.mkdir(parents=True)
        (folder / "package.json").write_text(
            json.dumps(content) if content is not None else "{ broken",
            encoding="utf-8",
        )
    (repo / "packages" / "README.md").write_text("", encoding="utf-8")
    (repo / "turbo.json").write_text("{}", encoding="utf-8")
    analysis = _analyse(tmp_path, repo)
    assert analysis["project_type"] == "monorepo"
    assert sorted(analysis["published_packages"]) == ["@acme/site", "@acme/ui"]


def test_a_check_without_a_manifest_says_it_is_missing(tmp_path: Path) -> None:
    with pytest.raises(FileNotFoundError, match="manifest.json is missing"):
        asyncio.run(_orchestrator(tmp_path).check_breaking_changes())


def _manifest(tmp_path: Path, repos: list[dict]) -> MultiRepoOrchestrator:
    graph = RepoDependencyGraph()
    for repo in repos:
        graph.add_repo(repo["repo"])
    CrossRepoSpecManager(tmp_path / "orch").create_master_spec(
        task_description="Rename b",
        repos=repos,
        dependency_graph=graph.to_dict(),
        execution_order=[r["repo"] for r in repos],
    )
    return _orchestrator(tmp_path, repos)


def test_a_check_before_any_repository_completed_finds_nothing(tmp_path: Path):
    orch = _manifest(tmp_path, [{"repo": "lib", "repo_path": str(tmp_path / "lib")}])
    assert asyncio.run(orch.check_breaking_changes()) == []


def test_a_brief_names_the_pull_request_and_cuts_a_huge_diff(
    tmp_path: Path, monkeypatch
) -> None:
    lib = tmp_path / "lib"
    lib.mkdir()
    _git(lib, "init", "-q", "-b", "main")
    _git(lib, "config", "user.email", "test@example.com")
    _git(lib, "config", "user.name", "test")
    (lib / "index.ts").write_text("export const a = 1;\n", encoding="utf-8")
    _git(lib, "add", "-A")
    _git(lib, "commit", "-q", "-m", "initial")
    _git(lib, "checkout", "-q", "-b", "workpilot/001-x")
    (lib / "index.ts").write_text("export const a = 2;\n", encoding="utf-8")
    _git(lib, "commit", "-q", "-am", "change a")

    repos = [
        {"repo": "lib", "repo_path": str(lib)},
        {"repo": "docs", "repo_path": str(tmp_path / "docs")},
        {"repo": "app", "repo_path": str(tmp_path / "app")},
    ]
    orch = _manifest(tmp_path, repos)
    manifest = orch.spec_manager.load_manifest()
    manifest.update_sub_spec_status(
        "lib",
        "completed",
        worktree_path=str(lib),
        branch_name="workpilot/001-x",
        base_branch="main",
        pr_url="https://forge.example/acme/lib/pull/7",
    )
    # Done, but its worktree was removed since.
    manifest.update_sub_spec_status(
        "docs", "completed", worktree_path=str(tmp_path / "docs-wt")
    )
    orch.spec_manager.save_manifest(manifest)
    monkeypatch.setattr(orchestrator_module, "_MAX_DIFF_STAT_CHARS", 10)

    brief = orch.build_brief("app")

    assert "- Pull request: https://forge.example/acme/lib/pull/7" in brief
    assert "…" in brief
    assert "### docs" in brief


def test_a_repository_git_cannot_diff_has_no_changes(tmp_path, monkeypatch) -> None:
    from orchestration import breaking_changes

    def no_git(*_args, **_kwargs):
        raise OSError("git is not installed")

    monkeypatch.setattr(breaking_changes.subprocess, "run", no_git)
    assert BreakingChangeDetector({}).diff_stat(tmp_path) == ""


def test_the_detector_skips_what_does_not_concern_a_repository(
    tmp_path: Path, monkeypatch
) -> None:
    lib = tmp_path / "lib"
    lib.mkdir()
    graph = RepoDependencyGraph()
    for name in ("lib", "app", "tool", "gone"):
        graph.add_repo(name)
    graph.add_dependency(RepoDependency("app", "lib", DependencyType.PACKAGE))
    graph.add_dependency(RepoDependency("tool", "app", DependencyType.PACKAGE))
    graph.add_dependency(RepoDependency("gone", "lib", DependencyType.PACKAGE))
    detector = BreakingChangeDetector({"lib": lib, "app": tmp_path / "app"})
    monkeypatch.setattr(detector, "_get_changed_files", lambda *_a: ["index.ts"])
    seen: list[str] = []

    def analyse(**kwargs):
        seen.append(kwargs["consumer_repo"])
        return []

    monkeypatch.setattr(detector, "_analyze_changes_for_dependency", analyse)
    found = asyncio.run(detector.detect_breaking_changes(["lib", "app"], graph))
    # app: a checkout that does not exist; lib: only its consumer app is read,
    # not the tool (it depends on app) nor "gone" (no checkout, not completed).
    assert found == [] and seen == ["app"]
