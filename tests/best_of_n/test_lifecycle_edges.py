"""Best-of-N edges: odd files on disk, git refusing a step, the default worktree maker."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest
from best_of_n import (
    STATE_FILENAME,
    BestOfNError,
    adopt,
    lifecycle,
    parse_variants,
    prepare,
    rank,
    read_state,
    variant_spec_id,
)
from best_of_n.variants import write_state

PARENT = "001-login"
ENGINES = [
    {"provider": "anthropic", "model": "model-a", "effort": "high"},
    {"provider": "openai", "model": "model-b", "effort": "medium"},
]


def _git(cwd: Path, *args: str) -> str:
    return subprocess.run(
        ["git", *args],
        cwd=cwd,
        check=True,
        capture_output=True,
        text=True,
        encoding="utf-8",
    ).stdout.strip()


@pytest.fixture
def project(tmp_path: Path) -> Path:
    root = tmp_path / "repo"
    root.mkdir()
    _git(root, "init", "-q", "-b", "main")
    _git(root, "config", "user.email", "t@example.com")
    _git(root, "config", "user.name", "t")
    (root / "app.py").write_text("X = 1\n", encoding="utf-8")
    (root / ".gitignore").write_text(".workpilot/\n", encoding="utf-8")
    _git(root, "add", "-A")
    _git(root, "commit", "-qm", "base")
    spec = _parent(root)
    spec.mkdir(parents=True)
    (spec / "spec.md").write_text("# Login\n", encoding="utf-8")
    (spec / "task_metadata.json").write_text(
        json.dumps({"title": "Login"}), encoding="utf-8"
    )
    return root


def _parent(project: Path) -> Path:
    return project / ".workpilot" / "specs" / PARENT


def _worktree(project: Path, spec_id: str) -> Path:
    return project / ".workpilot" / "worktrees" / "tasks" / spec_id


def _create(project: Path, spec_id: str) -> None:
    _git(
        project,
        "worktree",
        "add",
        "-q",
        "-b",
        f"workpilot/{spec_id}",
        str(_worktree(project, spec_id)),
        "main",
    )


def _running(project: Path) -> None:
    """A run whose variants all exited."""
    prepare(
        project,
        _parent(project),
        parse_variants(ENGINES),
        create_worktree=lambda s: _create(project, s),
    )
    state = read_state(_parent(project))
    for entry in state["variants"]:
        entry["exitCode"] = 0
    (_parent(project) / STATE_FILENAME).write_text(json.dumps(state), encoding="utf-8")


class TestFiles:
    @pytest.mark.parametrize("text", ["{broken", "[1, 2]"])
    def test_metadata_that_is_not_an_object_reads_as_empty(self, tmp_path, text):
        (tmp_path / "task_metadata.json").write_text(text, encoding="utf-8")
        assert lifecycle._metadata(tmp_path) == {}

    def test_a_plan_without_a_started_subtask_has_not_started(self, tmp_path):
        plan = {
            "phases": [
                "phase",
                {"subtasks": ["x", {"status": "pending"}]},
                {"subtasks": None},
            ]
        }
        (tmp_path / "implementation_plan.json").write_text(
            json.dumps(plan), encoding="utf-8"
        )
        assert lifecycle._has_started(tmp_path) is False
        (tmp_path / "implementation_plan.json").write_text("[]", encoding="utf-8")
        assert lifecycle._has_started(tmp_path) is False

    def test_the_task_text_falls_back_to_the_task_name(self, tmp_path):
        task = tmp_path / "001-task"
        task.mkdir()
        (task / "requirements.json").write_text("{broken", encoding="utf-8")
        (task / "task_metadata.json").write_text("[]", encoding="utf-8")
        assert lifecycle._task_text(task) == "001-task"
        (task / "task_metadata.json").write_text(
            json.dumps({"title": " ", "description": " Do it "}), encoding="utf-8"
        )
        assert lifecycle._task_text(task) == "Do it"


class TestPrepare:
    def test_a_variant_cannot_start_its_own_run(self, project):
        (_parent(project) / "task_metadata.json").write_text(
            json.dumps({"bestOfN": {"parent": "000"}}), encoding="utf-8"
        )
        with pytest.raises(BestOfNError, match="itself a variant"):
            prepare(
                project,
                _parent(project),
                parse_variants(ENGINES),
                create_worktree=lambda s: None,
            )

    def test_without_a_maker_the_worktree_manager_builds_on_the_task_base(
        self, project, monkeypatch
    ):
        import core.worktree

        made: dict = {"created": []}

        class Manager:
            def __init__(self, root, base_branch=None, use_local_branch=False):
                made.update(root=root, base=base_branch, local=use_local_branch)

            def setup(self):
                made["setup"] = True

            def create_worktree(self, spec_id):
                made["created"].append(spec_id)

        monkeypatch.setattr(core.worktree, "WorktreeManager", Manager)
        (_parent(project) / "task_metadata.json").write_text(
            json.dumps({"baseBranch": "main", "useLocalBranch": True}), encoding="utf-8"
        )
        prepare(project, _parent(project), parse_variants(ENGINES))
        assert made["base"] == "main" and made["local"] is True and made["setup"]
        assert made["created"] == [
            variant_spec_id(PARENT, 1),
            variant_spec_id(PARENT, 2),
        ]

    def test_a_base_that_is_not_text_is_left_to_the_manager(self, project, monkeypatch):
        import core.worktree

        bases = []

        class Manager:
            def __init__(self, root, base_branch=None, use_local_branch=False):
                bases.append((base_branch, use_local_branch))

            def setup(self):
                pass

            def create_worktree(self, spec_id):
                pass

        monkeypatch.setattr(core.worktree, "WorktreeManager", Manager)
        (_parent(project) / "task_metadata.json").write_text(
            json.dumps({"baseBranch": 3, "useLocalBranch": "yes"}), encoding="utf-8"
        )
        prepare(project, _parent(project), parse_variants(ENGINES))
        assert bases == [(None, False)]

    def test_a_refusal_of_the_maker_is_kept_as_it_is(self, project):
        def refuse(spec_id):
            raise BestOfNError("no room for a worktree")

        with pytest.raises(BestOfNError, match="^no room for a worktree$"):
            prepare(
                project,
                _parent(project),
                parse_variants(ENGINES),
                create_worktree=refuse,
            )
        assert not (
            project / ".workpilot" / "specs" / variant_spec_id(PARENT, 1)
        ).exists()


class TestOpenRun:
    def test_no_run_and_a_run_without_variants(self, project):
        with pytest.raises(BestOfNError, match="no open best-of-N run"):
            rank(project, _parent(project))
        write_state(
            _parent(project), {"parent": PARENT, "phase": "running", "variants": []}
        )
        with pytest.raises(BestOfNError, match="lists no variant"):
            rank(project, _parent(project))


class TestRemoval:
    def test_git_refusals_are_reported_not_raised(self, project, tmp_path):
        spec_id = variant_spec_id(PARENT, 1)
        variant_dir = project / ".workpilot" / "specs" / spec_id
        variant_dir.mkdir(parents=True)
        # The branch is checked out elsewhere, and a plain folder sits where
        # its worktree goes: git refuses both steps.
        _git(
            project,
            "worktree",
            "add",
            "-q",
            "-b",
            f"workpilot/{spec_id}",
            str(tmp_path / "elsewhere"),
            "main",
        )
        _worktree(project, spec_id).mkdir(parents=True)
        problems = lifecycle._remove_variant(project, variant_dir)
        assert len(problems) == 2 and all(
            p.startswith(f"{spec_id}: ") for p in problems
        )
        assert not variant_dir.exists()


class TestAdopt:
    def test_a_variant_without_worktree_or_a_task_with_a_build(self, project):
        _running(project)
        chosen = variant_spec_id(PARENT, 1)
        _worktree(project, PARENT).mkdir(parents=True)
        with pytest.raises(BestOfNError, match="already has a build"):
            adopt(project, _parent(project), chosen)
        _git(project, "worktree", "remove", "--force", str(_worktree(project, chosen)))
        with pytest.raises(BestOfNError, match="no worktree to adopt"):
            adopt(project, _parent(project), chosen)

    @pytest.mark.parametrize("step", ["move", "-m"])
    def test_a_git_step_that_fails_leaves_the_variant_in_place(
        self, project, monkeypatch, step
    ):
        _running(project)
        chosen = variant_spec_id(PARENT, 1)
        real = lifecycle._git

        def git(root, *args):
            if args[1] == step and args[0] in ("worktree", "branch"):
                return subprocess.CompletedProcess(args, 1, "", "refused by git")
            return real(root, *args)

        monkeypatch.setattr(lifecycle, "_git", git)
        with pytest.raises(BestOfNError, match="refused by git"):
            adopt(project, _parent(project), chosen)
        assert _worktree(project, chosen).is_dir()
        assert not _worktree(project, PARENT).exists()

    def test_what_the_build_wrote_replaces_the_task_copy(self, project, monkeypatch):
        _running(project)
        chosen = variant_spec_id(PARENT, 2)
        variant_dir = project / ".workpilot" / "specs" / chosen
        (variant_dir / "memory").mkdir()
        (variant_dir / "memory" / "notes.md").write_text("new", encoding="utf-8")
        (variant_dir / "logs").mkdir()
        (_parent(project) / "memory").mkdir()
        (_parent(project) / "memory" / "old.md").write_text("old", encoding="utf-8")
        specs = _worktree(project, chosen) / ".workpilot" / "specs"
        (specs / chosen).mkdir(parents=True)
        (specs / PARENT).mkdir()
        (specs / PARENT / "stale.md").write_text("stale", encoding="utf-8")
        # The other variant's spec is already gone, and the history cannot be written.
        other = project / ".workpilot" / "specs" / variant_spec_id(PARENT, 1)
        shutil.rmtree(other)

        def unwritable(*args):
            raise OSError("read-only history")

        monkeypatch.setattr(lifecycle.arbiter_mod, "record_outcome", unwritable)
        state = adopt(project, _parent(project), chosen)
        assert state["phase"] == "adopted"
        assert (_parent(project) / "memory" / "notes.md").is_file()
        assert not (_parent(project) / "memory" / "old.md").exists()
        assert (_parent(project) / "logs").is_dir()
        local = _worktree(project, PARENT) / ".workpilot" / "specs" / PARENT
        assert (
            not (local / "stale.md").exists()
            and (local / "task_metadata.json").is_file()
        )

    def test_a_variant_whose_spec_is_gone_is_still_adopted(self, project):
        _running(project)
        chosen = variant_spec_id(PARENT, 1)
        variant_dir = project / ".workpilot" / "specs" / chosen
        shutil.rmtree(variant_dir)
        state = adopt(project, _parent(project), chosen)
        assert state["adopted"]["specId"] == chosen
        meta = json.loads(
            (_parent(project) / "task_metadata.json").read_text(encoding="utf-8")
        )
        assert meta["model"] == "model-a" and meta["title"] == "Login"
