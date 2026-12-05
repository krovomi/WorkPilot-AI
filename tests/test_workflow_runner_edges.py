"""The skill-phase runner around a session: the sections a prompt gains, the
phases WorkPilot drives itself, and every lookup that must never stop a build
(a report that cannot be written, a marker that cannot be read, a provider
that cannot be resolved). The main paths are in ``test_workflow_runner.py``."""

from __future__ import annotations

import asyncio
import importlib
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace

import pytest
import workflows.runner as runner
from foundation.build_signals import BuildPaused
from workflows.engine import ResolvedPhase
from workflows.spec import Phase


def _ctx(tmp_path: Path, **overrides) -> runner.PhaseContext:
    spec = tmp_path / "spec"
    spec.mkdir(parents=True, exist_ok=True)
    values = {
        "project_dir": tmp_path,
        "spec_dir": spec,
        "model": "claude-sonnet-4-5",
        "repo_root": tmp_path,
        "effort": "high",
    }
    values.update(overrides)
    return runner.PhaseContext(**values)


def _resolved(phase_id="review", impl="workpilot-skills/review-lenses", **phase_kw):
    return ResolvedPhase(Phase(id=phase_id, impl=impl, **phase_kw), dispatch="inline")


def _write_skill(root: Path, name: str, body: str) -> None:
    path = root / ".agents" / "skills" / name / "SKILL.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        f"---\nname: {name}\ndescription: d\n---\n\n{body}\n", encoding="utf-8"
    )


def _fake_session(monkeypatch, seen: dict, *, create_fails: bool = False):
    core_client = importlib.import_module("core.client")
    agent_session = importlib.import_module("agents.session")

    class Client:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

    def create(**kwargs):
        if create_fails:
            raise RuntimeError("no provider configured")
        seen["create"] = kwargs
        return Client()

    async def session(client, message, spec_dir, verbose, phase=None, **_kw):
        seen["prompt"] = message
        return "complete", "Tests: pass", {}

    monkeypatch.setattr(core_client, "create_agent_client", create)
    monkeypatch.setattr(agent_session, "run_agent_session", session)


# -- the prompt ------------------------------------------------------------------------


def _sections(monkeypatch, **values):
    prompts = importlib.import_module("prompts_pkg.prompts")
    for name in (
        "constitution_section",
        "platform_section",
        "docintel_section",
        "uiux_section",
        "dotnet_section",
    ):
        value = values.get(name, "")
        if isinstance(value, Exception):

            def raising(*a, _e=value, **k):
                raise _e

            monkeypatch.setattr(prompts, name, raising)
        else:
            monkeypatch.setattr(prompts, name, lambda *a, _v=value, **k: _v)


def test_a_phase_prompt_carries_the_project_s_own_sections(tmp_path, monkeypatch):
    seen: dict = {}
    _fake_session(monkeypatch, seen)
    _write_skill(tmp_path, "review-lenses", "Read the diff.")
    _sections(
        monkeypatch,
        constitution_section="RULES",
        platform_section="PLATFORM",
        docintel_section="ADRS",
        uiux_section="DESIGN",
        dotnet_section="DOTNET",
    )
    changed = [f"src/file_{n}.py" for n in range(65)]
    resolved = _resolved(description="  Catch what the tests cannot.  ")

    outcome = asyncio.run(
        runner.run_skill_phase(resolved, _ctx(tmp_path, changed_files=changed))
    )

    assert outcome.succeeded is True
    prompt = seen["prompt"]
    assert "FILES CHANGED BY THIS TASK (65):" in prompt
    assert "  - src/file_59.py" in prompt and "src/file_60.py" not in prompt
    assert "  … and 5 more" in prompt
    assert "WHY THIS PHASE EXISTS: Catch what the tests cannot." in prompt
    order = [prompt.index(s) for s in ("RULES", "PLATFORM", "ADRS", "DESIGN", "DOTNET")]
    assert order == sorted(order)


def test_sections_that_cannot_be_read_leave_the_prompt_without_them(
    tmp_path, monkeypatch
):
    seen: dict = {}
    _fake_session(monkeypatch, seen)
    _write_skill(tmp_path, "review-lenses", "Read the diff.")
    broken = OSError("unreadable")
    _sections(
        monkeypatch,
        constitution_section=broken,
        platform_section=broken,
        docintel_section=broken,
        uiux_section=broken,
    )

    outcome = asyncio.run(runner.run_skill_phase(_resolved(), _ctx(tmp_path)))

    assert outcome.succeeded is True
    assert "Read the diff." in seen["prompt"]


def test_a_degraded_dispatch_is_said_in_the_prompt(tmp_path, monkeypatch) -> None:
    seen: dict = {}
    _fake_session(monkeypatch, seen)
    _write_skill(tmp_path, "review-lenses", "Read the diff.")
    _sections(monkeypatch)
    resolved = replace(
        _resolved(),
        dispatch="sequential-reset",
        degraded_from="subagent-per-task",
        reason="this provider has no subagents",
    )

    asyncio.run(runner.run_skill_phase(resolved, _ctx(tmp_path)))

    assert (
        "asked for `subagent-per-task` and was degraded to `sequential-reset` — "
        "this provider has no subagents"
    ) in seen["prompt"]


def test_the_jev_advice_reaches_a_review(tmp_path, monkeypatch) -> None:
    import integrations.jev.adapters as adapters
    import integrations.jev.rubrics as rubrics

    seen: dict = {}
    _fake_session(monkeypatch, seen)
    _write_skill(tmp_path, "review-lenses", "Read the diff.")
    _sections(monkeypatch)

    async def assess(run, kind, pass_id):
        seen["assessed"] = (run, kind, pass_id)
        return "assessment"

    monkeypatch.setattr(adapters, "assess_build", assess)
    monkeypatch.setattr(rubrics, "advice_text", lambda a: f"JEV says: {a}")
    jev_run = object()

    asyncio.run(runner.run_skill_phase(_resolved(), _ctx(tmp_path, jev_run=jev_run)))

    assert seen["assessed"] == (jev_run, "review", "review")
    assert seen["prompt"].endswith("\n\nJEV says: assessment")


def test_a_session_that_cannot_start_is_unknown(tmp_path, monkeypatch) -> None:
    _fake_session(monkeypatch, {}, create_fails=True)
    _write_skill(tmp_path, "review-lenses", "Read the diff.")
    _sections(monkeypatch)

    outcome = asyncio.run(runner.run_skill_phase(_resolved(), _ctx(tmp_path)))

    assert outcome.succeeded is None
    assert outcome.detail == "no provider configured"


def test_a_report_that_cannot_be_written_is_not_claimed(tmp_path, monkeypatch):
    seen: dict = {}
    _fake_session(monkeypatch, seen)
    _write_skill(tmp_path, "review-lenses", "Read the diff.")
    _sections(monkeypatch)
    ctx = _ctx(tmp_path)
    # A file where the report folder should be: it cannot be created.
    (ctx.spec_dir / runner.OUTPUT_DIRNAME).write_text("", encoding="utf-8")

    outcome = asyncio.run(runner.run_skill_phase(_resolved(), ctx))

    assert outcome.succeeded is True
    assert outcome.output_path is None


# -- what never stops a phase ------------------------------------------------------------


def test_an_unknown_lens_is_ignored(tmp_path, caplog) -> None:
    phase = Phase(
        id="review",
        impl="workpilot-skills/review-lenses",
        conditional_lenses=(("no-such-lens", ("*.py",)),),
    )

    assert runner.conditional_lenses(phase, _ctx(tmp_path)) == []
    assert "unknown lens 'no-such-lens' ignored" in caplog.text


def test_a_run_says_whether_anything_ran() -> None:
    empty = runner.PhaseRun()
    unknown = runner.PhaseRun(
        [runner.PhaseOutcome("review", "x/y", "inline", None, "no")]
    )
    ran = runner.PhaseRun([runner.PhaseOutcome("review", "x/y", "inline", True)])

    assert (empty.ran, empty.describe()) == (False, "")
    assert unknown.ran is False
    assert ran.ran is True
    assert ran.describe().startswith("Workflow phases:\n  ✓  review")


def test_a_window_that_closes_before_it_opens_is_empty() -> None:
    from workflows import load_workflow, resolve_profile

    workflow = load_workflow(
        Path(runner.__file__).resolve().parents[3]
        / "workflows"
        / "feature-build"
        / "workflow.yaml"
    )
    profile = resolve_profile(workflow, "high")

    assert runner.phases_between(profile, after="qa", before="planning") == []


def test_every_phase_of_a_window_runs_in_order(tmp_path, monkeypatch) -> None:
    resolved = [_resolved("prd"), _resolved("brainstorm")]
    monkeypatch.setattr(runner, "phases_between", lambda profile, **kw: resolved)

    async def run_one(phase, ctx):
        return runner.PhaseOutcome(phase.phase.id, "x/y", "inline", True)

    monkeypatch.setattr(runner, "run_skill_phase", run_one)
    run = asyncio.run(
        runner.run_skill_phases(object(), _ctx(tmp_path), before="planning")
    )

    assert [o.phase_id for o in run.outcomes] == ["prd", "brainstorm"]


def test_a_window_that_cannot_be_resolved_runs_nothing(tmp_path, caplog) -> None:
    run = asyncio.run(runner.run_skill_phases(object(), _ctx(tmp_path), after="qa"))

    assert run.outcomes == []
    assert "could not select workflow phases" in caplog.text


def test_an_unreadable_skill_file_is_passed_over(tmp_path, monkeypatch) -> None:
    import skills_registry.overlays as overlays

    _write_skill(tmp_path, "review-lenses", "Read the diff.")

    def unreadable(path, provider):
        raise ValueError("frontmatter is not a mapping")

    monkeypatch.setattr(overlays, "resolve_skill_file", unreadable)

    assert runner.find_skill_body(tmp_path, "workpilot-skills", "review-lenses") is None


def test_a_skill_specialised_for_the_provider_says_so(tmp_path, monkeypatch, caplog):
    import logging

    import skills_registry.overlays as overlays

    _write_skill(tmp_path, "review-lenses", "Read the diff.")
    monkeypatch.setattr(
        overlays,
        "resolve_skill_file",
        lambda path, provider: SimpleNamespace(
            body="Read the diff, Codex way.", overlays=["providers/codex.md"], meta={}
        ),
    )

    with caplog.at_level(logging.DEBUG, logger=runner.logger.name):
        found = runner.find_skill_body(
            tmp_path, "workpilot-skills", "review-lenses", "codex"
        )

    assert found is not None and found[0] == "Read the diff, Codex way."
    assert "specialised for codex by providers/codex.md" in caplog.text


def test_a_malformed_requires_block_costs_only_the_runtime_check() -> None:
    assert runner._requires_of({"metadata": "not a mapping"}) == {}


def test_a_report_that_cannot_be_removed_is_left(tmp_path, monkeypatch) -> None:
    ctx = _ctx(tmp_path)
    real_unlink = Path.unlink

    def unlink(self, missing_ok=False):
        if self.name == "review.md":
            raise PermissionError("locked")
        return real_unlink(self, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", unlink)
    runner._discard_output(ctx, "review")


def test_a_phase_badge_that_cannot_be_sent_is_dropped(monkeypatch) -> None:
    import foundation.phase_event as phase_event

    def broken(*a, **k):
        raise OSError("stdout closed")

    monkeypatch.setattr(phase_event, "emit_phase", broken)
    runner._announce("brainstorm")


def test_a_frozen_marker_that_cannot_be_read_means_not_frozen(tmp_path, monkeypatch):
    import workflows.execute as execute

    def broken(spec_dir, phase_id):
        raise OSError("marker unreadable")

    monkeypatch.setattr(execute, "is_frozen", broken)
    assert runner._kept_frozen(_ctx(tmp_path), "runbook") is False


def test_an_unreadable_provider_config_falls_back_to_claude(tmp_path, monkeypatch):
    import core.client as client
    import phase_config

    def broken(*a, **k):
        raise ValueError("task_metadata.json is corrupt")

    monkeypatch.setattr(phase_config, "get_phase_provider", broken)
    monkeypatch.setattr(client, "peek_active_provider", broken)

    assert runner.phase_provider(tmp_path, "qa") == (None, "claude")


def test_an_explicit_phase_provider_is_both_asked_and_used(tmp_path, monkeypatch):
    import phase_config

    monkeypatch.setattr(
        phase_config, "get_phase_provider", lambda spec, phase: "ollama"
    )

    assert runner.phase_provider(tmp_path, "qa") == ("ollama", "ollama")


def test_a_companion_whose_file_cannot_be_read_is_left_out(tmp_path, monkeypatch):
    phase = Phase(
        id="debug",
        impl="hermes/systematic-debugging",
        companions=(("hermes/python-debugpy", "a Python service hangs"),),
    )
    monkeypatch.setattr(
        Path, "is_file", lambda self: (_ for _ in ()).throw(OSError("io"))
    )

    assert runner.companion_lines(phase, tmp_path) == []
    assert runner._locate_skill(tmp_path, "hermes/python-debugpy") is None


def test_a_degraded_coding_plan_says_why() -> None:
    plan = runner.BuiltinPlan(
        planning_runs=False,
        coding_dispatch="sequential-reset",
        effort="low",
        coding_degraded_from="subagent-per-task",
        degradation_reason="no subagents",
    )

    assert plan.describe() == (
        "Workflow: coding dispatch: sequential-reset, degraded from "
        "subagent-per-task (no subagents), planning pruned by effort"
    )


# -- the irreversible gate ---------------------------------------------------------------


def test_a_resume_marker_that_cannot_be_consumed_still_lets_the_phase_start(
    tmp_path, monkeypatch, capsys
):
    spec = tmp_path / "spec"
    marker = (
        spec
        / runner.OUTPUT_DIRNAME
        / runner.IRREVERSIBLE_MARKER.format(phase_id="execute")
    )
    marker.parent.mkdir(parents=True)
    marker.write_text("{}", encoding="utf-8")
    real_unlink = Path.unlink

    def unlink(self, missing_ok=False):
        if self == marker:
            raise PermissionError("locked")
        return real_unlink(self, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", unlink)

    runner.irreversible_gate(spec, "execute")

    assert "execute: resumed by the user" in capsys.readouterr().out


def test_an_irreversible_phase_with_no_procedure_yet_still_pauses(
    tmp_path, monkeypatch, capsys
):
    import workflows.runbook as runbook

    def unreadable(spec_dir):
        raise ValueError("runbook.md has no steps")

    monkeypatch.setattr(runbook, "load_runbook", unreadable)

    with pytest.raises(BuildPaused):
        runner.irreversible_gate(tmp_path / "spec", "execute")

    assert (
        "(no readable procedure yet: runbook.md has no steps)"
        in capsys.readouterr().out
    )


# -- phases WorkPilot drives itself ------------------------------------------------------


@pytest.mark.parametrize(
    ("phase_id", "module", "function"),
    [
        ("verify", "verify.phase", "run_verify_phase"),
        ("verify-replay", "verify.replay", "run_replay_phase"),
        ("execute", "workflows.execute", "run_execute_phase"),
        (
            "spec-by-example",
            "workflows.spec_by_example_phase",
            "run_spec_by_example_phase",
        ),
        ("cross-review", "workflows.cross_review_phase", "run_cross_review_phase"),
        (
            "architecture-map",
            "workflows.architecture_map_phase",
            "run_architecture_map_phase",
        ),
    ],
)
def test_each_driven_phase_is_handed_to_its_own_executor(
    tmp_path, monkeypatch, phase_id, module, function
):
    target = importlib.import_module(module)
    handed = []

    async def executor(resolved, ctx):
        handed.append(resolved.phase.id)
        return runner.PhaseOutcome(resolved.phase.id, "x/y", "inline", True)

    monkeypatch.setattr(target, function, executor)
    outcome = asyncio.run(
        runner.run_skill_phase(
            _resolved(phase_id, "workpilot-skills/x"), _ctx(tmp_path)
        )
    )

    assert handed == [phase_id]
    assert outcome.succeeded is True


def _preflight(monkeypatch, **fields):
    import uiux.preflight as preflight

    values = {
        "status": "ready",
        "relevance": SimpleNamespace(reason="touches src/ui"),
        "source": None,
        "master_path": None,
        "master_written": False,
        "guide": None,
        "reasons": [],
    }
    values.update(fields)
    monkeypatch.setattr(
        preflight, "run_preflight", lambda *a, **k: SimpleNamespace(**values)
    )


def _design(tmp_path):
    resolved = _resolved("ui-design-system", "workpilot-skills/ui-ux-pro-max")
    return asyncio.run(runner.run_skill_phase(resolved, _ctx(tmp_path)))


@pytest.mark.parametrize(
    ("fields", "succeeded", "detail"),
    [
        (
            {"status": "skipped", "relevance": SimpleNamespace(reason="no UI file")},
            True,
            "not a UI task (no UI file)",
        ),
        (
            {"status": "not-installed", "reasons": ["python3 not found"]},
            None,
            "python3 not found",
        ),
        ({"status": "failed"}, None, "failed"),
        (
            {"source": "project", "master_path": "design-system/app/MASTER.md"},
            True,
            "project's design-system/app/MASTER.md",
        ),
        (
            {
                "master_written": True,
                "master_path": "design-system/app/MASTER.md",
                "guide": "react",
            },
            True,
            "generated -> design-system/app/MASTER.md, react guidelines",
        ),
        (
            {"status": "withheld"},
            True,
            "generated, MASTER.md withheld by injection_guard",
        ),
    ],
)
def test_the_design_system_phase_reports_what_it_settled(
    tmp_path, monkeypatch, fields, succeeded, detail
):
    _preflight(monkeypatch, **fields)

    outcome = _design(tmp_path)

    assert (outcome.succeeded, outcome.detail) == (succeeded, detail)


def test_a_design_system_written_is_handed_on(tmp_path, monkeypatch) -> None:
    _preflight(monkeypatch)
    written = tmp_path / "spec" / "uiux" / "design-system.md"
    written.parent.mkdir(parents=True)
    written.write_text("# Design system\n", encoding="utf-8")

    assert _design(tmp_path).output_path == written


def test_a_preflight_that_breaks_is_unknown(tmp_path, monkeypatch) -> None:
    import uiux.preflight as preflight

    def broken(*a, **k):
        raise RuntimeError("engine crashed")

    monkeypatch.setattr(preflight, "run_preflight", broken)

    outcome = _design(tmp_path)

    assert (outcome.succeeded, outcome.detail) == (None, "engine crashed")
