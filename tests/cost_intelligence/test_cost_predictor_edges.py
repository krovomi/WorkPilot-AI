"""Cost predictor edges: the plan as WorkPilot writes it, the history files, an unpriced model."""

from __future__ import annotations

import json
from pathlib import Path

from cost_intelligence.cost_predictor import (
    CostPredictor,
    _derive_history_averages,
    _load_history_samples,
    extract_spec_footprint,
)


def _write(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        data if isinstance(data, str) else json.dumps(data), encoding="utf-8"
    )


def test_a_plan_by_phases_counts_every_subtask_and_file(tmp_path):
    _write(
        tmp_path / "implementation_plan.json",
        {
            "phases": [
                {
                    "subtasks": [
                        {"files_to_modify": ["cart.py"], "files_to_create": ["tax.py"]},
                        "odd",
                    ]
                },
                "odd",
                {"subtasks": [{"files_to_modify": ["cart.py"], "estimated_loc": 40}]},
            ]
        },
    )
    _write(tmp_path / "context.json", {"complexity_score": 9})
    footprint = extract_spec_footprint(tmp_path)
    assert (
        footprint.subtask_count,
        footprint.touched_files,
        footprint.loc_in_scope,
    ) == (2, 2, 40)
    assert footprint.complexity_score == 5.0


def test_each_finished_task_of_the_project_is_a_sample(tmp_path):
    specs = tmp_path / ".workpilot" / "specs"
    _write(specs / "001-a" / "usage.json", {"input_tokens": 100, "output_tokens": 50})
    _write(specs / "002-b" / "usage.json", "[]")
    assert _load_history_samples(tmp_path) == [
        {"input_tokens": 100, "output_tokens": 50}
    ]


def test_samples_without_tokens_leave_the_defaults():
    assert _derive_history_averages([{"input_tokens": 0}]) == _derive_history_averages(
        []
    )


def test_an_unpriced_model_is_predicted_free_and_reported(tmp_path):
    spec = tmp_path / ".workpilot" / "specs" / "001-a"
    _write(spec / "implementation_plan.json", {"subtasks": [{"files": ["a.py"]}]})
    report = (
        CostPredictor()
        .predict(spec, selected_provider="nowhere", selected_model="unknown-1")
        .to_dict()
    )
    assert report["spec_id"] == "001-a" and report["selected"]["model"] == "unknown-1"
    assert (
        report["selected"]["expected_cost_usd"] == 0.0
        and report["footprint"]["touched_files"] == 1
    )
