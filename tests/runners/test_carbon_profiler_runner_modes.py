"""The carbon runner's other modes: a settings file refused, no budget, the
backfill before the report, a missing folder and an unreadable ledger.
The main modes are in tests/carbon_profiler/test_carbon_budget.py."""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[2] / "apps" / "backend"


@pytest.fixture
def mod():
    path = BACKEND / "runners" / "carbon_profiler_runner.py"
    spec = importlib.util.spec_from_file_location("carbon_runner_modes", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _main(mod, monkeypatch, capsys, *argv) -> tuple[int, list[str]]:
    monkeypatch.setattr(sys, "argv", ["carbon", *argv])
    code = 0
    try:
        mod.main()
    except SystemExit as exit_info:
        code = exit_info.code
    return code, capsys.readouterr().out.strip().splitlines()


def test_a_folder_is_not_a_settings_file(mod, tmp_path) -> None:
    with pytest.raises(ValueError, match="not a settings file"):
        mod.save_config(tmp_path, tmp_path)


def test_no_budget_means_no_alert(mod, tmp_path) -> None:
    assert mod.budget_check(tmp_path) == {"alerts": [], "budget": None}


def test_the_backfill_comes_before_the_report(mod, tmp_path, monkeypatch, capsys):
    import core.usage_tracker as usage_tracker

    monkeypatch.setattr(
        usage_tracker, "backfill_carbon_ledger_from_cost_data", lambda root: 4
    )
    code, lines = _main(
        mod, monkeypatch, capsys, "--project-path", str(tmp_path), "--backfill"
    )
    assert code == 0
    assert lines[0] == 'CARBON_EVENT:{"type": "backfill", "data": {"records": 4}}'
    assert lines[-1].startswith("CARBON_RESULT:")
    assert json.loads(lines[-1].split(":", 1)[1])["hasLedger"] is False


def test_a_missing_folder_is_refused(mod, tmp_path, monkeypatch, capsys) -> None:
    code, lines = _main(
        mod, monkeypatch, capsys, "--project-path", str(tmp_path / "no")
    )
    assert code == 1
    assert lines == ["CARBON_ERROR:The project folder does not exist"]


def test_an_unreadable_settings_file_is_one_error_line(
    mod, tmp_path, monkeypatch, capsys
):
    settings = tmp_path / "settings.json"
    settings.write_text("{not json", encoding="utf-8")
    code, lines = _main(
        mod,
        monkeypatch,
        capsys,
        "--project-path",
        str(tmp_path),
        "--save-config",
        str(settings),
    )
    assert code == 1
    assert len(lines) == 1
    assert lines[0].startswith("CARBON_ERROR:")
