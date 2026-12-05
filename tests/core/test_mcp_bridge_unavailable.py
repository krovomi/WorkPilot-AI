"""An MCP server that cannot be reached never stops a loop client's setup."""

from __future__ import annotations

import asyncio
import importlib
from pathlib import Path

from core.agent_clients.mcp_bridge import McpBridgeMixin


class _Client(McpBridgeMixin):
    def __init__(self, project_dir: Path) -> None:
        self._project_dir = str(project_dir)
        self._agent_type = "coder"


def test_a_server_that_fails_to_connect_bridges_nothing(
    tmp_path: Path, monkeypatch, caplog
):
    mcp_tools = importlib.import_module("core.mcp_tools")

    class Refusing:
        def __init__(self, *args, **kwargs) -> None:
            pass

        async def connect(self) -> None:
            raise ConnectionError("server exited at start")

    monkeypatch.setattr(
        mcp_tools,
        "load_mcp_server_configs_for",
        lambda agent_type, project_dir, spec_dir: [{"name": "docs", "command": "x"}],
    )
    monkeypatch.setattr(mcp_tools, "MCPToolManager", Refusing)
    client = _Client(tmp_path)

    assert asyncio.run(client._bridge_mcp_tools()) == []
    assert client._mcp_manager is None
    assert "[_Client] MCP bridge unavailable: server exited at start" in caplog.text
