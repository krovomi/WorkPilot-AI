"""Code playground edges: interpreters looked up or missing, output before a timeout, runner failures."""

from __future__ import annotations

import pytest
from code_playground import api as api_module
from code_playground import runner as runner_module
from code_playground.runner import (
    PlaygroundLanguage,
    PlaygroundRunner,
    PlaygroundTimeout,
)
from fastapi import FastAPI
from fastapi.testclient import TestClient


def _client() -> TestClient:
    app = FastAPI()
    app.include_router(api_module.router)
    return TestClient(app)


def test_the_first_interpreter_on_the_path_is_taken_or_none(monkeypatch):
    monkeypatch.setattr(runner_module.sys, "executable", "")
    monkeypatch.setattr(
        runner_module.shutil,
        "which",
        lambda name: "/usr/bin/python" if name == "python" else None,
    )
    assert (
        runner_module._resolve_executable(PlaygroundLanguage.PYTHON)
        == "/usr/bin/python"
    )
    monkeypatch.setattr(runner_module.shutil, "which", lambda name: None)
    assert runner_module._resolve_executable(PlaygroundLanguage.NODE) is None


def test_a_snippet_that_printed_before_its_timeout_still_times_out(tmp_path):
    snippet = "import sys, time\nprint('hi', flush=True)\nprint('err', file=sys.stderr, flush=True)\ntime.sleep(5)"
    with pytest.raises(PlaygroundTimeout):
        PlaygroundRunner(timeout_seconds=1, cwd=tmp_path).run(
            snippet, PlaygroundLanguage.PYTHON
        )
    assert (tmp_path / "snippet.py").is_file()  # a folder the caller gave is kept


def test_a_language_without_its_interpreter_is_refused(monkeypatch):
    monkeypatch.setattr(
        api_module, "available_languages", lambda: [PlaygroundLanguage.PYTHON]
    )
    body = (
        _client()
        .post("/api/code-playground/run", json={"snippet": "1", "language": "node"})
        .json()
    )
    assert body == {
        "success": False,
        "error": "interpreter for 'node' is not installed",
    }


def test_a_runner_failure_is_an_internal_error(monkeypatch):
    class Broken:
        def __init__(self, **kwargs):
            pass

        def run(self, *args, **kwargs):
            raise OSError("disk detail")

    monkeypatch.setattr(api_module, "PlaygroundRunner", Broken)
    body = (
        _client()
        .post("/api/code-playground/run", json={"snippet": "1", "language": "python"})
        .json()
    )
    assert body == {"success": False, "error": "internal playground error"}
