"""The Jira MCP server an agent gets, built from the project's Jira settings
(`core/jira_mcp.py`): Atlassian's own server for Jira Cloud, the pinned
community server for Data Center, read-only unless the project allows writes,
on the Claude SDK, the WorkPilot loop and the CLI agents alike.
"""

from __future__ import annotations

import base64
import json
from pathlib import Path

import pytest
from core import jira_mcp
from core.jira_mcp import (
    COMMUNITY_PACKAGE,
    OFFICIAL_URL,
    allowed_tool,
    bridge_entry,
    cli_safe,
    sdk_allowed_tools,
    sdk_server,
    server_kind,
)

TOKEN = "jira-test-0000"  # pragma: allowlist secret
CLOUD = {
    "JIRA_ENABLED": "true",
    "JIRA_INSTANCE_URL": "https://acme.atlassian.net/",
    "JIRA_EMAIL": "ada@example.com",
    "JIRA_API_TOKEN": TOKEN,
    "JIRA_PROJECT_KEY": "WP",
}
DATA_CENTER = {
    "JIRA_URL": "https://jira.acme.example",
    "JIRA_API_TOKEN": TOKEN,
    "JIRA_PROJECT_KEY": "OPS",
}


@pytest.fixture(autouse=True)
def _uvx(monkeypatch):
    monkeypatch.setattr(jira_mcp, "find_executable", lambda name: f"/usr/bin/{name}")


class TestWhichServer:
    def test_cloud_gets_atlassians_server_with_basic_auth(self):
        server = sdk_server(CLOUD)

        assert server is not None
        assert server["type"] == "http"
        assert server["url"] == OFFICIAL_URL
        scheme, value = server["headers"]["Authorization"].split(" ")
        assert scheme == "Basic"
        assert base64.b64decode(value).decode() == f"ada@example.com:{TOKEN}"

    def test_data_center_gets_the_pinned_community_server_with_its_token(self):
        server = sdk_server(DATA_CENTER)

        assert server == {
            "command": "uvx",
            "args": [COMMUNITY_PACKAGE],
            "env": {
                "JIRA_URL": "https://jira.acme.example",
                "TOOLSETS": "default",
                "READ_ONLY_MODE": "true",
                "JIRA_PERSONAL_TOKEN": TOKEN,
                "JIRA_PROJECTS_FILTER": "OPS",
            },
        }
        assert "==" in COMMUNITY_PACKAGE, "a release is a reviewed change"

    def test_cloud_may_ask_for_the_community_server(self):
        server = sdk_server(
            {**CLOUD, "JIRA_MCP_SERVER": "community", "JIRA_MCP_WRITE": "true"}
        )

        assert server is not None
        assert server["env"]["JIRA_USERNAME"] == "ada@example.com"
        assert server["env"]["JIRA_API_TOKEN"] == TOKEN
        assert server["env"]["READ_ONLY_MODE"] == "false"
        assert "JIRA_PERSONAL_TOKEN" not in server["env"]

    def test_the_deployment_setting_wins_over_the_address(self):
        assert (
            server_kind(
                {**DATA_CENTER, "JIRA_DEPLOYMENT": "cloud", "JIRA_EMAIL": "a@b.c"}
            )
            == "official"
        )
        assert server_kind({**CLOUD, "JIRA_DEPLOYMENT": "datacenter"}) == "community"

    def test_atlassians_server_does_not_serve_data_center(self):
        assert sdk_server({**DATA_CENTER, "JIRA_MCP_SERVER": "official"}) is None

    @pytest.mark.parametrize(
        "change",
        [
            {"JIRA_MCP_SERVER": "off"},
            {"JIRA_ENABLED": "false"},
            {"JIRA_API_TOKEN": ""},
            {"JIRA_EMAIL": ""},
            {"JIRA_INSTANCE_URL": "file:///etc/passwd"},
            {"JIRA_INSTANCE_URL": ""},
        ],
    )
    def test_nothing_without_a_usable_configuration(self, change):
        assert sdk_server({**CLOUD, **change}) is None
        assert sdk_allowed_tools({**CLOUD, **change}) == []

    def test_an_unknown_mode_reads_auto(self):
        assert server_kind({**CLOUD, "JIRA_MCP_SERVER": "evil"}) == "official"

    def test_no_uvx_no_community_server(self, monkeypatch):
        monkeypatch.setattr(jira_mcp, "find_executable", lambda _name: None)
        assert sdk_server(DATA_CENTER) is None

    def test_the_server_gets_only_its_own_variables(self, monkeypatch):
        monkeypatch.setenv(
            "ANTHROPIC_API_KEY", "sk-test-0000"
        )  # pragma: allowlist secret
        server = sdk_server(DATA_CENTER)
        assert server is not None
        assert set(server["env"]) <= {
            "JIRA_URL",
            "TOOLSETS",
            "READ_ONLY_MODE",
            "JIRA_PERSONAL_TOKEN",
            "JIRA_USERNAME",
            "JIRA_API_TOKEN",
            "JIRA_PROJECTS_FILTER",
        }

    def test_reads_the_process_environment_by_default(self, monkeypatch):
        for key, value in CLOUD.items():
            monkeypatch.setenv(key, value)
        assert server_kind() == "official"


class TestReadOnlyByDefault:
    def test_the_sdk_allows_only_reading_tools_of_atlassians_server(self):
        allowed = sdk_allowed_tools(CLOUD)

        assert "mcp__jira__getJiraIssue" in allowed
        assert "mcp__jira__searchJiraIssuesUsingJql" in allowed
        assert "mcp__jira__createJiraIssue" not in allowed
        assert "mcp__jira__transitionJiraIssue" not in allowed
        assert "mcp__jira__executeWrite" not in allowed
        assert "mcp__jira__*" not in allowed

    def test_writes_allowed_open_every_tool(self):
        assert sdk_allowed_tools({**CLOUD, "JIRA_MCP_WRITE": "true"}) == [
            "mcp__jira__*"
        ]

    def test_the_community_server_holds_read_only_itself(self):
        assert sdk_allowed_tools(DATA_CENTER) == ["mcp__jira__*"]
        assert sdk_server(DATA_CENTER)["env"]["READ_ONLY_MODE"] == "true"

    def test_the_bridge_filters_the_official_servers_tools(self):
        entry = bridge_entry(CLOUD)

        assert entry is not None and entry["type"] == "http"
        assert allowed_tool("getJiraIssue", entry, CLOUD)
        assert not allowed_tool("editJiraIssue", entry, CLOUD)
        assert allowed_tool("editJiraIssue", entry, {**CLOUD, "JIRA_MCP_WRITE": "true"})

    def test_a_cli_gets_the_official_server_only_when_writes_are_allowed(self):
        assert not cli_safe(bridge_entry(CLOUD), CLOUD)
        assert cli_safe(bridge_entry(CLOUD), {**CLOUD, "JIRA_MCP_WRITE": "true"})
        assert cli_safe(bridge_entry(DATA_CENTER), DATA_CENTER)


def _project(tmp_path: Path, **lines: str) -> str:
    env = tmp_path / ".workpilot" / ".env"
    env.parent.mkdir(parents=True, exist_ok=True)
    env.write_text("".join(f"{k}={v}\n" for k, v in lines.items()), encoding="utf-8")
    return str(tmp_path)


class TestEveryProviderGetsIt:
    @pytest.fixture(autouse=True)
    def _cloud_env(self, monkeypatch):
        monkeypatch.delenv("CUSTOM_MCP_SERVERS", raising=False)
        for key, value in CLOUD.items():
            monkeypatch.setenv(key, value)

    def test_the_bridge_adds_it_to_the_agent_it_was_added_to(self, tmp_path):
        from core.mcp_tools import load_mcp_server_configs_for

        project = _project(tmp_path, AGENT_MCP_coder_ADD="jira")

        coder = load_mcp_server_configs_for("coder", project)
        assert [s["id"] for s in coder] == ["jira"]
        assert coder[0]["url"] == OFFICIAL_URL
        assert load_mcp_server_configs_for("pr_reviewer", project) == []

    def test_a_custom_server_named_jira_wins(self, tmp_path):
        from core.mcp_tools import load_mcp_server_configs_for

        custom = {
            "id": "jira",
            "name": "Mine",
            "type": "http",
            "url": "https://mine.example/mcp",
        }
        project = _project(
            tmp_path,
            CUSTOM_MCP_SERVERS=json.dumps([custom]),
            AGENT_MCP_coder_ADD="jira",
        )

        assert [s["url"] for s in load_mcp_server_configs_for("coder", project)] == [
            "https://mine.example/mcp"
        ]

    def test_not_under_the_strict_offline_mode(self, tmp_path):
        from core.mcp_tools import load_mcp_server_configs_for

        project = _project(tmp_path, AGENT_MCP_coder_ADD="jira")
        (tmp_path / ".workpilot" / "offline-mode.json").write_text(
            json.dumps({"airgapStrict": True}), encoding="utf-8"
        )

        assert load_mcp_server_configs_for("coder", project) == []

    @pytest.mark.asyncio
    async def test_the_loop_bridges_only_the_reading_tools(self, monkeypatch):
        from core.mcp_tools import MCPToolManager

        class Tool:
            def __init__(self, name: str) -> None:
                self.name = name
                self.description = name
                self.inputSchema = {"type": "object", "properties": {}}

        class Listed:
            tools = [Tool("getJiraIssue"), Tool("createJiraIssue")]

        class Session:
            async def send_discover(self, _version):
                from mcp import MCPError

                raise MCPError(-32601, "Method not found")

            async def initialize(self):
                return None

            async def list_tools(self):
                return Listed()

        async def _open(self, _cfg):
            return Session()

        monkeypatch.setattr(MCPToolManager, "_open_session", _open)
        async with MCPToolManager(project_dir=None, servers=[bridge_entry()]) as mcp:
            assert mcp.has_tool("mcp__jira__getJiraIssue")
            assert not mcp.has_tool("mcp__jira__createJiraIssue")

    def test_a_cli_does_not_get_the_unfiltered_official_server(self, tmp_path):
        from core.cli_mcp import cli_mcp_servers

        project = _project(tmp_path, AGENT_MCP_coder_ADD="jira")
        assert cli_mcp_servers("coder", project) == []

    def test_a_cli_gets_the_community_server(self, tmp_path, monkeypatch):
        from core.cli_mcp import cli_mcp_servers

        monkeypatch.setenv("JIRA_MCP_SERVER", "community")
        project = _project(tmp_path, AGENT_MCP_coder_ADD="jira")

        servers = cli_mcp_servers("coder", project)
        assert [s["id"] for s in servers] == ["jira"]
        assert servers[0]["env"]["READ_ONLY_MODE"] == "true"

    def test_the_sdk_allowed_tools_carry_the_reading_tools(self, tmp_path):
        from agents.tools_pkg.permissions import mcp_tools_for_servers

        assert "mcp__jira__getJiraIssue" in mcp_tools_for_servers(["jira"])
