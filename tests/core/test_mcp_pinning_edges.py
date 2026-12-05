"""MCP pin verdicts and probes when the configuration, the pins or the server fail."""

from __future__ import annotations

import pytest
from core import mcp_pinning
from mcp_pins import APPROVED, PinError, ToolSnapshot, Verdict


@pytest.fixture(autouse=True)
def _fresh_probes():
    mcp_pinning._reset_probe_cache()
    yield
    mcp_pinning._reset_probe_cache()


def test_unreadable_settings_and_pins_give_an_unknown_verdict(
    tmp_path, monkeypatch, capsys
):
    def no_config(_project):
        raise ValueError("bad .env")

    def no_pins(*_a, **_k):
        raise PinError("unreadable", "pins file damaged")

    monkeypatch.setattr(mcp_pinning, "_configured", no_config)
    monkeypatch.setattr(mcp_pinning, "reconcile", no_pins)
    verdicts = mcp_pinning.pin_verdicts(tmp_path, [({"id": "docs"}, [])])
    assert verdicts["docs"].status == "unknown"
    assert "MCP server 'docs' unknown" in capsys.readouterr().out


def test_a_first_use_pin_is_announced(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(mcp_pinning, "_configured", lambda _p: [])
    monkeypatch.setattr(
        mcp_pinning,
        "reconcile",
        lambda _p, cfg, *_a, **_k: Verdict(cfg["id"], APPROVED, detail="first use"),
    )
    tools = [ToolSnapshot("search", "find things")]
    mcp_pinning.pin_verdicts(tmp_path, [({"id": "docs"}, tools)])
    assert "pinned on first use" in capsys.readouterr().out


def test_the_configured_servers_come_from_the_mcp_tools(tmp_path, monkeypatch):
    from core import mcp_tools

    monkeypatch.setattr(
        mcp_tools, "load_mcp_server_configs", lambda project: [{"id": project}]
    )
    assert mcp_pinning._configured(tmp_path) == [{"id": str(tmp_path)}]


def test_a_probe_answers_from_its_cache_then_survives_a_failure(tmp_path, monkeypatch):
    calls = []

    async def listed(cfg, _project):
        calls.append(cfg["id"])
        if cfg["id"] == "down":
            raise OSError("cannot start")
        return [ToolSnapshot("t", "d")]

    monkeypatch.setattr(mcp_pinning, "_list", listed)
    cfg = {"id": "docs", "type": "command", "command": "npx"}
    first = mcp_pinning.probe_tools(tmp_path, cfg)
    assert mcp_pinning.probe_tools(tmp_path, cfg) == first
    assert calls == ["docs"]
    assert mcp_pinning.probe_tools(tmp_path, {**cfg, "id": "down"}) is None
