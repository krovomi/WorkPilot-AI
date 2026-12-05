"""A gate whose QA step did not run is unknown, never held."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest
from workflows.hard_gates import (
    ATTACK_RESISTANT,
    PUBLIC_API_STABLE,
    HardGateReport,
    _evaluate_one,
)


@pytest.mark.parametrize(
    ("gate", "detail"),
    [
        (ATTACK_RESISTANT, "no red team record — the QA red team did not run"),
        (
            PUBLIC_API_STABLE,
            "no public API record — the QA .NET public API gate did not run",
        ),
    ],
)
def test_a_gate_without_its_record_is_unknown(tmp_path: Path, gate: str, detail: str):
    report = HardGateReport()

    _evaluate_one(report, SimpleNamespace(id="qa"), gate, tmp_path, tests_passed=True)

    [result] = report.results
    assert (result.phase_id, result.gate, result.held, result.detail) == (
        "qa",
        gate,
        None,
        detail,
    )
