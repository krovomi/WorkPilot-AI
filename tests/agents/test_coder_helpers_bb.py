"""The coder's helpers around a session: signal files that cannot be removed,
markers that cannot be written, events that cannot be sent, and the sections
each prompt gains. The loop itself is in test_coder_loop_branches.py."""

from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace

import agents.coder as coder
import pytest
from task_logger import LogPhase


def _unlink_refused_for(monkeypatch, *names: str) -> list[str]:
    refused: list[str] = []
    real_unlink = Path.unlink

    def unlink(self, missing_ok=False):
        if self.name in names:
            refused.append(self.name)
            raise PermissionError(f"{self.name} is locked")
        return real_unlink(self, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", unlink)
    return refused


# --- resume and pause files ------------------------------------------------------


def test_a_resume_in_the_main_spec_counts_even_if_it_stays(tmp_path, monkeypatch):
    main = tmp_path / "main"
    main.mkdir()
    (main / "RESUME").write_text("", encoding="utf-8")
    refused = _unlink_refused_for(monkeypatch, "RESUME")
    assert coder._check_and_clear_resume_file(
        tmp_path / "RESUME", tmp_path / "PAUSE", main / "RESUME"
    )
    assert "RESUME" in refused


def test_a_resume_found_counts_even_if_the_pause_stays(tmp_path, monkeypatch):
    (tmp_path / "RESUME").write_text("", encoding="utf-8")
    (tmp_path / "PAUSE").write_text("", encoding="utf-8")
    _unlink_refused_for(monkeypatch, "PAUSE")
    assert coder._check_and_clear_resume_file(tmp_path / "RESUME", tmp_path / "PAUSE")
    assert (tmp_path / "PAUSE").exists()


def test_a_rate_limit_wait_ends_even_if_its_pause_file_stays(tmp_path, monkeypatch):
    pause = tmp_path / coder.RATE_LIMIT_PAUSE_FILE
    pause.write_text("", encoding="utf-8")
    _unlink_refused_for(monkeypatch, pause.name)
    assert asyncio.run(coder.wait_for_rate_limit_reset(tmp_path, 0)) is False
    assert pause.exists()


def test_an_auth_wait_ends_when_the_pause_file_is_gone(tmp_path, monkeypatch):
    (tmp_path / coder.RESUME_FILE).write_text("", encoding="utf-8")
    _unlink_refused_for(monkeypatch, coder.RESUME_FILE)
    asyncio.run(coder.wait_for_auth_resume(tmp_path))


def test_an_auth_wait_gives_up_after_its_limit(tmp_path, monkeypatch, capsys):
    pause = tmp_path / coder.AUTH_FAILURE_PAUSE_FILE
    pause.write_text("", encoding="utf-8")
    monkeypatch.setattr(coder, "AUTH_RESUME_MAX_WAIT_SECONDS", 0)
    _unlink_refused_for(monkeypatch, pause.name)
    asyncio.run(coder.wait_for_auth_resume(tmp_path))
    assert "Authentication wait timeout reached" in capsys.readouterr().out
    assert pause.exists()


# --- markers ----------------------------------------------------------------------------


def test_a_stray_plan_that_cannot_be_removed_is_left(tmp_path, monkeypatch) -> None:
    spec = tmp_path / ".workpilot" / "specs" / "001"
    spec.mkdir(parents=True)
    (tmp_path / "implementation_plan.json").write_text("{", encoding="utf-8")
    _unlink_refused_for(monkeypatch, "implementation_plan.json")
    assert coder._cleanup_stray_root_plan(tmp_path, spec) is None
    assert (tmp_path / "implementation_plan.json").exists()


def test_the_planning_failure_count_survives_an_unwritable_marker(tmp_path) -> None:
    missing = tmp_path / "no-such-spec"
    assert coder._bump_planning_failures(missing) == 1
    assert coder._read_planning_failures(missing) == 0


# --- events and sections --------------------------------------------------------------------


def _broken_emitter(monkeypatch):
    def broken(spec_dir):
        raise OSError("events.jsonl is read-only")

    monkeypatch.setattr(coder.TaskEventEmitter, "from_spec_dir", staticmethod(broken))


def test_a_phase_failure_that_cannot_be_sent_is_dropped(tmp_path, monkeypatch) -> None:
    _broken_emitter(monkeypatch)
    coder._emit_phase_failure(tmp_path, "coding", "boom", subtask_id="1.1")


def test_unreadable_library_docs_give_no_section(tmp_path, monkeypatch) -> None:
    import libdocs

    def broken(spec_dir):
        raise ValueError("docs_context.json is corrupt")

    monkeypatch.setattr(libdocs, "load_result", broken)
    assert coder._docs_section(tmp_path) == ""


# --- end of the build -------------------------------------------------------------------


class _Status:
    def __init__(self):
        self.states = []

    def update(self, **kwargs):
        self.states.append(kwargs.get("state"))


class _Logger:
    def __init__(self):
        self.ended = []

    def end_phase(self, phase, success, message):
        self.ended.append((phase, success))


def _scope(tmp_path, **overrides):
    values = {
        "project_dir": tmp_path,
        "spec_dir": tmp_path,
        "source_spec_dir": None,
        "status_manager": _Status(),
        "task_logger": _Logger(),
        "log_phase": LogPhase.CODING,
        "phase": "coding",
        "model": "m",
        "is_planning": False,
        "subtask_id": "1.1",
        "recovery_manager": SimpleNamespace(get_attempt_count=lambda sid: 2),
        "client": None,
    }
    values.update(overrides)
    return coder._SessionScope(**values)


def test_a_finished_build_tells_linear_and_the_learning_loop(
    tmp_path, monkeypatch, capsys
) -> None:
    import learning_loop.service as service

    _broken_emitter(monkeypatch)
    notified = []

    async def build_complete(spec_dir):
        notified.append(spec_dir)

    class Service:
        def __init__(self, project_dir):
            pass

        async def run_post_build_analysis(self, spec_dir):
            return SimpleNamespace(patterns_found=["a", "b"])

    monkeypatch.setattr(coder, "linear_build_complete", build_complete)
    monkeypatch.setattr(service, "LearningLoopService", Service)
    scope = _scope(tmp_path)
    asyncio.run(coder._on_build_complete(scope, SimpleNamespace(task_id="LIN-1")))
    out = capsys.readouterr().out
    assert notified == [tmp_path]
    assert "Linear notified: build complete" in out
    assert "Learning loop: 2 pattern(s) extracted" in out
    assert scope.task_logger.ended == [(LogPhase.CODING, True)]


def test_a_failing_learning_loop_does_not_stop_the_build(tmp_path, monkeypatch) -> None:
    import learning_loop.service as service

    class Service:
        def __init__(self, project_dir):
            raise RuntimeError("no patterns store")

    monkeypatch.setattr(service, "LearningLoopService", Service)
    scope = _scope(tmp_path, task_logger=None)
    asyncio.run(coder._on_build_complete(scope, None))
    assert scope.status_manager.states[-1] == coder.BuildState.COMPLETE


def test_the_next_subtask_warns_of_its_earlier_attempts(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(coder, "AUTO_CONTINUE_DELAY_SECONDS", 0)
    monkeypatch.setattr(coder, "print_progress_summary", lambda spec_dir: None)
    monkeypatch.setattr(
        coder, "get_next_subtask", lambda spec_dir: {"id": "1.2", "description": "Next"}
    )
    asyncio.run(coder._on_session_continue(_scope(tmp_path)))
    assert "WARNING: 2 previous attempt(s)" in capsys.readouterr().out


# --- prompts ------------------------------------------------------------------------------


async def _text(text):
    return text


@pytest.fixture
def sections(monkeypatch):
    names = {
        "constitution_section": "RULES",
        "docintel_section": "ADRS",
        "workflow_reports_section": "REPORTS",
        "platform_section": "PLATFORM",
        "dotnet_section": "DOTNET",
        "_docs_section": "DOCS",
        "uiux_section": "DESIGN",
        "interrupted_subtask_directive": "",
    }
    for name, value in names.items():
        monkeypatch.setattr(coder, name, lambda *a, _v=value, **k: _v)
    monkeypatch.setattr(coder, "get_memory_context", lambda *a, **k: _text("MEMORY"))
    return monkeypatch


def test_the_planner_gets_every_section_the_project_has(tmp_path, sections, capsys):
    import integrations.jev.rubrics as rubrics

    sections.setattr(coder, "generate_planner_prompt", lambda spec, project: "PLAN")
    sections.setattr(rubrics, "advice_text", lambda classification: "JEV ADVICE")
    prompt = asyncio.run(
        coder._planning_prompt(
            tmp_path,
            tmp_path,
            jev_classification=object(),
            workflow_plan=None,
            effort_preamble=None,
            workflow_repo_root=tmp_path,
            planning_retry_context=None,
        )
    )
    assert prompt.split("\n\n") == [
        "PLAN",
        "JEV ADVICE",
        "MEMORY",
        "DOCS",
        "RULES",
        "ADRS",
        "REPORTS",
        "PLATFORM",
        "DOTNET",
    ]
    out = capsys.readouterr().out
    for line in (
        "Project memory loaded for planner",
        "Library documentation available to planner",
        "spec-kit constitution applied to planning",
        "ADRs and task attachments applied to planning",
        "Earlier phase reports handed to the planner",
        ".NET 11 migration procedure applied to planning",
    ):
        assert line in out


def test_a_subtask_gets_memory_docs_and_design(tmp_path, sections, capsys) -> None:
    sections.setattr(coder, "_coding_task_segments", lambda *a: [])
    sections.setattr(coder, "load_implementation_plan", lambda spec: None)
    sections.setattr(coder, "generate_subtask_prompt", lambda **kw: "SUBTASK")
    sections.setattr(
        coder, "should_inline_file_context", lambda provider, budget: False
    )
    prompt = asyncio.run(
        coder._coding_prompt(
            tmp_path,
            tmp_path,
            {"id": "1.1", "description": "Add a total"},
            subtask_id="1.1",
            attempt_count=0,
            recovery_manager=SimpleNamespace(),
            workflow_plan=None,
            effort_preamble=None,
            workflow_repo_root=tmp_path,
            phase_provider="claude",
            current_phase="coding",
            phase_thinking_budget=None,
            retry=coder._RetryState(),
        )
    )
    assert prompt.endswith("SUBTASK\n\nMEMORY\n\nDOCS\n\nDESIGN")
    assert "Project memory loaded" in capsys.readouterr().out


def test_the_streaming_wrapper_is_optional(monkeypatch) -> None:
    import importlib.util
    import sys

    monkeypatch.setitem(sys.modules, "streaming.agent_wrapper", None)
    spec = importlib.util.spec_from_file_location(
        "agents.coder_without_streaming", coder.__file__
    )
    module = importlib.util.module_from_spec(spec)
    monkeypatch.setitem(sys.modules, spec.name, module)
    spec.loader.exec_module(module)
    assert module.STREAMING_AVAILABLE is False
    assert module.create_streaming_wrapper is None
