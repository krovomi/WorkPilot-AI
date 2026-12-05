"""The merge system's records at their edges.

`test_merge_types.py` covers the common cases; here a file analysis and a
conflict make a round trip through their saved form, a snapshot tells a new
file and an unchanged one from a modified one, the evolution store meets a
damaged file and a path outside the project, and the merge modules load
without the debug helpers.
"""

from __future__ import annotations

import importlib.util
import sys
from datetime import datetime
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent / "apps" / "backend"))

from merge.file_evolution.storage import EvolutionStorage  # noqa: E402
from merge.types import (  # noqa: E402
    ChangeType,
    ConflictRegion,
    ConflictSeverity,
    FileAnalysis,
    FileEvolution,
    MergeStrategy,
    SemanticChange,
    TaskSnapshot,
    compute_content_hash,
)


def _change(location: str = "function:total") -> SemanticChange:
    return SemanticChange(ChangeType.ADD_IMPORT, "decimal", location, 1, 1)


def test_a_file_analysis_survives_its_saved_form() -> None:
    analysis = FileAnalysis(
        "src/cart.py",
        changes=[_change("file_top"), _change("function:total")],
        functions_modified={"total"},
    )
    again = FileAnalysis.from_dict(analysis.to_dict())
    assert again.file_path == "src/cart.py"
    assert again.functions_modified == {"total"}
    assert again.locations_changed == {"file_top", "function:total"}


@pytest.mark.parametrize("strategy", [MergeStrategy.COMBINE_IMPORTS, None])
def test_a_conflict_survives_its_saved_form(strategy) -> None:
    conflict = ConflictRegion(
        "src/cart.py",
        "function:total",
        ["001-vat", "002-discount"],
        [ChangeType.ADD_IMPORT, ChangeType.REMOVE_IMPORT],
        ConflictSeverity.MEDIUM,
        can_auto_merge=strategy is not None,
        merge_strategy=strategy,
        reason="both tasks touch the imports",
    )
    data = conflict.to_dict()
    assert data["merge_strategy"] == (strategy.value if strategy else None)
    assert ConflictRegion.from_dict(data) == conflict


def _snapshot(before: str, after: str) -> TaskSnapshot:
    return TaskSnapshot(
        "001-vat",
        "Add VAT",
        datetime(2026, 12, 1),
        content_hash_before=before,
        content_hash_after=after,
    )


def test_a_snapshot_knows_a_new_file_from_an_untouched_one() -> None:
    assert _snapshot("", compute_content_hash("x = 1")).has_modifications is True
    assert _snapshot("", "").has_modifications is False
    assert compute_content_hash(None) == compute_content_hash("")


def test_an_evolution_lists_the_tasks_that_touched_its_file() -> None:
    evolution = FileEvolution(
        "src/cart.py",
        "abc123",
        datetime(2026, 12, 1),
        compute_content_hash(""),
        ".workpilot/baselines/cart.py",
        task_snapshots=[_snapshot("a", "b"), _snapshot("b", "c")],
    )
    assert evolution.tasks_involved == ["001-vat", "001-vat"]


def test_a_damaged_evolution_file_is_no_history(tmp_path) -> None:
    storage = EvolutionStorage(tmp_path, tmp_path / ".workpilot")
    storage.evolution_file.write_text("{ not json", encoding="utf-8")
    assert storage.load_evolutions() == {}


def test_an_absolute_path_is_made_relative_only_inside_the_project(tmp_path):
    project = tmp_path / "shop"
    project.mkdir()
    storage = EvolutionStorage(project, project / ".workpilot")
    assert storage.get_relative_path(project / "src" / "cart.py") == "src/cart.py"
    outside = tmp_path / "elsewhere" / "cart.py"
    assert storage.get_relative_path(outside) == outside.as_posix()


@pytest.mark.parametrize(
    ("module", "helpers"),
    [
        ("conflict_analysis", ("debug", "debug_detailed", "debug_verbose")),
        ("conflict_detector", ("debug", "debug_success")),
    ],
)
def test_the_merge_modules_load_without_the_debug_helpers(
    module, helpers, monkeypatch
) -> None:
    """The debug helpers are optional: without them they do nothing."""
    monkeypatch.setitem(sys.modules, "foundation.debug", None)
    path = Path(__file__).parent.parent / "apps" / "backend" / "merge" / f"{module}.py"
    spec = importlib.util.spec_from_file_location(f"merge._bare_{module}", path)
    loaded = importlib.util.module_from_spec(spec)
    loaded.__package__ = "merge"
    spec.loader.exec_module(loaded)
    for name in helpers:
        assert getattr(loaded, name)("anything", detail=1) is None
