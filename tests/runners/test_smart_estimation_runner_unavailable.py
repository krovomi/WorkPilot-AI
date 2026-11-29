"""Without its service, the smart estimation runner says so and stops cleanly."""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[2] / "apps" / "backend"


def test_a_missing_service_is_one_error_event(monkeypatch, capsys) -> None:
    monkeypatch.setitem(sys.modules, "services.smart_estimation_service", None)
    path = BACKEND / "runners" / "smart_estimation_runner.py"
    spec = importlib.util.spec_from_file_location("smart_estimation_unavailable", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module._AVAILABLE is False

    monkeypatch.setattr(
        sys, "argv", ["x", "--project-path", ".", "--task-description", "add login"]
    )
    with pytest.raises(SystemExit) as exit_info:
        module.main()
    assert exit_info.value.code == 0
    line = capsys.readouterr().out.strip()
    assert line.startswith("SMART_ESTIMATION_EVENT:")
    event = json.loads(line.split(":", 1)[1])
    assert event["type"] == "error"
    assert "not yet available" in event["data"]["error"]
