"""The RUN executor when a step does not go to plan: a check that fails or is
refused, a final check that does not hold, a step that never answers or never
starts, an unreadable state or marker, and what the `execute` phase reports
for each. The main paths are in ``test_workflows_run_execute.py``.

Every command is the running Python, so the steps behave the same on every OS.
"""

from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path

import pytest
import workflows.execute as execute
from workflows.engine import ResolvedPhase
from workflows.runbook import load_runbook
from workflows.spec import Phase

PY = f'"{sys.executable}"'
OK = f'{PY} -c "print(1)"'
FAIL = f'{PY} -c "import sys; sys.exit(3)"'


def _procedure(
    *, step_check: str = OK, final: str = OK, environment="arbre de travail seulement"
):
    return f"""## Opération

Préparer le cache — résultat attendu : un cache prêt.
Environnement : {environment}

## Préconditions

- aucune

## Étapes

### 1. Préparer
Commande : `{OK}`
Effet attendu : le cache est prêt — vérifier par : `{step_check}`
Réversible : oui

## Vérification finale

État attendu : cache prêt — commande : `{final}` — échec si : absent

## Retour arrière

rien à défaire

## Paramètres à fournir

"""


@pytest.fixture
def project(tmp_path: Path) -> Path:
    p = tmp_path / "project"
    p.mkdir()
    return p


@pytest.fixture
def spec(tmp_path: Path) -> Path:
    s = tmp_path / "spec"
    (s / "workflow").mkdir(parents=True)
    return s


@pytest.fixture
def gate(monkeypatch):
    """The allowlist, answered by the test: refuse the commands it names."""
    import security.hooks as hooks

    refused: set[str] = set()

    async def command_refusal(command, project_dir):
        return "not in the allowlist" if command in refused else None

    monkeypatch.setattr(hooks, "command_refusal", command_refusal)
    return refused


def _write(spec: Path, text: str) -> None:
    (spec / "workflow" / "procedure.md").write_text(text, encoding="utf-8")


def _play(spec: Path, project: Path):
    return asyncio.run(
        execute.execute_runbook(load_runbook(spec), spec_dir=spec, project_dir=project)
    )


# -- checks ------------------------------------------------------------------------------


def test_a_step_whose_check_fails_stops_the_run(spec, project, gate) -> None:
    _write(spec, _procedure(step_check=FAIL))

    state = _play(spec, project)

    assert state.status == "failed"
    assert state.detail == (
        "step 1 (Préparer) check-failed: the expected effect was not observed"
    )


def test_a_step_whose_check_is_refused_is_refused(spec, project, gate) -> None:
    gate.add(FAIL)
    _write(spec, _procedure(step_check=FAIL))

    state = _play(spec, project)

    assert state.status == "refused"
    assert "not in the allowlist" in state.detail


def test_a_final_check_that_does_not_hold_fails_the_run(spec, project, gate) -> None:
    _write(spec, _procedure(final=FAIL))

    state = _play(spec, project)

    assert state.status == "failed"
    assert state.detail == (
        "final check check-failed: the expected state was not reached"
    )


def test_a_refused_final_check_fails_the_run(spec, project, gate) -> None:
    gate.add(FAIL)
    _write(spec, _procedure(final=FAIL))

    state = _play(spec, project)

    assert state.status == "failed"
    assert state.detail == "final check refused: not in the allowlist"


def _declare(project: Path, health: str) -> None:
    (project / ".workpilot").mkdir()
    (project / ".workpilot" / "environments.toml").write_text(
        f"[environments.staging]\nhealth = [{json.dumps(health)}]\n", encoding="utf-8"
    )


def test_a_refused_health_check_plays_nothing(spec, project, gate) -> None:
    gate.add(FAIL)
    _declare(project, FAIL)
    _write(spec, _procedure(environment="staging"))

    state = _play(spec, project)

    assert state.status == "failed"
    assert state.detail == "health check 1 refused: not in the allowlist"
    assert state.steps == []


# -- a step that does not run ------------------------------------------------------------


def test_a_step_that_never_answers_is_killed(spec, project, gate, monkeypatch):
    monkeypatch.setattr(execute, "STEP_TIMEOUT_S", 0.2)
    slow = f'{PY} -c "import time; time.sleep(30)"'
    _write(spec, _procedure().replace(f"Commande : `{OK}`", f"Commande : `{slow}`"))

    state = _play(spec, project)

    assert state.status == "failed"
    assert "the step was killed" in state.detail


def test_a_step_that_cannot_start_says_why(spec, project, gate, monkeypatch) -> None:
    async def cannot_start(*args, **kwargs):
        raise OSError("no shell on this machine")

    monkeypatch.setattr(execute.asyncio, "create_subprocess_shell", cannot_start)
    _write(spec, _procedure())

    state = _play(spec, project)

    assert state.status == "failed"
    assert "could not start: no shell on this machine" in state.detail


# -- what is read back -------------------------------------------------------------------


def test_an_unreadable_run_state_starts_over(spec, caplog) -> None:
    (spec / "workflow" / execute.STATE_FILE).write_text("{", encoding="utf-8")

    assert execute._read_state(spec) is None
    assert "unreadable run state" in caplog.text


@pytest.mark.parametrize("marker", ["{", json.dumps({"phase": "other"})])
def test_a_marker_unreadable_or_for_another_phase_freezes_nothing(spec, marker):
    (spec / "workflow" / execute.FROZEN_FILE).write_text(marker, encoding="utf-8")
    (spec / "workflow" / "procedure.md").write_text("text", encoding="utf-8")

    assert execute.is_frozen(spec, "procedure") is False


def test_a_long_output_is_paged(monkeypatch) -> None:
    import foundation.paging as paging

    long = "x" * (execute.OUTPUT_CHARS + 10)
    monkeypatch.setattr(paging, "spill_excerpt", lambda text, **kw: "excerpt")
    assert execute._page(long) == "excerpt"

    def broken(text, **kw):
        raise OSError("no temp dir")

    monkeypatch.setattr(paging, "spill_excerpt", broken)
    assert execute._page(long) == "x" * execute.OUTPUT_CHARS + "\n… (cut)"


# -- the phase ---------------------------------------------------------------------------


def _phase(spec: Path, project: Path):
    from workflows.runner import PhaseContext

    resolved = ResolvedPhase(
        Phase(id="execute", impl="workpilot-skills/execute"), "inline"
    )
    ctx = PhaseContext(project_dir=project, spec_dir=spec, model="m", repo_root=project)
    return asyncio.run(execute.run_execute_phase(resolved, ctx))


def test_the_phase_reports_a_played_procedure_with_its_journal(spec, project, gate):
    _write(spec, _procedure())

    outcome = _phase(spec, project)

    assert outcome.succeeded is True
    assert outcome.detail == f"1 step(s) played → {execute.JOURNAL_FILE}"
    assert outcome.output_path == spec / "workflow" / execute.JOURNAL_FILE


def test_the_phase_reports_a_failed_procedure(spec, project, gate) -> None:
    _write(spec, _procedure(final=FAIL))

    outcome = _phase(spec, project)

    assert outcome.succeeded is False
    assert outcome.output_path == spec / "workflow" / execute.JOURNAL_FILE


def test_the_phase_cannot_run_a_blocked_procedure(spec, project, gate) -> None:
    _write(spec, _procedure(environment="production"))

    outcome = _phase(spec, project)

    assert outcome.succeeded is None
    assert "production" in outcome.detail


def test_the_phase_cannot_run_without_a_procedure(spec, project) -> None:
    outcome = _phase(spec, project)

    assert outcome.succeeded is None
    assert outcome.detail


class _Process:
    pid = 4242

    def __init__(self):
        self.waited = False

    async def wait(self):
        self.waited = True
        return -9


def test_on_windows_the_step_s_whole_tree_is_killed(monkeypatch) -> None:
    import foundation.platform as platform

    started = []

    async def create_subprocess_exec(*argv, **kwargs):
        started.append(argv)
        return _Process()

    monkeypatch.setattr(platform, "is_windows", lambda: True)
    monkeypatch.setattr(
        execute.asyncio, "create_subprocess_exec", create_subprocess_exec
    )
    process = _Process()

    asyncio.run(execute._stop(process))

    assert started == [("taskkill", "/PID", "4242", "/T", "/F")]
    assert process.waited


def test_a_step_already_gone_is_only_reaped(monkeypatch) -> None:
    import signal

    import foundation.platform as platform

    def gone(pid, sig):
        raise ProcessLookupError(pid)

    monkeypatch.setattr(platform, "is_windows", lambda: False)
    monkeypatch.setattr(signal, "SIGKILL", 9, raising=False)
    monkeypatch.setattr(execute.os, "killpg", gone, raising=False)
    process = _Process()

    asyncio.run(execute._stop(process))

    assert process.waited
