"""Agent health state: malformed parts of a saved file, and an analytics ingest that fails."""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import MagicMock, patch

from agent_health import HealthMonitor, ingest_from_analytics, load_from_disk


def test_malformed_runs_and_baselines_are_skipped(tmp_path: Path) -> None:
    state = tmp_path / "state.json"
    state.write_text(
        json.dumps(
            {
                "version": 1,
                "runs": {
                    "planner": "not a list",
                    "coder": [
                        {"agent_name": "coder", "success": True, "duration_s": 1}
                    ],
                },
                "baselines": {"coder": "fast", "planner": 0.9},
            }
        ),
        encoding="utf-8",
    )
    monitor = HealthMonitor()
    assert load_from_disk(monitor, state) == 1
    assert monitor._baselines == {"planner": 0.9}  # noqa: SLF001


def _modules(fake_db):
    return {
        "analytics.database": MagicMock(get_db=lambda: iter([fake_db])),
        "analytics.database_schema": MagicMock(
            BuildPhase=MagicMock(), Build=MagicMock()
        ),
    }


def test_ingest_for_one_spec_joins_its_builds_and_caps_the_count() -> None:
    query = MagicMock()
    query.join.return_value = query
    query.filter.return_value = query
    query.order_by.return_value = query
    query.limit.return_value = query
    query.all.return_value = []
    db = MagicMock()
    db.query.return_value = query
    with patch.dict("sys.modules", _modules(db)):
        assert ingest_from_analytics(HealthMonitor(), limit=5, spec_id="001") == 0
    query.join.assert_called_once()
    query.limit.assert_called_once_with(5)
    db.close.assert_called_once()


def test_a_failing_query_or_close_ingests_nothing() -> None:
    db = MagicMock()
    db.query.side_effect = RuntimeError("database locked")
    db.close.side_effect = RuntimeError("already closed")
    with patch.dict("sys.modules", _modules(db)):
        assert ingest_from_analytics(HealthMonitor()) == 0
