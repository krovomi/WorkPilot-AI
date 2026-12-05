"""A CLI agent whose sandbox is refused, or whose microVM was not given."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import os_sandbox
import pytest
from core.agent_clients import cli_microvm
from core.agent_clients.opencode_cli import OpenCodeCliAgentClient
from os_sandbox import microvm
from os_sandbox.launch import ISOLATED, SandboxStatus
from skills_registry.providers import MicrovmSpec, SandboxSpec

PROFILE = SandboxSpec(
    microvm=MicrovmSpec(
        command="opencode",
        install="npm install -g opencode-ai@latest",
        secrets=(("anthropic", ("ANTHROPIC_API_KEY",)),),
    )
)


def test_a_vm_the_session_did_not_open_keeps_the_cli_on_the_host(monkeypatch):
    monkeypatch.setenv(
        "WORKPILOT_AGENT_SAFETY",
        json.dumps({"sandbox": {"microvm": {"enabled": True, "cliAgents": True}}}),
    )
    monkeypatch.setattr(
        microvm, "probe_microvm", lambda: SandboxStatus(ISOLATED, microvm.BACKEND)
    )
    monkeypatch.setattr(microvm, "secret_services", lambda: frozenset({"anthropic"}))
    calls: list[bool] = []

    def open_sandbox(*, microvm):
        calls.append(microvm)
        # Asked for the VM, session_sandbox fell back on its own (no vm).
        return os_sandbox.SessionSandbox(
            ISOLATED, "bubblewrap", None, object(), fallback_reason="sbx stopped"
        )

    sandbox, how = cli_microvm.open_session(open_sandbox, PROFILE, "OpenCode", None)

    assert calls == [True] and how is None
    assert sandbox.vm is None and sandbox.fallback_reason == "sbx stopped"


@pytest.fixture
def refused_client(tmp_path: Path, monkeypatch) -> OpenCodeCliAgentClient:
    client = OpenCodeCliAgentClient(
        model="anthropic/claude",
        system_prompt=None,
        project_dir=str(tmp_path),
        agent_type="coder",
    )

    def required():
        raise RuntimeError("the sandbox is required and unavailable")

    monkeypatch.setattr(client, "session_sandbox", required)
    return client


def test_a_refused_sandbox_is_not_a_microvm(refused_client):
    assert refused_client.runs_in_microvm() is False


def test_a_refused_sandbox_keeps_every_mcp_server_for_the_launch_to_judge(
    refused_client, monkeypatch
):
    servers = [{"id": "db", "type": "stdio"}, {"id": "docs", "type": "http"}]
    monkeypatch.setattr("core.cli_mcp.cli_mcp_servers", lambda *a: list(servers))
    refused_client._mcp_servers = None

    assert asyncio.run(refused_client.custom_mcp_servers()) == servers
