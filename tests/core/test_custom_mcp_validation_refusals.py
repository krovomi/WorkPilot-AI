"""Every shape of custom MCP server configuration the validator refuses."""

from __future__ import annotations

import pytest
from core.custom_mcp_validation import validate_custom_mcp_server

COMMAND = {
    "id": "s1",
    "name": "Docs",
    "type": "command",
    "command": "npx",
    "args": ["-y", "pkg"],
}
HTTP = {"id": "s2", "name": "Remote", "type": "http", "url": "https://mcp.example.com"}


def test_the_two_good_shapes_pass():
    assert validate_custom_mcp_server(COMMAND)
    assert validate_custom_mcp_server(
        {**HTTP, "headers": {"X-Team": "a"}, "description": "d"}
    )


@pytest.mark.parametrize(
    "server",
    [
        "not a dict",
        {"name": "x", "type": "command"},
        {**COMMAND, "id": ""},
        {**COMMAND, "name": 3},
        {**COMMAND, "type": "stdio"},
        {**COMMAND, "command": ""},
        {**COMMAND, "args": "-y pkg"},
        {**COMMAND, "args": ["-y", 7]},
        {**HTTP, "url": ""},
        {**HTTP, "headers": ["X-Team: a"]},
        {**HTTP, "headers": {"X-Team": 1}},
        {**HTTP, "description": ["d"]},
        {**HTTP, "shell": True},
    ],
)
def test_a_malformed_server_is_refused(server):
    assert validate_custom_mcp_server(server) is False
