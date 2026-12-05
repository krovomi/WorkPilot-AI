"""Edges of the small runners: the refusals and odd inputs the main tests of
each runner do not reach."""

from __future__ import annotations

import importlib.util
import io
import json
import sys
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[2] / "apps" / "backend"


def _load(name: str):
    path = BACKEND / "runners" / f"{name}.py"
    spec = importlib.util.spec_from_file_location(f"{name}_edges_bb", path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def _argv(monkeypatch, *argv: str) -> None:
    monkeypatch.setattr(sys, "argv", ["runner", *argv])


def _last(capsys) -> tuple[str, object]:
    prefix, _, payload = capsys.readouterr().out.strip().splitlines()[-1].partition(":")
    return prefix, json.loads(payload)


# --- doc drift ---------------------------------------------------------------


def test_the_doc_drift_fix_list_is_bounded_and_a_list(tmp_path, monkeypatch) -> None:
    runner = _load("doc_drift_runner")
    fixes = tmp_path / "fixes.json"
    fixes.write_text('{"id": "a"}', encoding="utf-8")
    with pytest.raises(ValueError, match="must be a JSON list"):
        runner._fix_ids(fixes)
    monkeypatch.setattr(runner, "MAX_FIX_FILE_BYTES", 3)
    with pytest.raises(ValueError, match="too large"):
        runner._fix_ids(fixes)


def test_doc_drift_scans_and_reports_a_failure(tmp_path, monkeypatch, capsys) -> None:
    runner = _load("doc_drift_runner")
    monkeypatch.setattr(
        runner, "scan_project", lambda path, progress: {"issues": [], "docsScanned": 2}
    )
    _argv(monkeypatch, "--project-path", str(tmp_path))
    runner.main()
    assert _last(capsys) == ("DOC_DRIFT_RESULT", {"issues": [], "docsScanned": 2})

    def broken(path, progress):
        raise OSError("docs unreadable")

    monkeypatch.setattr(runner, "scan_project", broken)
    with pytest.raises(SystemExit):
        runner.main()
    assert _last(capsys) == ("DOC_DRIFT_ERROR", "docs unreadable")


# --- multi repo --------------------------------------------------------------


def test_repos_are_named_or_named_after_their_folder(tmp_path) -> None:
    runner = _load("multi_repo_runner")
    api = tmp_path / "api"
    assert runner.parse_repos(f" web::/srv/web , ,{api}") == [
        {"repo": "web", "repo_path": "/srv/web"},
        {"repo": "api", "repo_path": str(api.resolve())},
    ]


# --- compliance --------------------------------------------------------------


def _compliance_args(tmp_path, **overrides):
    import argparse

    values = {
        "project_path": str(tmp_path),
        "frameworks": False,
        "list": False,
        "load": None,
        "config": None,
        "monthly": False,
        "framework": "soc2",
        "period": None,
        "save": False,
    }
    values.update(overrides)
    return argparse.Namespace(**values)


def test_a_saved_compliance_report_is_loaded(tmp_path, monkeypatch) -> None:
    runner = _load("compliance_runner")
    monkeypatch.setattr(runner, "load_report", lambda root, name: {"name": name})
    assert runner.run(_compliance_args(tmp_path, load="2026-11")) == {"name": "2026-11"}


def test_a_compliance_configuration_is_bounded(tmp_path, monkeypatch) -> None:
    runner = _load("compliance_runner")
    config = tmp_path / "config.json"
    config.write_text(json.dumps({"x": "y" * 100}), encoding="utf-8")
    monkeypatch.setattr(runner, "MAX_CONFIG_BYTES", 10)
    with pytest.raises(ValueError, match="too large"):
        runner.run(_compliance_args(tmp_path, config=str(config)))


def test_the_monthly_reports_list_their_alerts(tmp_path, monkeypatch) -> None:
    runner = _load("compliance_runner")
    made = {
        "name": "soc2-2026-10",
        "report": {
            "framework": "soc2",
            "period": {"label": "2026-10"},
            "coveragePercent": 80,
            "gaps": [{"id": "CC1", "alert": True}, {"id": "CC2", "alert": False}],
        },
    }
    monkeypatch.setattr(runner, "run_monthly", lambda root: [made])
    assert runner.run(_compliance_args(tmp_path, monthly=True)) == {
        "made": [
            {
                "name": "soc2-2026-10",
                "framework": "soc2",
                "period": "2026-10",
                "coveragePercent": 80,
                "alerts": [{"id": "CC1", "alert": True}],
            }
        ]
    }


def test_a_report_for_a_past_month_ends_with_that_month(tmp_path, monkeypatch) -> None:
    runner = _load("compliance_runner")
    seen = {}

    def make_report(root, framework, since, until, **kwargs):
        seen.update(since=since, until=until, period=kwargs["period"])
        return {"controls": [], "gaps": []}

    monkeypatch.setattr(runner, "make_report", make_report)
    runner.run(_compliance_args(tmp_path, period="2026-01"))
    since, until = runner.month_period("2026-01")
    assert seen == {"since": since, "until": until, "period": "2026-01"}


# --- api watcher ---------------------------------------------------------------


def test_a_failing_api_scan_is_one_error_line(tmp_path, monkeypatch, capsys) -> None:
    runner = _load("api_watcher_runner")

    def broken(path):
        raise ValueError("openapi.yaml is not YAML")

    monkeypatch.setattr(runner, "run_scan", broken)
    _argv(monkeypatch, "--project-path", str(tmp_path))
    with pytest.raises(SystemExit):
        runner.main()
    assert _last(capsys) == ("API_WATCHER_ERROR", "openapi.yaml is not YAML")


# --- team bot -------------------------------------------------------------------


def test_the_team_bot_sends_the_given_payload(monkeypatch, capsys) -> None:
    runner = _load("team_bot_runner")
    sent = []
    monkeypatch.setattr(
        runner,
        "send_notification",
        lambda config, payload: sent.append(payload) or True,
    )
    data = {
        "config": {"kind": "slack", "webhook_url": "https://hooks.example.com/x"},
        "payload": {"title": "Build done", "fields": {"spec": "001"}},
    }
    monkeypatch.setattr(sys, "stdin", io.StringIO(json.dumps(data)))
    _argv(monkeypatch, "--action", "send", "--payload", "-")
    assert runner.main() == 0
    (payload,) = sent
    assert (payload.event, payload.title, payload.severity) == (
        "custom",
        "Build done",
        "info",
    )
    assert payload.fields == {"spec": "001"}


# --- code insights ---------------------------------------------------------------


def test_a_code_insights_request_must_be_an_object(monkeypatch, capsys) -> None:
    runner = _load("code_insights_runner")
    monkeypatch.setattr(sys, "stdin", io.StringIO("[1, 2]"))
    with pytest.raises(SystemExit) as exit_info:
        runner.main()
    assert exit_info.value.code == 1
    assert "The request must be a JSON object" in capsys.readouterr().out


# --- spec runner -------------------------------------------------------------------


def test_the_spec_runner_refuses_an_old_python(monkeypatch) -> None:
    from collections import namedtuple

    version = namedtuple("version_info", "major minor micro releaselevel serial")
    monkeypatch.setattr(sys, "version_info", version(3, 11, 9, "final", 0))
    with pytest.raises(SystemExit) as exit_info:
        _load("spec_runner")
    assert "requires Python 3.12 or higher" in str(exit_info.value.code)
    assert "You are running Python 3.11.9" in str(exit_info.value.code)
