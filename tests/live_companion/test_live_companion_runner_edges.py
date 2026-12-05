"""The Live Companion runner on one change, on a broken batch, and from its command line.

The provider stays a stand-in (``core.oneshot.oneshot_completion``); the
command-line run starts the runner as the app does and stops before any call.
"""

from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
from pathlib import Path

import core.oneshot
from live_companion.analyzer import IncrementalAnalyzer
from live_companion.types import FileChangeEvent
from runners import live_companion_runner as runner

BACKEND = Path(__file__).resolve().parents[2] / "apps" / "backend"
RUNNER = BACKEND / "runners" / "live_companion_runner.py"
PREFIX = "LIVE_COMPANION_EVENT:"


def _events(text: str) -> list[dict]:
    return [
        json.loads(line[len(PREFIX) :])
        for line in text.splitlines()
        if line.startswith(PREFIX)
    ]


def _answer(monkeypatch, answer: str) -> list[str]:
    prompts: list[str] = []

    async def fake(prompt, system_prompt=None, **kwargs):
        prompts.append(prompt)
        return answer

    monkeypatch.setattr(core.oneshot, "oneshot_completion", fake)
    return prompts


def test_one_change_is_analyzed_from_its_arguments(monkeypatch, tmp_path, capsys):
    prompts = _answer(monkeypatch, json.dumps([{"title": "guard", "confidence": 0.9}]))
    args = runner.build_parser().parse_args(
        [
            "analyze-change",
            "--project-dir",
            str(tmp_path),
            "--file-path",
            "src/app.py",
            "--change-type",
            "modified",
            "--diff",
            "+value = data['key']",
        ]
    )

    assert asyncio.run(runner.run_change(args)) == 0

    assert "data['key']" in prompts[0]
    [event] = _events(capsys.readouterr().out)
    assert event["type"] == "complete"
    assert event["data"]["suggestions"][0]["title"] == "guard"


def test_an_unexpected_failure_is_reported_with_its_kind(capsys):
    class Broken:
        async def analyze_change(self, event):
            raise RuntimeError("socket closed")

    event = FileChangeEvent(file_path="a.ts", change_type="modified", diff="+x")
    result = asyncio.run(runner.analyze_events(Broken(), [event]))

    assert result["errors"] == [
        {
            "message": "RuntimeError: socket closed",
            "code": "runner_error",
            "file_path": "a.ts",
        }
    ]
    assert runner._finish(result, 1) == 1
    assert _events(capsys.readouterr().out)[0]["data"]["code"] == "runner_error"


def test_a_changes_file_that_is_not_json_is_refused(tmp_path, capsys):
    changes = tmp_path / "changes.json"
    changes.write_text("{not json", encoding="utf-8")
    args = runner.build_parser().parse_args(
        [
            "analyze-batch",
            "--project-dir",
            str(tmp_path),
            "--changes-file",
            str(changes),
        ]
    )

    assert asyncio.run(runner.run_batch(args)) == 1

    [event] = _events(capsys.readouterr().out)
    assert event["data"]["code"] == "changes_invalid"
    assert event["data"]["message"].startswith("Unreadable changes:")


def test_main_runs_the_command_it_is_given(monkeypatch, tmp_path, capsys):
    _answer(monkeypatch, "[]")
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "live_companion_runner.py",
            "analyze-change",
            "--project-dir",
            str(tmp_path),
            "--file-path",
            "a.go",
            "--change-type",
            "created",
            "--diff",
            "+package main",
        ],
    )

    assert runner.main() == 0
    assert _events(capsys.readouterr().out)[0]["type"] == "complete"


def test_an_interrupted_run_says_it_was_cancelled(monkeypatch, tmp_path, capsys):
    async def interrupted(args):
        raise KeyboardInterrupt

    monkeypatch.setattr(runner, "run_batch", interrupted)
    monkeypatch.setattr(
        sys,
        "argv",
        ["x", "analyze-batch", "--project-dir", str(tmp_path), "--changes-file", "-"],
    )

    assert runner.main() == 1
    assert _events(capsys.readouterr().out)[0]["data"]["code"] == "cancelled"


def test_the_command_line_reports_a_missing_batch(tmp_path):
    done = subprocess.run(
        [
            sys.executable,
            str(RUNNER),
            "analyze-batch",
            "--project-dir",
            str(tmp_path),
            "--changes-file",
            str(tmp_path / "missing.json"),
        ],
        cwd=BACKEND,
        env={**os.environ, "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8"},
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=120,
        check=False,
    )

    assert done.returncode == 1
    assert _events(done.stdout)[0]["data"]["code"] == "changes_missing"


def test_a_suggestion_with_an_unreadable_line_is_dropped(monkeypatch, tmp_path):
    _answer(
        monkeypatch,
        json.dumps(
            [
                {"title": "odd", "confidence": 0.9, "line_start": "twelve"},
                {"title": "kept", "confidence": 0.8, "line_start": 3},
            ]
        ),
    )
    event = FileChangeEvent(file_path="a.ts", change_type="modified", diff="+x")

    found = asyncio.run(IncrementalAnalyzer(tmp_path).analyze_change(event))

    assert [(s.title, s.line_start) for s in found] == [("kept", 3)]
