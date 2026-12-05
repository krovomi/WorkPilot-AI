"""Carbon profiler edges: linked or broken files, unknown models, rows without a date."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path

import pytest
from carbon_profiler import budget, ledger, report
from carbon_profiler import config as carbon_config
from carbon_profiler.config import CarbonConfig
from models_registry import REGISTRY

EXCEEDED = {"state": "exceeded", "alertPercent": 80, "month": "2026-11"}


def _linked_workpilot(root: Path) -> bool:
    elsewhere = root.parent / f"{root.name}-elsewhere"
    elsewhere.mkdir()
    try:
        (root / ".workpilot").symlink_to(elsewhere, target_is_directory=True)
    except (OSError, NotImplementedError):
        return False
    return True


class TestAlerts:
    def test_no_alert_is_recorded_without_a_workpilot_folder(self, tmp_path):
        assert budget.due_alerts(tmp_path, EXCEEDED) == []

    def test_a_broken_state_file_announces_every_threshold_again(self, tmp_path):
        (tmp_path / ".workpilot").mkdir()
        (tmp_path / ".workpilot" / "carbon-budget-state.json").write_text(
            "{broken", encoding="utf-8"
        )
        assert budget.due_alerts(tmp_path, EXCEEDED) == [80, 100]
        assert budget.due_alerts(tmp_path, EXCEEDED) == []


class TestLighterModel:
    def test_an_unlisted_flagship_of_an_unknown_family_has_no_lighter_model(self):
        assert budget.lighter_model("zork-ultra-9") is None

    def test_the_providers_own_default_is_preferred(self):
        flagship = next(e for e in REGISTRY if e.tier == "flagship")
        assert (
            budget.lighter_model(flagship.model_id, lambda provider: "house-default")
            == "house-default"
        )
        assert (
            budget.lighter_model(flagship.model_id, lambda provider: flagship.model_id)
            is None
        )

    def test_a_folder_outside_a_project_has_no_root(self, tmp_path):
        assert budget.project_root(tmp_path / "specs" / "001") is None
        assert budget.degraded_model(None, "opus") == "opus"

    def test_an_unreadable_ledger_never_degrades(self, tmp_path):
        folder = tmp_path / ".workpilot"
        folder.mkdir()
        (folder / "carbon.json").write_text(
            json.dumps({"monthly_budget_kg": 1, "degrade": True}), encoding="utf-8"
        )
        (folder / "carbon-ledger.json").write_text(
            '{"not": "a list"}', encoding="utf-8"
        )
        budget._cache.clear()
        assert budget.exceeded_with_degrade(tmp_path) is False


class TestFiles:
    def test_a_linked_workpilot_folder_is_neither_read_nor_written(self, tmp_path):
        if not _linked_workpilot(tmp_path):
            return  # no links on this system: nothing to refuse
        assert carbon_config._path(tmp_path) is None
        assert carbon_config.load(tmp_path) == CarbonConfig()
        assert ledger.path_of(tmp_path) is None and ledger.raw_entries(tmp_path) is None
        with pytest.raises(ValueError, match="is a link"):
            carbon_config.save(tmp_path, {"monthlyBudgetKg": 2})

    def test_a_broken_config_is_the_default_one(self, tmp_path):
        (tmp_path / ".workpilot").mkdir()
        (tmp_path / ".workpilot" / "carbon.json").write_text(
            "{broken", encoding="utf-8"
        )
        assert carbon_config.load(tmp_path) == CarbonConfig()

    def test_a_ledger_over_its_cap_is_refused(self, tmp_path, monkeypatch):
        (tmp_path / ".workpilot").mkdir()
        (tmp_path / ".workpilot" / "carbon-ledger.json").write_text(
            "[]", encoding="utf-8"
        )
        monkeypatch.setattr(ledger, "MAX_BYTES", 1)
        with pytest.raises(ValueError, match="over 50 MB"):
            ledger.raw_entries(tmp_path)

    @pytest.mark.parametrize(
        ("stamp", "expected"),
        [
            ("not a date", None),
            ("2026-11-02T10:00:00", datetime(2026, 11, 2, 10, tzinfo=UTC)),
            ("2026-11-02T10:00:00Z", datetime(2026, 11, 2, 10, tzinfo=UTC)),
            (True, None),
        ],
    )
    def test_dates_with_or_without_a_zone(self, stamp, expected):
        assert ledger._when(stamp) == expected

    def test_a_row_without_a_date_counts_in_no_month(self):
        rows = ledger.rows(
            [{"provider": "anthropic", "model": "m", "tokens_in": 10, "tokens_out": 5}],
            CarbonConfig(),
        )
        built = report.build(rows, now=datetime(2026, 11, 29, tzinfo=UTC))
        assert rows[0].month == "" and built["months"] == []
