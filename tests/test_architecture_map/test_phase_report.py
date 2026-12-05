"""What the `architecture-map` phase tells the delta author about the task,
and the report it leaves beside the other phases' reports."""

from __future__ import annotations

import json
from types import SimpleNamespace

from workflows import architecture_map_phase as phase


def test_the_request_as_typed_is_the_summary(tmp_path) -> None:
    (tmp_path / "requirements.json").write_text(
        json.dumps({"task_description": "  Add an orders endpoint  "}), encoding="utf-8"
    )
    assert phase.task_summary(tmp_path) == "Add an orders endpoint"


def test_without_a_request_the_head_of_the_spec_is_the_summary(tmp_path) -> None:
    (tmp_path / "requirements.json").write_text("not json", encoding="utf-8")
    lines = [f"Line {n}" for n in range(20)]
    (tmp_path / "spec.md").write_text("\n\n".join(lines), encoding="utf-8")

    assert phase.task_summary(tmp_path) == "\n".join(lines[:12])


def test_without_a_request_or_a_spec_there_is_no_summary(tmp_path) -> None:
    assert phase.task_summary(tmp_path) == ""


def test_the_report_lists_what_a_maintainer_needs(tmp_path) -> None:
    diagnostics = [
        {"code": f"E{n}", "message": f"node {n} has no id"} for n in range(11)
    ]
    diagnostics[1] = {"code": "E1", "subject": "edge without a target"}
    diagnostics[2] = "a bare string"
    status = SimpleNamespace(
        status="failed",
        reason="the model wrote no architecture",
        summary={"nodes": 3},
        artifact="delta.json",
        diagnostics=diagnostics,
    )

    report = phase._report(status, tmp_path, ["first", "second", "third"])

    assert "Status: `failed`" in report
    assert "Reason: the model wrote no architecture" in report
    assert 'Summary: `{"nodes": 3}`' in report
    assert "Delta: delta.json" in report
    assert "Session error: first" not in report
    assert "Session error: second" in report and "Session error: third" in report
    assert "- `E0` node 0 has no id" in report
    assert "- `E1` edge without a target" in report
    assert "- `?` a bare string" in report
    assert "- … 1 more" in report
