"""The workflow engine's small modules when what they read is missing or
broken: the profile API, the environments file, the phase handoff, the task
facts, the kind registry and the hard-gate record. Each one reports or falls
back; none stops a build."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest
import workflows.api as api
import workflows.handoff as handoff
import workflows.hard_gates as hard_gates
from workflows.environments import EnvironmentsError, load_environments
from workflows.registry import workflow_for, workflow_for_spec
from workflows.task_facts import task_facts

# -- the profile API ---------------------------------------------------------------------


def test_a_workflow_name_that_leaves_the_folder_is_refused() -> None:
    with pytest.raises(api._BadRequest):
        api._workflow_path("../../etc")


def test_unreadable_packs_mean_no_inventory_and_no_missing_phase(monkeypatch):
    import skills_registry.packs as packs

    def broken(root):
        raise OSError("skills/ unreadable")

    monkeypatch.setattr(packs, "load_packs", broken)

    assert api._inventory() is None
    assert api._missing_impls(object(), object()) == []


def test_a_check_of_the_implementations_that_breaks_reports_none(monkeypatch):
    import workflows.engine as engine

    def broken(*a, **k):
        raise ValueError("bad pack manifest")

    monkeypatch.setattr(api, "_inventory", lambda: ({"x"}, {}))
    monkeypatch.setattr(engine, "validate_impls", broken)

    assert api._missing_impls(object(), object()) == []


def test_a_profile_that_cannot_be_resolved_is_a_generic_error(tmp_path, monkeypatch):
    import phase_config

    def broken(*a, **k):
        raise RuntimeError(f"cannot read {tmp_path}/task_metadata.json")

    monkeypatch.setattr(api, "resolve_spec_dir", lambda *a: tmp_path)
    monkeypatch.setattr(phase_config, "get_phase_thinking", broken)

    answer = api.workflow_profile(
        spec_dir=str(tmp_path),
        project_dir=None,
        spec_id=None,
        effort=None,
        provider=None,
        workflow="feature-build",
        include_levels=False,
    )

    # The caller never sees a path or the exception's text.
    assert answer == {"success": False, "error": "An internal error has occurred."}


# -- environments ------------------------------------------------------------------------


def _declare(project: Path, body: str) -> None:
    (project / ".workpilot").mkdir(exist_ok=True)
    (project / ".workpilot" / "environments.toml").write_text(body, encoding="utf-8")


@pytest.mark.parametrize(
    ("body", "said"),
    [
        ("[environments\n", "environments.toml"),
        ('environments = "staging"\n', "expected an [environments.<name>] table"),
        ('[environments]\nstaging = "x"\n', "environments.staging must be a table"),
        ("[environments.staging]\nhealth = [1]\n", "health must be a list of strings"),
    ],
)
def test_a_malformed_environments_file_is_refused(tmp_path, body, said) -> None:
    _declare(tmp_path, body)

    with pytest.raises(EnvironmentsError) as refused:
        load_environments(tmp_path)

    assert said in str(refused.value)


# -- the handoff -------------------------------------------------------------------------


def _report(phase_id: str, text: str) -> SimpleNamespace:
    return SimpleNamespace(
        phase_id=phase_id,
        written="12:00",
        withheld=False,
        path=f"workflow/{phase_id}.md",
        text=text,
    )


def test_reports_past_the_budget_are_named_not_inlined(tmp_path, monkeypatch):
    monkeypatch.setattr(handoff, "TOTAL_CHARS", 20)
    monkeypatch.setattr(
        handoff,
        "reports_for",
        lambda *a, **k: [_report("review", "x" * 50), _report("analyze", "y" * 50)],
    )

    section = handoff.handoff_section(tmp_path, "qa_reviewer")

    assert "Truncated — the full report is `workflow/review.md`." in section
    assert (
        "### `analyze` (written 12:00) — not inlined, full report: `workflow/analyze.md`"
        in section
    )


def test_a_cleaner_or_scanner_that_breaks_changes_nothing(monkeypatch) -> None:
    import docintel.files as files

    def broken(*a):
        raise RuntimeError("scanner unavailable")

    monkeypatch.setattr(files, "clean", broken)
    monkeypatch.setattr(files, "threat", broken)

    assert handoff._clean("report") == "report"
    assert handoff._threat("report", "review.md") == "safe"


# -- task facts and the kind registry ----------------------------------------------------


def test_unreadable_task_metadata_gives_the_default_workflow(tmp_path, monkeypatch):
    import tasks.metadata as metadata

    def broken(spec_dir):
        raise ValueError("task_metadata.json is corrupt")

    monkeypatch.setattr(metadata, "read_task_metadata", broken)

    assert workflow_for_spec(tmp_path) == workflow_for(None)
    assert "kind" not in task_facts(tmp_path)


# -- the hard-gate record ----------------------------------------------------------------


def test_a_gate_record_that_cannot_be_written_is_only_logged(tmp_path) -> None:
    hard_gates.write_gate_record(tmp_path / "gone", hard_gates.HardGateReport())

    assert not (tmp_path / "gone").exists()
