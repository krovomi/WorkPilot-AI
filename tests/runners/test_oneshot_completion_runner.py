"""The one-shot runner's refusals: each failure is a non-zero exit with a short
reason on stderr, never a result line. Usage and streaming are in
tests/test_oneshot_usage.py and tests/test_oneshot_streaming.py."""

from __future__ import annotations

import importlib.util
import json
import sys
import types
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[2] / "apps" / "backend"


@pytest.fixture
def mod():
    path = BACKEND / "runners" / "oneshot_completion_runner.py"
    spec = importlib.util.spec_from_file_location("oneshot_runner_refusals", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _input(tmp_path: Path, payload) -> Path:
    path = tmp_path / "input.json"
    text = payload if isinstance(payload, str) else json.dumps(payload)
    path.write_text(text, encoding="utf-8")
    return path


def _main(mod, monkeypatch, path: Path) -> int:
    monkeypatch.setattr(sys, "argv", ["oneshot", "--input", str(path)])
    return mod.main()


def test_an_unreadable_input_is_refused(mod, tmp_path, monkeypatch, capsys) -> None:
    assert _main(mod, monkeypatch, _input(tmp_path, "{oops")) == 1
    captured = capsys.readouterr()
    assert captured.err.startswith("Could not read input:")
    assert captured.out == ""


def test_an_input_without_a_prompt_is_refused(mod, tmp_path, monkeypatch, capsys):
    assert _main(mod, monkeypatch, _input(tmp_path, {"model": "x"})) == 1
    assert "Missing required 'prompt' field" in capsys.readouterr().err


def test_a_failed_generation_is_reported(mod, tmp_path, monkeypatch, capsys) -> None:
    async def broken(prompt, **kwargs):
        raise TimeoutError("provider did not answer")

    fake = types.ModuleType("core.oneshot")
    fake.oneshot_completion = broken
    monkeypatch.setitem(sys.modules, "core.oneshot", fake)
    assert _main(mod, monkeypatch, _input(tmp_path, {"prompt": "name it"})) == 1
    captured = capsys.readouterr()
    assert "Generation failed: provider did not answer" in captured.err
    assert mod.RESULT_MARKER not in captured.out


def test_an_unserialisable_diagnostic_is_dropped(mod, capsys) -> None:
    looped: dict = {}
    looped["self"] = looped
    mod._emit_marker(mod.ERROR_MARKER, looped)
    mod._emit_marker(mod.USAGE_MARKER, {"input_tokens": 3})
    assert capsys.readouterr().out == mod.USAGE_MARKER + '{"input_tokens": 3}\n'
