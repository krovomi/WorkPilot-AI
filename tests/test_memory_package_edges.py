"""The `memory` package and `mem_search` at their edges.

`test_brain_project_memory.py` holds the rules of the one memory; here are the
calls the build makes that it does not: the legacy folder a refactor clears,
a session saved through the package, the codebase map read back, memory
turned off, and `mem_search` over a vault note, a broken vault or a log it
cannot read.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "apps" / "backend"))

from brain.project_memory import ProjectMemory  # noqa: E402
from mem_search import (  # noqa: E402
    BrainSource,
    MemoryRef,
    MemorySearch,
    PatternSource,
    TaskLogSource,
)


@pytest.fixture
def vault(tmp_path, monkeypatch):
    root = tmp_path / "vault"
    monkeypatch.setenv("WORKPILOT_BRAIN_DIR", str(root))
    monkeypatch.delenv("BRAIN_ENABLED", raising=False)
    return root


@pytest.fixture
def spec(tmp_path):
    spec_dir = tmp_path / "shop" / ".workpilot" / "specs" / "001-login"
    spec_dir.mkdir(parents=True)
    return spec_dir


# ── memory ───────────────────────────────────────────────────────────────────


def test_the_legacy_folder_is_named_and_cleared_whole(spec) -> None:
    from memory import clear_memory, get_memory_dir

    legacy = get_memory_dir(spec)
    assert legacy == spec / "memory" and not legacy.exists()
    clear_memory(spec)  # nothing there: nothing to do
    (legacy / "session_insights").mkdir(parents=True)
    (legacy / "attempt_history.json").write_text("{}", encoding="utf-8")
    clear_memory(spec)
    assert not legacy.exists()


def test_a_session_saved_through_the_package_files_its_discoveries(vault, spec) -> None:
    from memory import load_codebase_map, save_session_insights

    save_session_insights(
        spec,
        1,
        {
            "subtasks_completed": ["subtask-1"],
            "discoveries": {"files_understood": {"src/cart.py": "Cart totals"}},
            "what_worked": ["TDD"],
        },
    )
    assert load_codebase_map(spec) == {"src/cart.py": "Cart totals"}
    assert ProjectMemory(spec).load_sessions()[0]["what_worked"] == ["TDD"]


def test_memory_off_reads_nothing_and_remembers_nothing(spec, monkeypatch) -> None:
    from memory import load_codebase_map
    from memory.store import remember

    monkeypatch.setenv("BRAIN_ENABLED", "false")
    assert load_codebase_map(spec) == {}
    assert remember(spec, lambda _memory: pytest.fail("memory is off")) is False


# ── mem_search ───────────────────────────────────────────────────────────────


def test_a_vault_note_is_summarised_with_its_neighbours(vault, spec) -> None:
    ProjectMemory(spec).record_gotcha("Flaky timeout in the integration suite")
    source = BrainSource(spec.parents[2])
    [ref] = source.refs("flaky timeout", 5)
    assert source.refs("flaky timeout", 5) == [ref]  # the graph is read once

    entry = source.summarise(ref.id)

    assert entry is not None and entry.kind == "gotcha"
    assert entry.id == ref.id and isinstance(entry.related, tuple)
    assert source.summarise("brain:knowledge/elsewhere.md") is None


def test_a_stale_graph_is_refreshed_before_it_is_read(vault, spec, monkeypatch):
    from brain import Brain

    ProjectMemory(spec).record_gotcha("VAT is rounded per line")
    refreshed: list[bool] = []
    real = Brain._refresh

    def refresh(self, *args, **kwargs):
        refreshed.append(True)
        return real(self, *args, **kwargs)

    monkeypatch.setattr(Brain, "graph_is_stale", lambda self: True)
    monkeypatch.setattr(Brain, "_refresh", refresh)
    assert BrainSource(spec.parents[2]).refs("vat rounded", 5)
    assert refreshed


def test_a_brain_that_cannot_open_or_be_read_is_an_empty_source(
    vault, spec, monkeypatch
) -> None:
    import brain

    def broken(*_args, **_kwargs):
        raise RuntimeError("vault locked")

    monkeypatch.setattr(brain.Brain, "graph", broken)
    ProjectMemory(spec).record_gotcha("Never call the ERP from a request thread")
    assert BrainSource(spec.parents[2]).refs("erp", 5) == []

    monkeypatch.setattr(brain, "Brain", broken)
    assert BrainSource(spec.parents[2]).refs("erp", 5) == []


def test_learning_patterns_that_cannot_be_read_are_none(tmp_path, monkeypatch):
    from learning_loop import pattern_storage

    def broken(self):
        raise OSError("disk gone")

    monkeypatch.setattr(pattern_storage.PatternStorage, "recall_patterns", broken)
    assert PatternSource(tmp_path).refs("anything", 5) == []


def _logs(tmp_path: Path, *names: str) -> Path:
    for name in names:
        spec_dir = tmp_path / ".workpilot" / "specs" / name
        spec_dir.mkdir(parents=True)
        (spec_dir / "task_logs.json").write_text(
            json.dumps({"spec_id": name, "phases": {}}), encoding="utf-8"
        )
    return tmp_path


def test_a_task_log_index_stops_at_its_limit(tmp_path) -> None:
    project = _logs(tmp_path, "001-a", "002-b", "003-c")
    refs = TaskLogSource(project).refs("", 2)
    assert [r.id for r in refs] == ["task:003-c", "task:002-b"]
    assert all(r.score == 0.5 for r in refs)  # no terms: everything ties


def test_a_task_log_that_is_missing_or_unreadable_is_none(tmp_path) -> None:
    project = _logs(tmp_path, "001-a")
    log = project / ".workpilot" / "specs" / "001-a" / "task_logs.json"
    log.write_text("{ not json", encoding="utf-8")
    source = TaskLogSource(project)
    assert source.summarise("task:001-a") is None
    assert source.load("task:001-a") is None
    assert source.summarise("task:404-gone") is None
    assert source.load("pattern:p-1") is None


def test_a_log_whose_date_cannot_be_read_has_none(tmp_path, monkeypatch) -> None:
    from mem_search import sources

    missing = tmp_path / "gone.json"
    assert sources._mtime_date(missing) == ""


def test_the_more_line_never_pushes_the_index_past_its_budget() -> None:
    """Entries that just fit leave no room for the "+N more" line: one more
    is dropped to make room."""

    class Exact:
        name = "exact"

        def refs(self, query, limit):
            return [
                MemoryRef(f"x:{i:03}", "task", "a" * 12, "2026-08-01", 1.0)
                for i in range(40)
            ]

    for budget in range(20, 60):
        result = MemorySearch([Exact()]).index("q", budget_tokens=budget)
        assert result.tokens <= budget
