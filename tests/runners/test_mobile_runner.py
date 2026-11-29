"""The mobile runner answers each action on one result line, even on a failure."""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

BACKEND = Path(__file__).resolve().parents[2] / "apps" / "backend"
RUNNER = BACKEND / "runners" / "mobile_runner.py"


@pytest.fixture
def mod():
    spec = importlib.util.spec_from_file_location("mobile_runner_under_test", RUNNER)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class Report:
    def __init__(self, name):
        self.name = name

    def to_dict(self):
        return {"buildable": self.name == "android"}


class Listing:
    def __init__(self, platforms):
        self.platforms = platforms

    def to_dict(self):
        return {"devices": [{"platform": p} for p in (self.platforms or ())]}


def _fake_mobile(monkeypatch, mod, stack):
    calls = {"devices": [], "doctor": []}

    def list_devices(platforms):
        calls["devices"].append(platforms)
        return Listing(platforms)

    def doctor(project_dir, platforms, stack):
        calls["doctor"].append(platforms)
        return {name: Report(name) for name in (platforms or ("android", "ios"))}

    monkeypatch.setattr(mod, "detect_stack", lambda project_dir: stack)
    monkeypatch.setattr(mod, "list_devices", list_devices)
    monkeypatch.setattr(mod, "doctor", doctor)
    return calls


def _stack(*platforms):
    return SimpleNamespace(
        platforms=platforms, to_dict=lambda: {"framework": "flutter"}
    )


def _main(mod, monkeypatch, capsys, *argv):
    monkeypatch.setattr(sys, "argv", ["mobile_runner.py", *argv])
    code = mod.main()
    line = next(
        row
        for row in capsys.readouterr().out.splitlines()
        if row.startswith(mod.RESULT_MARKER)
    )
    return code, json.loads(line[len(mod.RESULT_MARKER) :])


def test_a_missing_folder_is_refused(mod, tmp_path, monkeypatch, capsys) -> None:
    code, result = _main(
        mod,
        monkeypatch,
        capsys,
        "--project-dir",
        str(tmp_path / "x"),
        "--action",
        "detect",
    )
    assert code == 1
    assert result["success"] is False
    assert "Directory not found" in result["error"]


def test_detect_reports_the_stack(mod, tmp_path, monkeypatch, capsys) -> None:
    _fake_mobile(monkeypatch, mod, _stack("android"))
    code, result = _main(
        mod, monkeypatch, capsys, "--project-dir", str(tmp_path), "--action", "detect"
    )
    assert code == 0
    assert result == {
        "success": True,
        "isMobile": True,
        "stack": {"framework": "flutter"},
    }


def test_detect_without_a_mobile_app(mod, tmp_path, monkeypatch, capsys) -> None:
    _fake_mobile(monkeypatch, mod, None)
    code, result = _main(
        mod, monkeypatch, capsys, "--project-dir", str(tmp_path), "--action", "detect"
    )
    assert code == 0
    assert result["isMobile"] is False
    assert "Flutter" in result["reason"]


def test_devices_need_no_project_folder(mod, tmp_path, monkeypatch, capsys) -> None:
    calls = _fake_mobile(monkeypatch, mod, None)
    code, result = _main(
        mod,
        monkeypatch,
        capsys,
        "--project-dir",
        str(tmp_path / "absent"),
        "--action",
        "devices",
        "--platform",
        "ios",
    )
    assert code == 0
    assert result == {"success": True, "devices": [{"platform": "ios"}]}
    _main(mod, monkeypatch, capsys, "--project-dir", "x", "--action", "devices")
    assert calls["devices"] == [("ios",), None]


def test_doctor_reports_each_platform(mod, tmp_path, monkeypatch, capsys) -> None:
    _fake_mobile(monkeypatch, mod, None)
    code, result = _main(
        mod, monkeypatch, capsys, "--project-dir", str(tmp_path), "--action", "doctor"
    )
    assert code == 0
    assert result == {
        "success": True,
        "isMobile": False,
        "platforms": {"android": {"buildable": True}, "ios": {"buildable": False}},
    }


def test_plan_keeps_to_the_platforms_the_app_targets(
    mod, tmp_path, monkeypatch, capsys
) -> None:
    calls = _fake_mobile(monkeypatch, mod, _stack("android"))
    code, result = _main(
        mod, monkeypatch, capsys, "--project-dir", str(tmp_path), "--platform", "ios"
    )
    assert code == 0
    assert calls["devices"] == [("android",)]
    assert result["isMobile"] is True
    assert result["platforms"] == {"android": {"buildable": True}}
    assert result["devices"] == [{"platform": "android"}]


def test_plan_without_a_mobile_app_is_the_detect_answer(
    mod, tmp_path, monkeypatch, capsys
) -> None:
    calls = _fake_mobile(monkeypatch, mod, None)
    _, result = _main(mod, monkeypatch, capsys, "--project-dir", str(tmp_path))
    assert result["isMobile"] is False
    assert calls["devices"] == []


def test_a_failing_action_still_answers_one_line(mod, tmp_path, monkeypatch, capsys):
    def broken(project_dir):
        raise RuntimeError("adb crashed")

    monkeypatch.setattr(mod, "detect_stack", broken)
    code, result = _main(
        mod, monkeypatch, capsys, "--project-dir", str(tmp_path), "--action", "plan"
    )
    assert code == 1
    assert result == {"success": False, "error": "adb crashed"}
