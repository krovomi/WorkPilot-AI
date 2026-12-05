"""The harness at its edges: prices that cannot be read, tools that fail, usage that is not an object, delegations that go wrong, replays that do not hold."""

from __future__ import annotations

import asyncio
import dataclasses
import json
from pathlib import Path
from types import SimpleNamespace

import harness.application.subagents as subagents_module
import pytest
from harness.application import budget, replay
from harness.application.delegation import run_delegation
from harness.application.loop import _together
from harness.application.subagents import bind_contract, make_subagent_result_hook
from harness.domain import CallUsage, UsageLedger
from harness.domain.evals import CachedInput, SentRequest, regressions
from harness.domain.usage import (
    from_eval_counts,
    from_flat_cached_input,
    from_step_tokens,
)
from harness.ports import ToolCall, ToolResult
from harness.tools.code_search import _count, execute_tool

# -- budget ---------------------------------------------------------------------------


def test_a_price_catalog_that_fails_gives_no_price(monkeypatch):
    import cost_intelligence.catalog as catalog

    class Broken:
        def get_pricing(self, *_args):
            raise RuntimeError("catalog unreadable")

    monkeypatch.setattr(catalog, "PricingCatalog", Broken)
    assert budget.prices_for("anthropic", "claude") is None


def test_a_client_that_cannot_name_its_provider_is_still_capped(monkeypatch):
    monkeypatch.setenv(budget.BUDGET_ENV, "3")

    class Partial:
        model = None

        def provider_name(self):
            raise AttributeError("not set up")

    capped = budget.budget_for(Partial())
    assert capped is not None and capped.cap_usd == 3.0 and not capped.measurable


# -- the loop -------------------------------------------------------------------------


def test_a_tool_that_raises_is_that_calls_result():
    class Port:
        provider = "fake"

        async def execute(self, call):
            if call.name == "boom":
                raise RuntimeError("disk gone")
            return ToolResult("ok")

    calls = [ToolCall("1", "read_file", {}), ToolCall("2", "boom", {})]
    results = asyncio.run(_together(Port(), calls))
    assert results[0].text == "ok" and not results[0].is_error
    assert results[1].text == "boom failed: disk gone" and results[1].is_error


# -- usage and the ledger ---------------------------------------------------------------


@pytest.mark.parametrize(
    "read", [from_flat_cached_input, from_step_tokens, from_eval_counts]
)
def test_usage_that_is_not_an_object_is_nothing(read):
    assert read(None) is None and read(["tokens"]) is None


def test_the_ledger_sums_reasoning_it_was_told():
    ledger = UsageLedger()
    assert ledger.reasoning is None
    ledger.record(CallUsage(10, None, None, 2, reasoning=5))
    ledger.record(CallUsage(10, None, None, 2, reasoning=None))
    assert ledger.reasoning == 5


# -- evals -------------------------------------------------------------------------------


def test_a_measure_or_a_shape_gone_from_the_replay_is_a_regression():
    baseline = {"calls": 3, "profiles": {"blocks": {}, "token_prefix": {}}}
    current = {"profiles": {"blocks": {}}}
    found = regressions(current, baseline)
    assert "calls: no longer measured" in found
    assert "profile 'token_prefix': in the baseline, not replayed" in found


# -- the code search tool ------------------------------------------------------------------


def test_a_count_sent_as_a_boolean_is_not_a_count():
    assert _count(True) is None and _count("4") == 4 and _count("x") is None


def test_another_tool_is_not_run_as_search_code(tmp_path: Path):
    with pytest.raises(KeyError):
        asyncio.run(execute_tool("read_file", {}, tmp_path, 1_000))


# -- delegation ------------------------------------------------------------------------------


class _Child:
    def __init__(self, messages, fail_after: bool = False):
        self._messages = messages
        self._fail_after = fail_after
        self.usage_ledger = None
        self.frozen = None

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_exc):
        return False

    def _freeze_tools(self, tools):
        self.frozen = tools

    async def query(self, task):
        self.task = task

    async def receive_response(self):
        for message in self._messages:
            yield message
        if self._fail_after:
            raise RuntimeError("connection lost")


class _Parent:
    def __init__(self, child=None, spawn_error: Exception | None = None):
        self.agents = {
            "tester": SimpleNamespace(prompt="You test.", tools=["Read"], model="small")
        }
        self._child = child
        self._spawn_error = spawn_error
        self.returns = []
        self.usage_ledger = None
        self._project_dir = "/p"

    def spawn_child(self):
        if self._spawn_error is not None:
            raise self._spawn_error
        return self._child

    def _record_subagent_return(self, report):
        self.returns.append(report)


def _message(role, *blocks):
    return SimpleNamespace(
        role=role, content=[SimpleNamespace(type="text", text=t) for t in blocks]
    )


def test_a_child_that_cannot_start_is_a_result():
    parent = _Parent(spawn_error=RuntimeError("no slot"))
    text = asyncio.run(run_delegation(parent, {"agent": "tester", "task": "run"}))
    assert text == "Delegation to 'tester' failed before it started: no slot"


def test_a_child_that_fails_after_answering_keeps_its_answer():
    child = _Child(
        [
            _message("assistant", "All green."),
            SimpleNamespace(role=None, content=[]),
            _message("assistant", ""),
        ],
        fail_after=True,
    )
    parent = _Parent(child)
    seen = []
    text = asyncio.run(
        run_delegation(
            parent, {"agent": "tester", "task": "run"}, started=lambda: seen.append(1)
        )
    )
    assert seen == [1]
    assert "All green." in text and "connection lost" not in text
    assert child.model == "small" and child.frozen == []
    assert len(parent.returns) == 1


# -- sub-agent results ---------------------------------------------------------------------


def test_a_definition_whose_prompt_is_not_text_is_passed_on():
    roster = {"a": {"prompt": None}, "b": SimpleNamespace(prompt="x")}
    bound = bind_contract(roster)
    assert bound["a"] == {"prompt": None} and bound["b"] is roster["b"]


def test_a_result_hook_that_fails_leaves_the_output(monkeypatch):
    def broken(*_args, **_kwargs):
        raise RuntimeError("cannot measure")

    monkeypatch.setattr(subagents_module, "receive_result", broken)
    hook = make_subagent_result_hook(None)
    data = {"tool_name": "Agent", "tool_response": {"content": "done"}}
    assert asyncio.run(hook(data)) == {}


def test_a_result_given_as_bare_text_is_replaced_by_bare_text():
    hook = make_subagent_result_hook(None)
    data = {"tool_name": "Task", "tool_response": "All green.", "tool_input": "x"}
    updated = asyncio.run(hook(data))["hookSpecificOutput"]["updatedToolOutput"]
    assert isinstance(updated, str) and "All green." in updated


# -- replay ------------------------------------------------------------------------------------


def _scenario_file(tmp_path: Path, **changes) -> Path:
    raw = {
        "format": replay.FORMAT,
        "id": "tiny",
        "model": "m",
        "files": {"a.py": "x = 1\n"},
        "sessions": [{"subtask": "Read a", "turns": [{"text": "done"}]}],
    }
    raw.update(changes)
    path = tmp_path / "tiny.json"
    path.write_text(json.dumps(raw), encoding="utf-8")
    return path


@pytest.mark.parametrize(
    ("changes", "words"),
    [
        ({"format": 0}, "expected"),
        ({"id": "other"}, "is not the file's stem"),
        ({"sessions": []}, "a scenario has sessions"),
        ({"files": {"a.py": 3}}, "a text is a string"),
        ({"files": {"a.py": [{"line": "x"}]}}, "a text part is"),
        (
            {
                "sessions": [
                    {"subtask": "s", "turns": [{"calls": [{"tool": "run_command"}]}]}
                ]
            },
            "never run",
        ),
    ],
)
def test_a_scenario_that_does_not_hold_is_refused(tmp_path: Path, changes, words):
    with pytest.raises(ValueError, match=words):
        replay.load_scenario(_scenario_file(tmp_path, **changes))


def test_a_scenario_file_stays_in_its_project(tmp_path: Path):
    scenario = replay.load_scenario(_scenario_file(tmp_path))
    assert scenario.files == {"a.py": "x = 1\n"}
    escaping = dataclasses.replace(scenario, files={"../out.py": "x"})
    with pytest.raises(ValueError, match="stays in its project"):
        replay.materialize(escaping, tmp_path / "root")


def test_an_unknown_usage_format_is_refused(tmp_path: Path):
    path = tmp_path / "profiles.json"
    path.write_text(
        json.dumps({"x": {"cache": "none", "usage_format": "xml"}}), encoding="utf-8"
    )
    with pytest.raises(ValueError, match="unknown usage format"):
        replay.load_profiles(path)


def test_usage_without_cache_numbers_carries_none():
    usage = replay._as_split_cache(CachedInput(100, None, None), 5)
    assert usage == {"input_tokens": 100, "output_tokens": 5}


def test_a_spill_marker_with_nothing_spilled_is_refused():
    with pytest.raises(ValueError, match="names a spilled output"):
        replay._resolve({"path": replay.SPILL_PATH}, {})


def test_a_tool_that_raises_is_a_tool_error():
    class Executor:
        async def execute(self, _tool, _arguments):
            raise OSError("gone")

    call = replay.Call("read_file", {}, None)
    assert asyncio.run(replay._result(Executor(), call, {})) == "Tool error: gone"


def test_a_prefix_rewritten_outside_a_clearing_is_counted():
    run = replay._Run(project="/p")
    big = "x" * 40_000
    run.requests = [
        SentRequest((big, "a"), 0, 1, False),
        SentRequest(("y" * 40_000, "b"), 0, 1, False),
    ]
    run.outputs = [10, 10]
    profiles = replay.load_profiles(Path(__file__).parent / "replay" / "profiles.json")
    metrics = replay._ledger_metrics(run, profiles["blocks"])
    assert metrics["prefix_rewrites_outside_clearing"] == 1


def test_a_baseline_is_written_then_read(tmp_path: Path):
    path = tmp_path / "tiny.baseline.json"
    replay.write_baseline(path, "tiny", {"calls": 2})
    assert replay.read_baseline(path) == {"calls": 2}
    assert path.read_bytes().endswith(b"}\n")
