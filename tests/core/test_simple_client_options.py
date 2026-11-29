"""The simple client passes a structured-output schema and a CLI override on."""

from __future__ import annotations

import importlib

import pytest


@pytest.fixture
def captured(monkeypatch):
    simple = importlib.import_module("core.simple_client")
    seen: dict = {}

    class Options:
        def __init__(self, **kwargs):
            seen.update(kwargs)

    monkeypatch.setattr(simple, "ClaudeAgentOptions", Options)
    monkeypatch.setattr(simple, "ClaudeSDKClient", lambda options: options)
    monkeypatch.setattr(simple, "get_sdk_env_vars", dict)
    monkeypatch.setattr(simple, "configure_sdk_authentication", lambda _dir: None)
    return simple, seen


def test_a_schema_and_a_valid_cli_path_reach_the_options(
    tmp_path, monkeypatch, captured
):
    simple, seen = captured
    schema = {"type": "json_schema", "schema": {"type": "object"}}
    monkeypatch.setenv("CLAUDE_CLI_PATH", str(tmp_path / "claude"))
    monkeypatch.setattr(simple, "validate_cli_path", lambda _p: True)
    simple.create_simple_client(
        agent_type="insights", cwd=tmp_path, output_format=schema
    )
    assert seen["output_format"] == schema
    assert seen["cli_path"] == str(tmp_path / "claude")


def test_a_refused_cli_path_is_ignored(tmp_path, monkeypatch, captured):
    simple, seen = captured
    monkeypatch.setenv("CLAUDE_CLI_PATH", "claude; rm -rf /")
    monkeypatch.setattr(simple, "validate_cli_path", lambda _p: False)
    simple.create_simple_client(agent_type="insights", cwd=tmp_path)
    assert "cli_path" not in seen and "output_format" not in seen
