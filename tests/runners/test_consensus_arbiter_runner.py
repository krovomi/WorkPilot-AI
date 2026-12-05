"""The Consensus Arbiter runner: opinion files read as data, each unreadable
one skipped, one result or error line at the end."""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[2] / "apps" / "backend"


@pytest.fixture
def mod():
    path = BACKEND / "runners" / "consensus_arbiter_runner.py"
    spec = importlib.util.spec_from_file_location("consensus_runner_under_test", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _lines(out: str) -> list[tuple[str, object]]:
    rows = []
    for line in out.splitlines():
        prefix, _, payload = line.partition(":")
        rows.append((prefix, json.loads(payload)))
    return rows


def _opinions(project: Path) -> Path:
    folder = project / ".workpilot" / "agent-opinions"
    folder.mkdir(parents=True)
    return folder


def test_no_opinion_folder_is_an_empty_consensus(mod, tmp_path, capsys) -> None:
    result = mod.run_scan(tmp_path)
    assert result["result"]["allResolved"] is True
    assert result["result"]["conflicts"] == []
    events = _lines(capsys.readouterr().out)
    assert events[-1] == (
        "CONSENSUS_ARBITER_EVENT",
        {"type": "complete", "data": {"status": "No opinions found", "results": 0}},
    )


def test_unreadable_and_odd_payloads_are_skipped(mod, tmp_path, capsys) -> None:
    folder = _opinions(tmp_path)
    (folder / "a-broken.json").write_text("{not json", encoding="utf-8")
    (folder / "b-number.json").write_text("42", encoding="utf-8")
    (folder / "c-single.json").write_text(
        json.dumps(
            {
                "agentName": "Perf",
                "domain": "no-such-domain",
                "recommendation": "cache it",
                "affectedFiles": ["api/x.py"],
            }
        ),
        encoding="utf-8",
    )
    (folder / "d-list.json").write_text(
        json.dumps(["text", {"agent_name": "QA"}]), encoding="utf-8"
    )
    seen = []

    class Engine:
        def detect_conflicts(self, opinions):
            seen.extend(opinions)
            return []

        def resolve(self, conflicts):
            from consensus_arbiter import ConsensusResult

            return ConsensusResult(conflicts=[])

    mod.ArbiterEngine = Engine
    mod.run_scan(tmp_path)
    assert [(o.agent_name, o.domain.value) for o in seen] == [
        ("Perf", "qa"),
        ("QA", "qa"),
    ]
    assert seen[0].affected_files == ["api/x.py"]
    statuses = [
        data["data"].get("status", "")
        for prefix, data in _lines(capsys.readouterr().out)
    ]
    assert any(s.startswith("Skipped a-broken.json") for s in statuses)
    assert "Arbitrating 2 opinion(s)..." in statuses


def test_main_prints_the_result(mod, tmp_path, monkeypatch, capsys) -> None:
    monkeypatch.setattr(sys, "argv", ["x", "--project-path", str(tmp_path)])
    mod.main()
    prefix, payload = _lines(capsys.readouterr().out)[-1]
    assert prefix == "CONSENSUS_ARBITER_RESULT"
    assert payload["result"]["allResolved"] is True


def test_main_refuses_a_missing_project(mod, tmp_path, monkeypatch, capsys) -> None:
    monkeypatch.setattr(sys, "argv", ["x", "--project-path", str(tmp_path / "no")])
    with pytest.raises(SystemExit):
        mod.main()
    prefix, message = _lines(capsys.readouterr().out)[-1]
    assert prefix == "CONSENSUS_ARBITER_ERROR"
    assert message.startswith("Project path does not exist")


def test_main_reports_a_failing_scan(mod, tmp_path, monkeypatch, capsys) -> None:
    def broken(project_path):
        raise RuntimeError("engine failed")

    monkeypatch.setattr(mod, "run_scan", broken)
    monkeypatch.setattr(sys, "argv", ["x", "--project-path", str(tmp_path)])
    with pytest.raises(SystemExit) as exit_info:
        mod.main()
    assert exit_info.value.code == 1
    assert _lines(capsys.readouterr().out)[-1] == (
        "CONSENSUS_ARBITER_ERROR",
        "engine failed",
    )
