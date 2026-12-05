"""What the workflow engine says when its input is not what it expects.

A workflow file that cannot be read, a phase written as a list, a gate that
hangs, a procedure with no step, a skill that is not on disk: each is refused
or reported in a sentence, and none of them stops a build by raising
somewhere unexpected.
"""

from __future__ import annotations

import asyncio
import subprocess
import sys
from pathlib import Path

import pytest
from workflows.engine import ProjectCheck, _why_unresolved
from workflows.execute import execute_runbook
from workflows.gates import GateVerdict, _count_findings, _execute
from workflows.spec_by_example_phase import changed_paths

from tests.test_workflows_run_execute import PROCEDURE
from workflows import WorkflowError, gates, load_workflow, resolve_profile, runbook

REPO_ROOT = Path(__file__).resolve().parent.parent
WORKFLOW_PATH = REPO_ROOT / "workflows" / "feature-build" / "workflow.yaml"


def _write(tmp_path: Path, body: str) -> Path:
    path = tmp_path / "workflow.yaml"
    path.write_text(body, encoding="utf-8")
    return path


# --------------------------------------------------------------------------- #
# The workflow file
# --------------------------------------------------------------------------- #


class TestTheWorkflowFile:
    def test_a_missing_file_is_named(self, tmp_path: Path) -> None:
        with pytest.raises(WorkflowError, match="no workflow at"):
            load_workflow(tmp_path / "absent.yaml")

    def test_invalid_yaml_is_refused(self, tmp_path: Path) -> None:
        with pytest.raises(WorkflowError, match="invalid YAML"):
            load_workflow(_write(tmp_path, "name: [unclosed\n"))

    def test_a_top_level_list_is_refused(self, tmp_path: Path) -> None:
        with pytest.raises(WorkflowError, match="mapping at the top level"):
            load_workflow(_write(tmp_path, "- one\n- two\n"))

    def test_a_phase_written_as_a_string_is_refused(self, tmp_path: Path) -> None:
        with pytest.raises(WorkflowError, match=r"phase #0: expected a mapping"):
            load_workflow(_write(tmp_path, "name: x\nphases:\n  - just-a-name\n"))

    def test_a_when_that_is_not_a_string_is_refused(self, tmp_path: Path) -> None:
        body = (
            "name: x\nphases:\n"
            "  - id: build\n    impl: workpilot/coding\n    when: [a, b]\n"
        )
        with pytest.raises(WorkflowError, match="'when' must be a string"):
            load_workflow(_write(tmp_path, body))

    def test_lenses_that_are_not_a_mapping_are_refused(self, tmp_path: Path) -> None:
        body = (
            "name: x\nphases:\n"
            "  - id: build\n    impl: workpilot/coding\n    lenses: [security]\n"
        )
        with pytest.raises(WorkflowError, match="'lenses' must be a mapping"):
            load_workflow(_write(tmp_path, body))


# --------------------------------------------------------------------------- #
# Deterministic gates
# --------------------------------------------------------------------------- #


class TestGateVerdicts:
    def test_each_verdict_reads_as_one_line(self) -> None:
        unknown = GateVerdict("lint", "ruff", None, detail="ruff is not installed")
        clean = GateVerdict("lint", "ruff", True)
        dirty = GateVerdict("lint", "ruff", False, findings=3)

        assert "could not run (ruff is not installed)" in unknown.describe()
        assert "clean (ruff)" in clean.describe()
        assert "3 finding(s) (ruff)" in dirty.describe()

    def test_findings_are_counted_from_a_list_or_a_number(self) -> None:
        assert _count_findings('[{"rule": "a"}, {"rule": "b"}]') == 2
        assert _count_findings('{"errors": 4}') == 4
        assert _count_findings('{"other": "shape"}') == 0
        assert _count_findings('"just text"') == 0

    def test_a_gate_that_outlives_its_timeout_is_unknown(self, tmp_path: Path) -> None:
        verdict = _execute(
            "lint",
            "slow",
            [sys.executable, "-c", "import time; time.sleep(5)"],
            tmp_path,
            1,
        )
        assert verdict.clean is None
        assert "timed out" in verdict.detail

    def test_a_gate_that_cannot_start_is_unknown(self, tmp_path: Path, monkeypatch):
        def refuse(*_a, **_kw):
            raise PermissionError("not executable")

        monkeypatch.setattr(gates.subprocess, "run", refuse)
        verdict = _execute("lint", "ruff", ["ruff"], tmp_path, 5)
        assert verdict.clean is None
        assert verdict.detail == "not executable"


# --------------------------------------------------------------------------- #
# Procedures
# --------------------------------------------------------------------------- #


class TestRunbook:
    def test_irreversible_steps_are_listed(self) -> None:
        parsed = runbook.parse_runbook(PROCEDURE)
        assert [s.number for s in parsed.irreversible_steps] == [2]

    def test_a_text_without_steps_may_not_start(self) -> None:
        parsed = runbook.parse_runbook("Free prose, no section at all.\n")
        assert parsed.steps == ()
        assert parsed.operation == ""
        assert "the procedure declares no step" in parsed.blockers()

    def test_a_resumed_run_skips_the_steps_already_done(self, tmp_path: Path):
        project = tmp_path / "project"
        project.mkdir()
        spec = tmp_path / "spec"
        (spec / "workflow").mkdir(parents=True)
        text = PROCEDURE.replace(
            "vérifier par : `test -f marker.txt`", "vérifier par : `test -f go.txt`"
        )
        parsed = runbook.parse_runbook(text)

        def play():
            return asyncio.run(
                execute_runbook(parsed, spec_dir=spec, project_dir=project)
            )

        first = play()
        assert first.status == "failed" and first.next_step == 2
        (project / "go.txt").write_text("", encoding="utf-8")
        second = play()

        assert second.status == "done", second.detail
        # Step 1 ran once: the second pass started at step 2.
        assert [s.number for s in second.steps] == [1, 2, 2, 3]


# --------------------------------------------------------------------------- #
# Resolving a profile
# --------------------------------------------------------------------------- #


class TestResolution:
    def test_a_skill_with_no_body_on_disk_is_unresolved(self, tmp_path: Path):
        why = _why_unresolved(
            "bmad/architect",
            "architecture",
            {"bmad": {"architect"}},
            frozenset(),
            project=ProjectCheck(repo_root=tmp_path, project_dir=tmp_path),
        )
        assert why == "no SKILL.md for bmad/architect"

    def test_a_capability_lookup_that_fails_keeps_subagents(self, monkeypatch):
        import skills_registry.providers as providers

        def broken(_provider):
            raise RuntimeError("capability matrix unreadable")

        monkeypatch.setattr(providers, "get_provider_capabilities", broken)
        profile = resolve_profile(
            load_workflow(WORKFLOW_PATH),
            "medium",
            provider="opencode",
            changed_files=[],
        )
        coding = next(r for r in profile.run if r.id == "coding")
        # The lookup must not block a build: the declared dispatch stands.
        assert coding.dispatch == "subagent-per-task"
        assert coding.degraded_from is None


# --------------------------------------------------------------------------- #
# What a spec-by-example session changed
# --------------------------------------------------------------------------- #


def _git(cwd: Path, *args: str) -> None:
    subprocess.run(
        ["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", *args],
        cwd=cwd,
        check=True,
        capture_output=True,
    )


def test_a_renamed_file_counts_once_under_its_new_name(tmp_path: Path) -> None:
    _git(tmp_path, "init", "-q")
    (tmp_path / "old.feature").write_text("Feature: x\n", encoding="utf-8")
    _git(tmp_path, "add", "old.feature")
    _git(tmp_path, "commit", "-q", "-m", "init")
    _git(tmp_path, "mv", "old.feature", "new.feature")
    (tmp_path / "other.feature").write_text("Feature: y\n", encoding="utf-8")

    changed = changed_paths(tmp_path)

    assert changed is not None
    assert sorted(changed) == ["new.feature", "other.feature"]
    assert all(len(h) == 40 for h in changed.values())
