"""The client factory on its edges: the project cache, the hooks, the project
MCP file, the provider chain, the subagent roster and the launch traces."""

from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from core import client

# ---------------------------------------------------------------------------
# Project index cache
# ---------------------------------------------------------------------------


@pytest.fixture
def cache(monkeypatch):
    store: dict = {}
    loads = []

    def load(project_dir):
        loads.append(project_dir)
        return {"loaded": len(loads)}

    monkeypatch.setattr(client, "_PROJECT_INDEX_CACHE", store)
    monkeypatch.setattr(client, "load_project_index", load)
    monkeypatch.setattr(client, "detect_project_capabilities", lambda _i: {"x": True})
    monkeypatch.setenv("DEBUG", "1")
    return store, loads


def test_the_cache_misses_hits_then_expires(tmp_path, cache, capsys):
    store, loads = cache
    client._get_cached_project_data(tmp_path)
    assert "Cache MISS" in capsys.readouterr().out
    index, _caps = client._get_cached_project_data(tmp_path)
    assert "Cache HIT" in capsys.readouterr().out
    index["loaded"] = "changed by a caller"
    assert client._get_cached_project_data(tmp_path)[0] == {"loaded": 1}

    key = next(iter(store))
    old = time.time() - client._CACHE_TTL_SECONDS - 1
    store[key] = (*store[key][:2], old)
    assert client._get_cached_project_data(tmp_path)[0] == {"loaded": 2}
    assert "Cache EXPIRED" in capsys.readouterr().out


def test_a_cache_filled_by_another_thread_meanwhile_wins(
    tmp_path, cache, monkeypatch, capsys
):
    store, _loads = cache
    key = str(tmp_path.resolve())

    def load(_project_dir):
        store[key] = ({"from": "other thread"}, {}, time.time())
        return {"from": "this thread"}

    monkeypatch.setattr(client, "load_project_index", load)
    assert client._get_cached_project_data(tmp_path)[0] == {"from": "other thread"}
    assert "populated by another thread" in capsys.readouterr().out


# ---------------------------------------------------------------------------
# SDK compatibility
# ---------------------------------------------------------------------------


def test_options_support_without_the_sdk(monkeypatch):
    monkeypatch.setattr(client, "ClaudeAgentOptions", None)
    assert client._claude_options_supports("effort") is False


def test_options_support_on_a_plain_class(monkeypatch):
    class Named:
        def __init__(self, effort=None):
            pass

    class Open:
        def __init__(self, **kwargs):
            pass

    monkeypatch.setattr(client, "ClaudeAgentOptions", Named)
    assert client._claude_options_supports("effort") is True
    assert client._claude_options_supports("unknown") is False
    monkeypatch.setattr(client, "ClaudeAgentOptions", Open)
    assert client._claude_options_supports("anything") is True


def test_options_support_when_the_signature_cannot_be_read(monkeypatch):
    import inspect

    class Named:
        def __init__(self, effort=None):
            pass

    def unreadable(_obj):
        raise ValueError("no signature")

    monkeypatch.setattr(client, "ClaudeAgentOptions", Named)
    monkeypatch.setattr(inspect, "signature", unreadable)
    assert client._claude_options_supports("effort") is False


@pytest.mark.parametrize(
    ("base_url", "anthropic"),
    [
        (None, True),
        ("https://api.anthropic.com/v1", True),
        ("https://proxy.example.com", False),
        ("http://[::1", False),
    ],
)
def test_is_the_base_url_anthropic_s_api(base_url, anthropic):
    assert client._is_anthropic_api(base_url) is anthropic


def test_an_unknown_sdk_message_type_does_not_end_the_session(monkeypatch):
    import claude_agent_sdk._internal.message_parser as parser

    def original(data):
        if data.get("type") == "boom":
            raise RuntimeError("parser bug")
        if data.get("type") == "fine":
            return "parsed"
        raise RuntimeError(f"Unknown message type: {data.get('type')}")

    monkeypatch.setattr(client, "_original_parse_message", original)
    assert parser.parse_message({"type": "fine"}) == "parsed"
    skipped = parser.parse_message({"type": "rate_limit_event"})
    assert skipped.subtype == "rate_limit_event"
    with pytest.raises(RuntimeError, match="parser bug"):
        parser.parse_message({"type": "boom"})


# ---------------------------------------------------------------------------
# Session hooks
# ---------------------------------------------------------------------------


def test_the_guardrails_hook_passes_the_project_root(tmp_path, monkeypatch):
    seen = {}

    async def guard(input_data, tool_use_id, context, *, project_root):
        seen["root"] = project_root
        return {"ok": True}

    monkeypatch.setattr(client, "_raw_guardrails_hook", guard)
    hook = client._make_guardrails_hook(tmp_path)
    assert asyncio.run(hook({"tool_name": "Bash"})) == {"ok": True}
    assert seen["root"] == tmp_path


@pytest.mark.parametrize(
    "input_data", [{"trigger": "manual", "session_id": "s"}, "not a dict"]
)
def test_the_pre_compact_hook_only_logs(tmp_path, input_data):
    hook = client._make_pre_compact_hook(tmp_path)
    assert asyncio.run(hook(input_data)) == {}


def test_the_pre_compact_hook_survives_its_own_logging(tmp_path, monkeypatch):
    def broken(*_a, **_k):
        raise RuntimeError("handler down")

    monkeypatch.setattr(client.logger, "info", broken)
    assert asyncio.run(client._make_pre_compact_hook(tmp_path)({})) == {}


def test_the_stop_hook_ends_a_live_debugger_session(tmp_path, monkeypatch):
    from agents import debugger_store

    ended = []
    monkeypatch.setattr(
        debugger_store, "session_exists", lambda name: name == tmp_path.name
    )
    monkeypatch.setattr(debugger_store, "deactivate", ended.append)
    assert asyncio.run(client._make_stop_hook(tmp_path)({"session_id": "s"})) == {}
    assert ended == [tmp_path.name]


def test_the_stop_hook_survives_logging_and_the_debugger_failing(tmp_path, monkeypatch):
    from agents import debugger_store

    def broken(*_a, **_k):
        raise RuntimeError("down")

    monkeypatch.setattr(client.logger, "info", broken)
    monkeypatch.setattr(debugger_store, "session_exists", broken)
    assert asyncio.run(client._make_stop_hook(tmp_path)("not a dict")) == {}


# ---------------------------------------------------------------------------
# The project's MCP settings
# ---------------------------------------------------------------------------


def _env(tmp_path: Path, text: str) -> Path:
    env = tmp_path / ".workpilot" / ".env"
    env.parent.mkdir(parents=True, exist_ok=True)
    env.write_text(text, encoding="utf-8")
    return tmp_path


def test_the_mcp_file_keeps_only_mcp_keys(tmp_path):
    good = {"id": "s", "name": "Docs", "type": "command", "command": "npx"}
    project = _env(
        tmp_path,
        "# a comment\n\nCONTEXT7_ENABLED='false'\nAGENT_MCP_coder_ADD=context7\n"
        "OTHER=1\nnot a pair\n"
        f"CUSTOM_MCP_SERVERS={json.dumps([good, {'id': ''}])}\n",
    )
    config = client.load_project_mcp_config(project)
    assert config == {
        "CONTEXT7_ENABLED": "false",
        "AGENT_MCP_coder_ADD": "context7",
        "CUSTOM_MCP_SERVERS": [good],
    }


@pytest.mark.parametrize("value", ['{"id": "x"}', "[not json"])
def test_custom_servers_that_are_not_a_json_list_are_dropped(tmp_path, value):
    project = _env(tmp_path, f"CUSTOM_MCP_SERVERS={value}\n")
    assert client.load_project_mcp_config(project) == {"CUSTOM_MCP_SERVERS": []}


def test_an_unreadable_mcp_file_gives_no_settings(tmp_path, monkeypatch):
    import builtins

    project = _env(tmp_path, "CONTEXT7_ENABLED=true\n")

    def locked(*_a, **_k):
        raise PermissionError("locked")

    monkeypatch.setattr(builtins, "open", locked)
    assert client.load_project_mcp_config(project) == {}


def test_electron_mcp_is_off_unless_asked(monkeypatch):
    monkeypatch.delenv("ELECTRON_MCP_ENABLED", raising=False)
    assert client.is_electron_mcp_enabled() is False
    monkeypatch.setenv("ELECTRON_MCP_ENABLED", "TRUE")
    assert client.is_electron_mcp_enabled() is True


def test_an_unreadable_claude_md_is_none(tmp_path, monkeypatch):
    (tmp_path / "CLAUDE.md").write_text("rules", encoding="utf-8")

    def locked(self, *_a, **_k):
        raise PermissionError("locked")

    monkeypatch.setattr(Path, "read_text", locked)
    assert client.load_claude_md(tmp_path) is None


def test_the_brain_and_uiux_tool_names_are_tuples():
    assert isinstance(client._brain_mcp_tools(), tuple)
    assert isinstance(client._uiux_mcp_tools(), tuple)


# ---------------------------------------------------------------------------
# Claude transcripts
# ---------------------------------------------------------------------------


def test_a_transcript_is_found_by_its_session_id(tmp_path):
    (tmp_path / "projects" / "-home-x").mkdir(parents=True)
    (tmp_path / "projects" / "-home-x" / "abc.jsonl").write_text("", encoding="utf-8")
    assert client._claude_transcript_exists("abc", str(tmp_path)) is True
    assert client._claude_transcript_exists("other", str(tmp_path)) is False
    assert client._claude_transcript_exists("../abc", str(tmp_path)) is False


def test_a_transcript_folder_that_cannot_be_listed(tmp_path, monkeypatch):
    def broken(self, _pattern):
        raise OSError("stale handle")

    monkeypatch.setattr(Path, "glob", broken)
    assert client._claude_transcript_exists("abc", str(tmp_path)) is False


# ---------------------------------------------------------------------------
# Feed traces
# ---------------------------------------------------------------------------


class _Feed:
    def __init__(self, spec_dir: Path) -> None:
        self.spec_dir = spec_dir
        self.info: list[str] = []
        self.warnings: list[str] = []

    def log_info(self, text: str) -> None:
        self.info.append(text)

    def log_warning(self, text: str) -> None:
        self.warnings.append(text)


@pytest.fixture
def feed(tmp_path, monkeypatch):
    import task_logger

    logger = _Feed(tmp_path)
    monkeypatch.setattr(task_logger, "get_task_logger", lambda: logger)
    return logger


@pytest.mark.parametrize(
    ("trust", "says"), [("untrusted", "marked untrusted"), ("undecided", "/trust")]
)
def test_pi_trust_is_reported_on_the_card(tmp_path, feed, trust, says):
    client._trace_pi_trust(tmp_path, trust)
    assert says in feed.info[0]


def test_pi_trust_without_a_task_is_only_logged(feed):
    client._trace_pi_trust(None, "undecided")
    assert feed.info == []


def test_a_context_switch_with_an_unreadable_state_starts_over(tmp_path, feed):
    (tmp_path / client.LLM_CONTEXT_STATE_FILE).write_text("{broken", encoding="utf-8")
    client._log_llm_context_switch(tmp_path, "claude", "m", "high")
    assert feed.info[0].startswith("▶️ Initial LLM context")


def test_a_context_switch_without_a_feed(tmp_path, monkeypatch):
    import task_logger

    def broken():
        raise RuntimeError("no logger")

    monkeypatch.setattr(task_logger, "get_task_logger", broken)
    client._log_llm_context_switch(tmp_path, "claude", "m", "high")
    assert (
        json.loads(
            (tmp_path / client.LLM_CONTEXT_STATE_FILE).read_text(encoding="utf-8")
        )["provider"]
        == "claude"
    )


@pytest.fixture
def first_report(monkeypatch):
    import os_sandbox
    from core import task_event

    monkeypatch.setattr(os_sandbox, "first_report", lambda *_a: {"state": "x"})
    monkeypatch.setattr(
        task_event.TaskEventEmitter,
        "from_spec_dir",
        classmethod(lambda cls, _d: SimpleNamespace(emit=lambda *_a: None)),
    )
    return os_sandbox


def _sandbox(state: str):
    return SimpleNamespace(state=state, summary=lambda: f"state {state}")


def test_an_isolated_sandbox_is_news_a_bare_one_a_warning(tmp_path, feed, first_report):
    client._report_sandbox(tmp_path, "claude", _sandbox(first_report.ISOLATED))
    client._report_sandbox(tmp_path, "claude", _sandbox("none"))
    assert feed.info and feed.warnings


def test_a_sandbox_report_without_a_task(feed, first_report):
    client._report_sandbox(None, "claude", _sandbox("none"))
    assert feed.info == feed.warnings == []


def test_the_thinking_level_is_optional(monkeypatch):
    import phase_config

    def broken(_budget):
        raise ValueError("unknown budget")

    monkeypatch.setattr(phase_config, "thinking_level_from_budget", broken)
    assert client._thinking_level(1000) is None


# ---------------------------------------------------------------------------
# The active provider
# ---------------------------------------------------------------------------


@pytest.fixture
def no_selection(monkeypatch):
    import provider_selection

    for name in ("SELECTED_LLM_PROVIDER", "AUTO_CLAUDE_PROVIDER"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(provider_selection, "get_selected_provider", lambda: None)
    return provider_selection


def test_the_ui_selection_is_mapped(no_selection, monkeypatch):
    monkeypatch.setattr(no_selection, "get_selected_provider", lambda: "Anthropic")
    assert client._resolve_active_provider(None) == (
        client._PROVIDER_ALIASES.get("anthropic", "anthropic"),
        True,
    )


def test_a_failing_ui_selection_falls_through(no_selection, monkeypatch):
    def broken():
        raise OSError("ipc down")

    monkeypatch.setattr(no_selection, "get_selected_provider", broken)
    assert client._resolve_active_provider(None) == (client._DEFAULT_PROVIDER, False)


def test_the_task_metadata_of_a_parent_folder_names_the_provider(
    tmp_path, no_selection
):
    spec = tmp_path / "specs" / "001-x"
    spec.mkdir(parents=True)
    (tmp_path / "task_metadata.json").write_text(
        '{"provider": "copilot"}', encoding="utf-8"
    )
    assert client._resolve_active_provider(spec) == (
        client._PROVIDER_ALIASES["copilot"],
        True,
    )


def test_unreadable_metadata_and_env_fall_back_to_the_default(
    tmp_path, no_selection, monkeypatch
):
    (tmp_path / "task_metadata.json").write_text("[not json", encoding="utf-8")
    assert client._locked_task_provider(tmp_path) is None
    env = tmp_path / ".workpilot" / ".env"
    env.parent.mkdir()
    env.write_text("AI_PROVIDER=copilot\n", encoding="utf-8")
    import builtins

    real_open = builtins.open

    def guarded(path, *args, **kwargs):
        if str(path).endswith(".env"):
            raise PermissionError("locked")
        return real_open(path, *args, **kwargs)

    monkeypatch.setattr(builtins, "open", guarded)
    assert client._resolve_active_provider(tmp_path) == (
        client._DEFAULT_PROVIDER,
        False,
    )


def test_a_project_env_in_a_parent_folder_names_the_provider(tmp_path, no_selection):
    env = tmp_path / ".workpilot" / ".env"
    env.parent.mkdir()
    env.write_text("# x\nAI_PROVIDER='copilot'\n", encoding="utf-8")
    spec = tmp_path / ".workpilot" / "specs" / "001-x"
    spec.mkdir(parents=True)
    assert client._resolve_active_provider(spec) == ("copilot", True)


# ---------------------------------------------------------------------------
# The subagent roster
# ---------------------------------------------------------------------------


def test_the_roster_keeps_one_shape_and_drops_the_unnamed():
    from core.agent_client import SubagentDefinition

    ready = SubagentDefinition(
        description="ready", prompt="p", tools=[], model="inherit"
    )
    sdk_like = SimpleNamespace(
        description="sdk", prompt="q", tools=None, model="sonnet"
    )
    roster = client._portable_roster(
        {
            "ready": ready,
            "dict": {"description": "d", "tools": ["Read"], "model": "gpt-x"},
            "sdk": sdk_like,
            "nameless": {"description": "  "},
            "odd": 42,
        }
    )
    assert set(roster) == {"ready", "dict", "sdk"}
    assert roster["ready"] is ready
    assert roster["dict"].model == "gpt-x"
    assert roster["sdk"].model == "inherit"


# ---------------------------------------------------------------------------
# What a Claude session runs with
# ---------------------------------------------------------------------------


def test_the_summary_names_every_workpilot_server_and_qa_capabilities(tmp_path, capsys):
    client._print_session_summary(
        tmp_path,
        tmp_path / "settings.json",
        has_worktree_permissions=False,
        max_thinking_tokens=None,
        required_servers={"brain", "uiux"},
        workpilot_tools_enabled=False,
        agent_type="qa_reviewer",
        project_capabilities={"is_web": True, "has_api": True, "is_cli": False},
    )
    out = capsys.readouterr().out
    assert "workpilot-brain" in out and "workpilot-uiux" in out
    assert "Project capabilities: web, api" in out


def test_the_brain_uiux_and_verify_servers_are_wired(tmp_path, monkeypatch):
    import verify
    from brain import runtime
    from uiux import integration

    monkeypatch.setattr(runtime, "task_ref", lambda project, spec: f"task:{spec.name}")
    monkeypatch.setattr(
        runtime, "mcp_server_config", lambda *, task, project_dir: {"brain": task}
    )
    monkeypatch.setattr(
        integration, "mcp_server_config", lambda project: {"uiux": True}
    )
    monkeypatch.setattr(
        verify,
        "mcp_server_config",
        lambda project, spec, *, keep_apps: {"keep": keep_apps},
    )
    spec = tmp_path / "001-x"
    servers = client._workpilot_servers(
        {"brain", "uiux", "verify"}, tmp_path, spec, workpilot_tools_enabled=False
    )
    assert servers == {
        runtime.SERVER_KEY: {"brain": "task:001-x"},
        integration.SERVER_KEY: {"uiux": True},
        "workpilot-verify": {"keep": True},
    }


def test_a_client_that_refuses_trace_names_still_runs(tmp_path):
    class Frozen:
        __slots__ = ()

    client._name_for_traces(Frozen(), "coder", tmp_path)
