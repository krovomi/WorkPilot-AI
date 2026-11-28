"""A skill phase's prompt on a platform project, and an output that cannot be removed."""

from __future__ import annotations

from pathlib import Path

from workflows.runner import OUTPUT_DIRNAME, PhaseContext

from workflows import load_workflow, resolve_profile, runner

REPO_ROOT = Path(__file__).resolve().parent.parent
WORKFLOW_PATH = REPO_ROOT / "workflows" / "feature-build" / "workflow.yaml"


def _ctx(tmp_path: Path) -> PhaseContext:
    spec = tmp_path / "spec"
    spec.mkdir()
    return PhaseContext(
        project_dir=tmp_path, spec_dir=spec, model="m", repo_root=REPO_ROOT
    )


def test_the_platform_section_follows_the_phase_context(tmp_path: Path, monkeypatch):
    profile = resolve_profile(load_workflow(WORKFLOW_PATH), "high")
    [analyze] = [r for r in profile.run if r.id == "analyze"]
    seen: list[str] = []

    def platform(project_dir, spec_dir, phase_id):
        seen.append(phase_id)
        return "## WinDev project\nNo agent writes a window."

    monkeypatch.setattr(runner, "_platform", platform)

    prompt = runner._build_prompt(analyze, "Check the plan.", _ctx(tmp_path))

    assert seen == ["analyze"]
    assert "---\n\n## WinDev project\nNo agent writes a window." in prompt
    assert prompt.index("## WinDev project") < prompt.index("## Procedure")


def test_an_output_that_cannot_be_removed_is_left_quietly(tmp_path: Path):
    ctx = _ctx(tmp_path)
    blocking = ctx.spec_dir / OUTPUT_DIRNAME / "review.md"
    blocking.mkdir(parents=True)  # a folder where the report would be

    runner._discard_output(ctx, "review")

    assert blocking.is_dir()
