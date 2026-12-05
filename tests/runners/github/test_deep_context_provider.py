"""The deep context of a PR review: what is gathered, what survives a failure,
what the reviewer reads and what the brain keeps afterwards.

The builder's project-as-data rule is in test_deep_context_builder.py.
"""

from __future__ import annotations

import asyncio
import importlib.util
import sys
from pathlib import Path
from types import SimpleNamespace

from runners.github.services.deep_context_provider import (
    DeepContext,
    DeepContextProvider,
    store_review_learnings,
)

BACKEND = Path(__file__).resolve().parents[3] / "apps" / "backend"


# --- the prompt section --------------------------------------------------------


def _full_context() -> DeepContext:
    return DeepContext(
        project_patterns={"naming": "snake_case", "long": "x" * 400},
        project_conventions=["Service 'api' uses fastapi framework"],
        related_code=[{"path": "app/users.py", "reason": "same module"}, {}],
        historical_insights=[{"content": "cache keys are per tenant"}, "plain hint"],
        past_bugs_in_area=[{"fact": "a null user crashed login"}, "bug as text"],
        regression_risks=["login broke twice"],
        architecture_style="hexagonal",
        architecture_layers=[
            {"name": "domain", "patterns": ["src/domain/**"]},
            {"name": "api", "patterns": ["src/api/**"], "allowed_imports": ["domain"]},
        ],
        architecture_violations=[
            {
                "type": "layer_violation",
                "file": "src/domain/x.py",
                "description": "domain imports api",
                "suggestion": "invert the dependency",
            },
            {"description": "no type, no file"},
        ],
        context_available=True,
    )


def test_no_context_gives_no_section() -> None:
    assert DeepContext(project_conventions=["x"]).to_prompt_section() == ""


def test_every_part_of_the_context_reaches_the_section() -> None:
    section = _full_context().to_prompt_section()
    for text in (
        "## Deep Codebase Context",
        "hexagonal",
        "**domain** (src/domain/**)",
        "Can import from: domain",
        "**layer_violation** in `src/domain/x.py`: domain imports api",
        "Fix: invert the dependency",
        "**violation** in `?`",
        "snake_case",
        "x" * 300 + "...",
        "Service 'api' uses fastapi framework",
        "`app/users.py` — same module",
        "`unknown`",
        "cache keys are per tenant",
        "- plain hint",
        "a null user crashed login",
        "- bug as text",
        "login broke twice",
    ):
        assert text in section, text
    assert "x" * 301 not in section


def test_a_context_without_architecture_has_no_architecture_part() -> None:
    section = DeepContext(regression_risks=["r"], context_available=True)
    assert "### Project Architecture" not in section.to_prompt_section()
    assert "- r" in section.to_prompt_section()


def test_a_style_without_layers_and_layers_without_style() -> None:
    style_only = DeepContext(architecture_style="mvc", context_available=True)
    assert "**Style:** mvc" in style_only.to_prompt_section()
    assert "**Layers:**" not in style_only.to_prompt_section()
    layers_only = DeepContext(
        architecture_layers=[{"name": "core"}], context_available=True
    )
    section = layers_only.to_prompt_section()
    assert "**Style:**" not in section
    assert "**core** ()" in section


def test_the_context_survives_a_round_trip() -> None:
    context = _full_context()
    assert DeepContext.from_dict(context.to_dict()) == context


# --- gathering ---------------------------------------------------------------------


def test_the_search_query_names_title_folders_and_description(tmp_path) -> None:
    provider = DeepContextProvider(tmp_path)
    query = provider._build_search_query(
        "Fix login", "d" * 300, ["src/auth/login.py", "src/auth/x.py", "README.md"]
    )
    assert query == "Fix login src/auth " + "d" * 200
    assert provider._build_search_query("T", "", []) == "T"


async def test_the_three_sources_fill_the_context(tmp_path, monkeypatch) -> None:
    provider = DeepContextProvider(tmp_path)

    async def project(query, files):
        return {"patterns": {"p": "q"}, "conventions": ["c"], "related_code": []}

    async def memory(query, files):
        return {"insights": [{"fact": "i"}], "past_bugs": [], "regression_risks": ["r"]}

    async def architecture(files):
        return {"style": "layered", "layers": [], "violations": []}

    monkeypatch.setattr(provider, "_gather_project_context", project)
    monkeypatch.setattr(provider, "_gather_memory_context", memory)
    monkeypatch.setattr(provider, "_gather_architecture_context", architecture)
    context = await provider.gather_deep_context("T", "", ["a/b.py"])
    assert context.context_available is True
    assert context.project_patterns == {"p": "q"}
    assert context.regression_risks == ["r"]
    assert context.architecture_style == "layered"


async def test_a_failing_source_is_skipped(tmp_path, monkeypatch, capsys) -> None:
    provider = DeepContextProvider(tmp_path)

    async def broken(*args):
        raise RuntimeError("index unreadable")

    monkeypatch.setattr(provider, "_gather_project_context", broken)
    monkeypatch.setattr(provider, "_gather_memory_context", broken)
    monkeypatch.setattr(provider, "_gather_architecture_context", broken)
    context = await provider.gather_deep_context("T", "", [])
    assert context.context_available is True
    assert context.project_patterns == {}
    assert context.architecture_style == ""
    out = capsys.readouterr().out
    for name in ("project_context", "memory", "architecture"):
        assert f"{name} failed (non-blocking): index unreadable" in out


async def test_a_slow_source_times_out(tmp_path, monkeypatch, capsys) -> None:
    provider = DeepContextProvider(tmp_path)

    async def slow(*args):
        await asyncio.sleep(5)
        return {}

    monkeypatch.setattr(provider, "_gather_project_context", slow)
    monkeypatch.setattr(provider, "_gather_memory_context", slow)
    monkeypatch.setattr(provider, "_gather_architecture_context", slow)
    context = await provider.gather_deep_context("T", "", [], timeout=0.05)
    assert context.context_available is False
    assert "Timed out after 0.05s" in capsys.readouterr().out


async def test_a_source_that_cannot_start_leaves_no_context(
    tmp_path, monkeypatch, capsys
) -> None:
    provider = DeepContextProvider(tmp_path)
    monkeypatch.setattr(provider, "_gather_project_context", lambda *a: "not awaitable")
    context = await provider.gather_deep_context("T", "", [])
    assert context.context_available is False
    assert "Failed to gather context (non-blocking)" in capsys.readouterr().out


async def test_project_context_reads_services_and_files(tmp_path, monkeypatch) -> None:
    import context.builder

    task_context = SimpleNamespace(
        patterns_discovered=None,
        service_contexts={
            "api": {"framework": "fastapi", "language": "python"},
            "web": {},
        },
        files_to_reference=[
            {"path": "api/main.py", "reason": "entry"},
            SimpleNamespace(path="web/app.ts", reason="ui"),
            {"reason": "no path"},
        ],
    )

    class Builder:
        def __init__(self, project_dir):
            pass

        def build_context(self, task, include_graph_hints):
            return task_context

    monkeypatch.setattr(context.builder, "ContextBuilder", Builder)
    result = await DeepContextProvider(tmp_path)._gather_project_context("q", [])
    assert result == {
        "patterns": {},
        "conventions": [
            "Service 'api' uses fastapi framework",
            "Service 'api' is written in python",
        ],
        "related_code": [
            {"path": "api/main.py", "reason": "entry"},
            {"path": "web/app.ts", "reason": "ui"},
        ],
    }


async def test_project_context_failure_gives_empty_parts(tmp_path, monkeypatch) -> None:
    import context.builder

    def refuse(project_dir):
        raise OSError("unreadable project")

    monkeypatch.setattr(context.builder, "ContextBuilder", refuse)
    result = await DeepContextProvider(tmp_path)._gather_project_context("q", [])
    assert result == {"patterns": {}, "conventions": [], "related_code": []}


async def test_memory_off_gives_no_hints(tmp_path, monkeypatch) -> None:
    import context.memory_hints as hints

    monkeypatch.setattr(hints, "is_memory_enabled", lambda: False)
    result = await DeepContextProvider(tmp_path)._gather_memory_context("q", [])
    assert result == {"insights": [], "past_bugs": [], "regression_risks": []}


async def test_memory_hints_are_sorted_by_kind(tmp_path, monkeypatch) -> None:
    import context.memory_hints as hints

    calls = []

    async def fetch(query, project_id, max_results):
        calls.append(query)
        if query.startswith("bugs issues problems in "):
            return [{"content": "slow query"}, "text hint", ""]
        return [
            {"type": "gotcha", "fact": "null user"},
            {"episode_type": "qa_result", "fact": "flaky test"},
            {"fact": "this broke the export"},
            {"content": "use the cache"},
            "loose hint",
        ]

    monkeypatch.setattr(hints, "is_memory_enabled", lambda: True)
    monkeypatch.setattr(hints, "fetch_graph_hints", fetch)
    result = await DeepContextProvider(tmp_path)._gather_memory_context(
        "q", ["src/api/users.py", "README.md"]
    )
    assert [b["fact"] for b in result["past_bugs"]] == ["null user", "flaky test"]
    assert result["insights"] == [{"content": "use the cache"}, {"fact": "loose hint"}]
    assert result["regression_risks"] == [
        "this broke the export",
        "In `src/api`: slow query",
        "In `src/api`: text hint",
    ]
    assert calls == ["q", "bugs issues problems in src/api"]


async def test_memory_failure_gives_no_hints(tmp_path, monkeypatch) -> None:
    import context.memory_hints as hints

    async def fail(**kwargs):
        raise ConnectionError("brain offline")

    monkeypatch.setattr(hints, "is_memory_enabled", lambda: True)
    monkeypatch.setattr(hints, "fetch_graph_hints", fail)
    result = await DeepContextProvider(tmp_path)._gather_memory_context("q", [])
    assert result == {"insights": [], "past_bugs": [], "regression_risks": []}


async def test_a_project_without_layers_has_no_architecture(tmp_path, monkeypatch):
    import architecture.config as config_module
    from architecture.models import ArchitectureConfig

    monkeypatch.setattr(config_module, "load_architecture_config", lambda d: None)
    monkeypatch.setattr(
        config_module, "infer_architecture_config", lambda d: ArchitectureConfig()
    )
    result = await DeepContextProvider(tmp_path)._gather_architecture_context([])
    assert result == {"style": "", "layers": [], "violations": []}


async def test_layers_and_violations_are_reported(tmp_path, monkeypatch) -> None:
    import architecture.config as config_module
    import architecture.rules_engine as engine_module
    from architecture.models import (
        ArchitectureConfig,
        ArchitectureReport,
        ArchitectureViolation,
        LayerConfig,
    )

    config = ArchitectureConfig(
        architecture_style="clean",
        layers=[
            LayerConfig(
                name="domain",
                patterns=["a", "b", "c", "d"],
                allowed_imports=[],
                forbidden_imports=["infra"],
            )
        ],
    )
    validated = []

    class Engine:
        def __init__(self, project_dir, cfg):
            assert cfg is config

        def validate(self, files):
            validated.append(files)
            return ArchitectureReport(
                violations=[
                    ArchitectureViolation(
                        type="forbidden_import",
                        severity="error",
                        file="src/domain/a.py",
                        line=3,
                        description="imports infra",
                        suggestion="use a port",
                    )
                ],
                warnings=[
                    ArchitectureViolation(
                        type="circular_dependency",
                        severity="warning",
                        file="src/x.py",
                        description="cycle",
                    )
                ],
            )

    monkeypatch.setattr(config_module, "load_architecture_config", lambda d: config)
    monkeypatch.setattr(engine_module, "ArchitectureRulesEngine", Engine)
    provider = DeepContextProvider(tmp_path)
    result = await provider._gather_architecture_context(["src/domain/a.py"])
    assert result["style"] == "clean"
    assert result["layers"] == [
        {
            "name": "domain",
            "patterns": ["a", "b", "c"],
            "allowed_imports": [],
            "forbidden_imports": ["infra"],
        }
    ]
    assert [v["severity"] for v in result["violations"]] == ["error", "warning"]
    assert result["violations"][0]["line"] == 3
    await provider._gather_architecture_context([])
    assert validated == [["src/domain/a.py"], None]


async def test_architecture_failure_gives_nothing(tmp_path, monkeypatch) -> None:
    import architecture.config as config_module

    def broken(project_dir):
        raise ValueError("bad rules file")

    monkeypatch.setattr(config_module, "load_architecture_config", broken)
    result = await DeepContextProvider(tmp_path)._gather_architecture_context([])
    assert result == {"style": "", "layers": [], "violations": []}


# --- what the brain keeps ------------------------------------------------------------


class FakeMemory:
    def __init__(self):
        self.gotchas = []
        self.closed = False

    def record_gotcha(self, gotcha, trigger, context):
        self.gotchas.append((gotcha, trigger, context))
        return 1

    async def _read(self, fn):
        return fn()

    async def close(self):
        self.closed = True


async def test_only_serious_findings_are_kept(tmp_path, monkeypatch, capsys) -> None:
    memory = FakeMemory()
    monkeypatch.setattr("memory.store.get_project_memory", lambda s, p: memory)
    await store_review_learnings(
        tmp_path,
        42,
        [
            {
                "severity": "critical",
                "title": "SQL built by hand",
                "file": "db.py",
                "description": "string concatenation",
                "category": "security",
            },
            {"severity": "high", "description": "d" * 600},
            {"severity": "low", "title": "nit"},
            {"title": "no severity"},
        ],
        "Add search",
        ["db.py"],
    )
    assert memory.closed is True
    (first, second) = memory.gotchas
    assert first == (
        "SQL built by hand (`db.py`)",
        "string concatenation",
        "review #42 « Add search », critical / security",
    )
    assert second[0] == "d" * 500
    assert second[1] == ""
    assert second[2].endswith("high / unknown")
    assert "Stored 2 review learnings" in capsys.readouterr().out


async def test_no_serious_finding_writes_nothing(tmp_path, monkeypatch, capsys) -> None:
    memory = FakeMemory()
    monkeypatch.setattr("memory.store.get_project_memory", lambda s, p: memory)
    await store_review_learnings(tmp_path, 1, [{"severity": "low"}], "T", [])
    assert memory.gotchas == []
    assert memory.closed is True
    assert "Stored 0 review learnings" in capsys.readouterr().out


async def test_memory_off_stores_nothing(tmp_path, monkeypatch, capsys) -> None:
    monkeypatch.setattr("memory.store.get_project_memory", lambda s, p: None)
    await store_review_learnings(tmp_path, 1, [{"severity": "high"}], "T", [])
    assert "Stored" not in capsys.readouterr().out


async def test_a_memory_failure_does_not_stop_the_review(tmp_path, monkeypatch, capsys):
    def broken(spec_dir, project_dir):
        raise OSError("vault locked")

    monkeypatch.setattr("memory.store.get_project_memory", broken)
    await store_review_learnings(tmp_path, 1, [], "T", [])
    assert "Failed to store review learnings (non-blocking): vault locked" in (
        capsys.readouterr().out
    )


def test_the_module_loads_outside_its_package(monkeypatch) -> None:
    monkeypatch.syspath_prepend(str(BACKEND / "runners" / "github"))
    # Outside its package, `services` is runners/github/services: forget the
    # backend's own `services` package another test may have imported first.
    for name in [
        n for n in sys.modules if n == "services" or n.startswith("services.")
    ]:
        monkeypatch.delitem(sys.modules, name)
    path = BACKEND / "runners" / "github" / "services" / "deep_context_provider.py"
    spec = importlib.util.spec_from_file_location("deep_context_standalone", path)
    module = importlib.util.module_from_spec(spec)
    monkeypatch.setitem(sys.modules, spec.name, module)
    spec.loader.exec_module(module)
    assert callable(module.safe_print)
    assert module.DeepContext().context_available is False
