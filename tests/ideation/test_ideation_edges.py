"""Ideation at its edges: the project's context read from what holds, hints from the brain, ideas a model writes badly, a run that fails or hangs."""

from __future__ import annotations

import asyncio
import json
import subprocess
from pathlib import Path

import ideation.analyzer as analyzer_module
import ideation.generator as generator_module
import ideation.phase_executor as executor_module
import ideation.runner as runner_module
import ideation.script_runner as script_module
import pytest
from ideation.analyzer import ProjectAnalyzer
from ideation.formatter import IdeationFormatter
from ideation.generator import IdeationGenerator
from ideation.phase_executor import PhaseExecutor
from ideation.prioritizer import IdeaPrioritizer
from ideation.project_index_phase import ProjectIndexPhase
from ideation.runner import IdeationOrchestrator
from ideation.script_runner import ScriptRunner
from ideation.types import IdeationPhaseResult

KIND = "code_quality"


def _write(path: Path, data: object) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        data if isinstance(data, str) else json.dumps(data), encoding="utf-8"
    )
    return path


def _ideas(n: int = 1, kind: str = KIND) -> dict:
    return {
        kind: [
            {"id": f"{kind}-{i}", "type": kind, "title": f"idea {i}"} for i in range(n)
        ]
    }


# -- the project's context --------------------------------------------------------------


def test_the_context_is_read_from_the_index_the_roadmap_and_the_board(tmp_path: Path):
    wp = tmp_path / ".workpilot"
    _write(
        wp / "project_index.json",
        {
            "services": {
                "web": {"language": "TypeScript", "framework": "React"},
                "db": {},
            }
        },
    )
    _write(
        wp / "roadmap" / "roadmap.json",
        {"features": [{"title": "Checkout"}], "target_audience": {}},
    )
    _write(
        wp / "roadmap" / "roadmap_discovery.json",
        {
            "target_audience": {"primary_persona": "Shop owners"},
            "current_state": {"existing_features": ["Cart"]},
        },
    )
    _write(wp / "specs" / "001-pay" / "spec.md", "intro\n# Pay by card\n")
    _write(wp / "specs" / "002-empty" / "spec.md", "no title here\n")
    (wp / "specs" / "003-no-spec").mkdir()
    _write(wp / "specs" / "notes.txt", "a file among the specs")

    context = ProjectAnalyzer(tmp_path, tmp_path / "out").gather_context()
    assert sorted(context["tech_stack"]) == ["React", "TypeScript"]
    assert sorted(context["planned_features"]) == ["Checkout", "Pay by card"]
    assert context["target_audience"] == "Shop owners"
    assert context["existing_features"] == ["Cart"]


def test_files_that_do_not_parse_or_are_left_out_give_an_empty_context(tmp_path: Path):
    wp = tmp_path / ".workpilot"
    for name in (
        "project_index.json",
        "roadmap/roadmap.json",
        "roadmap/roadmap_discovery.json",
    ):
        _write(wp / name, "{broken")
    _write(wp / "specs" / "001-pay" / "spec.md", "# Pay by card\n")
    assert ProjectAnalyzer(tmp_path, tmp_path).gather_context() == {
        "existing_features": [],
        "tech_stack": [],
        "target_audience": None,
        "planned_features": ["Pay by card"],
    }
    left_out = ProjectAnalyzer(
        tmp_path, tmp_path, include_roadmap_context=False, include_kanban_context=False
    ).gather_context()
    assert left_out["planned_features"] == []


async def test_hints_come_from_the_brain_only_when_memory_is_on(
    tmp_path: Path, monkeypatch
):
    analyzer = ProjectAnalyzer(tmp_path, tmp_path)
    monkeypatch.setattr(analyzer_module, "is_memory_enabled", lambda: False)
    assert await analyzer.get_graph_hints(KIND) == []

    asked: list[str] = []

    async def hints(query: str, project_id: str, max_results: int):
        asked.append(query)
        return [{"hint": "split the god class"}]

    monkeypatch.setattr(analyzer_module, "is_memory_enabled", lambda: True)
    monkeypatch.setattr(analyzer_module, "get_graph_hints", hints)
    assert await analyzer.get_graph_hints("moonshots") == [
        {"hint": "split the god class"}
    ]
    assert asked == ["ideas for moonshots"]

    async def down(**_kwargs):
        raise RuntimeError("brain unreachable")

    monkeypatch.setattr(analyzer_module, "get_graph_hints", down)
    assert await analyzer.get_graph_hints(KIND) == []


# -- validating and merging ideas -----------------------------------------------------------


@pytest.mark.parametrize(
    ("content", "error"),
    [
        (None, "Output file does not exist"),
        ({"ideas": [{"id": 1}]}, "Wrong JSON key: found 'ideas'"),
        ({KIND: []}, f"No {KIND} ideas found"),
        ("{broken", "Invalid JSON"),
    ],
)
def test_an_ideas_file_that_does_not_hold_is_refused(tmp_path: Path, content, error):
    path = tmp_path / f"{KIND}_ideas.json"
    if content is not None:
        _write(path, content)
    result = IdeaPrioritizer(tmp_path).validate_ideation_output(path, KIND)
    assert result["success"] is False and result["count"] == 0
    assert error in result["error"]


def test_appending_keeps_the_ideas_of_other_types(tmp_path: Path):
    _write(
        tmp_path / "ideation.json",
        {
            "id": "ideation-1",
            "generated_at": "2026-01-01",
            "ideas": [
                {"id": "old-q", "type": KIND},
                {"id": "old-s", "type": "security_hardening", "status": "accepted"},
            ],
        },
    )
    _write(tmp_path / f"{KIND}_ideas.json", _ideas(2))
    _write(tmp_path / "documentation_gaps_ideas.json", "{broken")
    formatter = IdeationFormatter(tmp_path, tmp_path)
    path, total = formatter.merge_ideation_outputs(
        [KIND, "documentation_gaps"], {"config": {"x": 1}}, append=True
    )
    session = json.loads(path.read_text(encoding="utf-8"))
    assert total == 3 and session["id"] == "ideation-1"
    assert [i["id"] for i in session["ideas"]] == ["old-s", f"{KIND}-0", f"{KIND}-1"]
    assert session["summary"]["by_status"] == {"accepted": 1, "draft": 2}


def test_an_unreadable_session_or_context_starts_again(tmp_path: Path):
    _write(tmp_path / "ideation.json", "{broken")
    _write(tmp_path / "ideation_context.json", "{broken")
    formatter = IdeationFormatter(tmp_path, tmp_path)
    assert IdeationFormatter(tmp_path / "none", tmp_path).load_context() == {}
    assert formatter.load_context() == {}
    path, total = formatter.merge_ideation_outputs([KIND], {}, append=True)
    assert total == 0
    assert json.loads(path.read_text(encoding="utf-8"))["id"].startswith("ideation-")


# -- the project index --------------------------------------------------------------------------


async def test_the_project_index_is_copied_kept_or_built(tmp_path: Path, monkeypatch):
    project, out = tmp_path / "p", tmp_path / "out"
    out.mkdir()
    _write(project / ".workpilot" / "project_index.json", {"services": {}})
    copied = await ProjectIndexPhase(project, out).execute()
    assert copied.success and (out / "project_index.json").is_file()

    (project / ".workpilot" / "project_index.json").unlink()
    kept = await ProjectIndexPhase(project, out).execute()
    assert kept.success

    phase = ProjectIndexPhase(project, out, refresh=True)
    (out / "project_index.json").unlink()

    def builds(_script, args):
        Path(args[1]).write_text("{}", encoding="utf-8")
        return True, ""

    monkeypatch.setattr(phase.script_runner, "run_script", builds)
    assert (await phase.execute()).success

    monkeypatch.setattr(
        phase.script_runner, "run_script", lambda *_a: (False, "no python")
    )
    failed = await phase.execute()
    assert failed.success is False and failed.errors == ["no python"]


def test_a_script_that_is_missing_fails_or_hangs_says_so(tmp_path: Path, monkeypatch):
    runner = ScriptRunner(tmp_path)
    ok, out = runner.run_script("no_such_script.py", [])
    assert ok is False and out.startswith("Script not found")

    monkeypatch.setattr(
        script_module.subprocess,
        "run",
        lambda *_a, **_k: subprocess.CompletedProcess([], 1, "", "bad flag"),
    )
    assert runner.run_script("analyzer.py", []) == (False, "bad flag")
    monkeypatch.setattr(
        script_module.subprocess,
        "run",
        lambda *_a, **_k: subprocess.CompletedProcess([], 0, "indexed", ""),
    )
    assert runner.run_script("analyzer.py", []) == (True, "indexed")

    def hang(*_a, **_k):
        raise subprocess.TimeoutExpired("analyzer.py", 1)

    monkeypatch.setattr(script_module.subprocess, "run", hang)
    assert runner.run_script("analyzer.py", []) == (False, "Script timed out")

    def gone(*_a, **_k):
        raise OSError("no interpreter")

    monkeypatch.setattr(script_module.subprocess, "run", gone)
    assert runner.run_script("analyzer.py", []) == (False, "no interpreter")


# -- the agents ------------------------------------------------------------------------------------


class _Block:
    def __init__(self, kind: str, **fields) -> None:
        self.__class__ = type(kind, (), {})
        self.__dict__.update(fields)


def _message(*blocks):
    message = type("AssistantMessage", (), {})()
    message.content = list(blocks)
    return message


class _Client:
    def __init__(self, messages=(), fail: Exception | None = None) -> None:
        self.messages, self.fail, self.prompts = list(messages), fail, []

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_exc):
        return False

    async def query(self, prompt: str) -> None:
        self.prompts.append(prompt)
        if self.fail:
            raise self.fail

    async def receive_response(self):
        for message in self.messages:
            yield message


def _generator(tmp_path: Path, monkeypatch, client: _Client) -> IdeationGenerator:
    monkeypatch.setattr(generator_module, "create_agent_client", lambda **_k: client)
    return IdeationGenerator(tmp_path, tmp_path)


async def test_an_agent_reads_its_prompt_and_answers_its_text(
    tmp_path: Path, monkeypatch
):
    client = _Client(
        [
            _message(_Block("TextBlock", text="ideas "), _Block("Other")),
            _Block("ResultMessage"),
        ]
    )
    generator = _generator(tmp_path, monkeypatch, client)
    assert await generator.run_agent("not-a-prompt.md") == (
        False,
        f"Prompt not found: {generator.prompts_dir / 'not-a-prompt.md'}",
    )
    monkeypatch.setattr(
        generator_module, "_learning_context", lambda _d: "\n\nLesson: keep it short\n"
    )
    ok, text = await generator.run_agent("ideation_code_quality.md", "Extra context")
    assert (ok, text) == (True, "ideas ")
    assert (
        "Extra context" in client.prompts[0]
        and "Lesson: keep it short" in client.prompts[0]
    )

    client.fail = RuntimeError("")
    assert await generator.run_agent("ideation_code_quality.md") == (
        False,
        "Unknown error",
    )


def test_the_lessons_of_earlier_runs_are_added_when_there_are_some(
    tmp_path: Path, monkeypatch
):
    import learning_loop.prompt_injection as injection

    monkeypatch.setattr(injection, "context_for_agent", lambda *_a: "Lesson: no ORM")
    assert generator_module._learning_context(tmp_path) == "\n\n---\n\nLesson: no ORM\n"

    def broken(*_a):
        raise RuntimeError("no store")

    monkeypatch.setattr(injection, "context_for_agent", broken)
    assert generator_module._learning_context(tmp_path) == ""


async def test_a_recovery_agent_is_shown_a_truncated_file(
    tmp_path: Path, monkeypatch, capsys
):
    client = _Client(
        [
            _message(
                _Block("TextBlock", text="fixed"),
                _Block("ToolUseBlock", name="Write"),
                _Block("ThinkingBlock"),
            ),
            _Block("ResultMessage"),
        ]
    )
    generator = _generator(tmp_path, monkeypatch, client)
    ok = await generator.run_recovery_agent(
        tmp_path / "x.json", KIND, "Invalid JSON", "x" * 9000
    )
    assert ok is True
    assert "... (truncated)" in client.prompts[0]
    assert "[Recovery Tool: Write]" in capsys.readouterr().out

    client.fail = RuntimeError("down")
    assert (
        await generator.run_recovery_agent(tmp_path / "x.json", KIND, "e", "") is False
    )


# -- the phases ------------------------------------------------------------------------------------


class _FakeGenerator:
    def __init__(self, out: Path, writes: list[object], recovers: bool = True) -> None:
        self.out, self.writes, self.recovers = out, writes, recovers
        self.recoveries = 0

    def get_prompt_file(self, kind: str):
        return None if kind == "moonshots" else "ideation_code_quality.md"

    def get_type_label(self, kind: str) -> str:
        return kind

    def _next(self) -> None:
        if self.writes:
            _write(self.out / f"{KIND}_ideas.json", self.writes.pop(0))

    async def run_agent(self, *_args, **_kwargs):
        self._next()
        return True, ""

    async def run_recovery_agent(self, *_args):
        self.recoveries += 1
        if not self.recovers:
            return False
        self._next()
        return True


def _executor(
    tmp_path: Path, generator=None, refresh=False, analyzer=None
) -> PhaseExecutor:
    return PhaseExecutor(
        output_dir=tmp_path,
        generator=generator,
        analyzer=analyzer or ProjectAnalyzer(tmp_path, tmp_path),
        prioritizer=IdeaPrioritizer(tmp_path),
        formatter=IdeationFormatter(tmp_path, tmp_path),
        enabled_types=[KIND, "documentation_gaps"],
        max_ideas_per_type=3,
        refresh=refresh,
        append=False,
    )


async def test_graph_hints_are_kept_switched_off_or_gathered(
    tmp_path: Path, monkeypatch
):
    import memory.store as store

    class Analyzer(ProjectAnalyzer):
        async def get_graph_hints(self, kind: str):
            if kind == KIND:
                return [{"hint": "a"}, {"hint": "b"}]
            raise RuntimeError("timeout")

    executor = _executor(tmp_path, analyzer=Analyzer(tmp_path, tmp_path))
    monkeypatch.setattr(store, "is_memory_enabled", lambda: False)
    off = await executor.execute_graph_hints()
    data = json.loads(Path(off.output_files[0]).read_text(encoding="utf-8"))
    assert data["enabled"] is False
    kept = await executor.execute_graph_hints()
    assert kept.success and kept.errors == []

    Path(off.output_files[0]).unlink()
    monkeypatch.setattr(store, "is_memory_enabled", lambda: True)
    gathered = await executor.execute_graph_hints()
    assert gathered.errors == ["documentation_gaps: timeout"]
    data = json.loads(Path(gathered.output_files[0]).read_text(encoding="utf-8"))
    assert data["total_hints"] == 2

    class Quiet(ProjectAnalyzer):
        async def get_graph_hints(self, _kind: str):
            return []

    Path(gathered.output_files[0]).unlink()
    quiet = await _executor(
        tmp_path, analyzer=Quiet(tmp_path, tmp_path)
    ).execute_graph_hints()
    assert quiet.success and quiet.errors == []


async def test_the_context_carries_the_hints_it_can_read(tmp_path: Path):
    executor = _executor(tmp_path)
    _write(tmp_path / "graph_hints.json", {"hints_by_type": {KIND: [{"hint": "a"}]}})
    result = await executor.execute_context()
    context = json.loads(Path(result.output_files[0]).read_text(encoding="utf-8"))
    assert context["graph_hints"] == {KIND: [{"hint": "a"}]}

    _write(tmp_path / "graph_hints.json", "{broken")
    result = await executor.execute_context()
    context = json.loads(Path(result.output_files[0]).read_text(encoding="utf-8"))
    assert context["graph_hints"] == {}


async def test_an_unknown_type_or_a_file_already_full_runs_no_agent(tmp_path: Path):
    generator = _FakeGenerator(tmp_path, [])
    executor = _executor(tmp_path, generator)
    unknown = await executor.execute_ideation_type("moonshots")
    assert unknown.errors == ["Unknown ideation type: moonshots"]
    _write(tmp_path / f"{KIND}_ideas.json", _ideas(2))
    kept = await executor.execute_ideation_type(KIND)
    assert kept.success and kept.ideas_count == 2


@pytest.mark.parametrize("existing", [_ideas(0), "{broken"])
async def test_an_empty_or_broken_file_is_made_again_and_recovered(
    tmp_path: Path, existing
):
    _write(tmp_path / f"{KIND}_ideas.json", existing)
    generator = _FakeGenerator(tmp_path, [{"ideas": [{}]}, {KIND: []}, _ideas(3)])
    result = await _executor(tmp_path, generator).execute_ideation_type(
        KIND, max_retries=3
    )
    assert result.success and result.retries == 2 and result.ideas_count == 3


async def test_recovery_that_never_works_fails_the_type(tmp_path: Path):
    generator = _FakeGenerator(tmp_path, [], recovers=False)
    result = await _executor(tmp_path, generator).execute_ideation_type(
        KIND, max_retries=3
    )
    assert result.success is False
    assert result.errors == [
        "Output file does not exist",
        "Recovery 1: Agent failed to run",
        "Recovery 2: Agent failed to run",
    ]


# -- the run -----------------------------------------------------------------------------------------


def _orchestrator(tmp_path: Path) -> IdeationOrchestrator:
    project = tmp_path / "shop"
    project.mkdir()
    return IdeationOrchestrator(project, enabled_types=[KIND])


def _result(phase: str, success: bool) -> IdeationPhaseResult:
    return IdeationPhaseResult(phase, None, success, [], 0, [], 0)


async def test_a_run_stops_when_analysis_or_context_fails(tmp_path: Path, monkeypatch):
    orchestrator = _orchestrator(tmp_path)

    async def failed():
        return _result("project_index", False)

    monkeypatch.setattr(orchestrator.project_index_phase, "execute", failed)
    assert await orchestrator.run() is False

    async def indexed():
        return _result("project_index", True)

    async def no_context():
        return _result("context", False)

    async def hints():
        return _result("graph_hints", True)

    monkeypatch.setattr(orchestrator.project_index_phase, "execute", indexed)
    monkeypatch.setattr(orchestrator.phase_executor, "execute_context", no_context)
    monkeypatch.setattr(orchestrator.phase_executor, "execute_graph_hints", hints)
    assert await orchestrator.run() is False


async def test_a_type_that_raises_or_hangs_fails_alone(tmp_path: Path, monkeypatch):
    orchestrator = _orchestrator(tmp_path)

    async def ok():
        return _result("x", True)

    async def merged():
        return _result("merge", True)

    monkeypatch.setattr(orchestrator.project_index_phase, "execute", ok)
    monkeypatch.setattr(orchestrator.phase_executor, "execute_context", ok)
    monkeypatch.setattr(orchestrator.phase_executor, "execute_graph_hints", ok)
    monkeypatch.setattr(orchestrator.phase_executor, "execute_merge", merged)

    async def raises(*_args):
        raise RuntimeError("agent crashed")

    monkeypatch.setattr(orchestrator.output_streamer, "stream_ideation_result", raises)
    assert await orchestrator.run() is False

    async def hangs(kind, *_args):
        if kind == KIND:
            await asyncio.sleep(3600)
        return _result("ideation", True)

    orchestrator.enabled_types.append("documentation_gaps")

    monkeypatch.setattr(runner_module, "IDEATION_TIMEOUT_SECONDS", 0.05)
    monkeypatch.setattr(orchestrator.output_streamer, "stream_ideation_result", hangs)
    # The type that finished before the timeout keeps its ideas.
    assert await orchestrator.run() is True
