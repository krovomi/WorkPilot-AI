"""A tool server's answers to malformed or unknown requests, and its tasks'
odd endings.

`test_tool_server.py` runs the methods a client uses; here a client asks for
something the server does not do (a method, a tool, a resource), sends
parameters of the wrong shape, pings, or stops a task while it runs, and a
tool fails with a protocol error of its own.
"""

from __future__ import annotations

import asyncio

from mcp_tasks import MODERN_VERSION, TASKS_EXTENSION, TaskStore, ToolServer
from mcp_tasks.wire import (
    INVALID_PARAMS,
    METHOD_NOT_FOUND,
    WireError,
    declares_extension,
)

TOOLS = [{"name": "quick", "description": "quick", "inputSchema": {"type": "object"}}]


def _server() -> ToolServer:
    async def call(name, arguments):
        return {"content": [{"type": "text", "text": f"{name} ok"}], "isError": False}

    return ToolServer(
        name="fixture",
        version="1.0.0",
        instructions="fixture",
        tools=TOOLS,
        call=call,
        legacy_versions=("2025-06-18",),
    )


def _modern(params: dict | None = None) -> dict:
    return {
        **(params or {}),
        "_meta": {"io.modelcontextprotocol/protocolVersion": MODERN_VERSION},
    }


def _ask(server, method, params=None):
    return asyncio.run(
        server.handle({"jsonrpc": "2.0", "id": 7, "method": method, "params": params})
    )


def _code(answer: dict) -> int:
    return answer["error"]["code"]


def test_parameters_that_are_not_an_object_are_refused() -> None:
    answer = _ask(_server(), "tools/list", ["not", "an", "object"])
    assert answer == {
        "jsonrpc": "2.0",
        "id": 7,
        "error": {"code": INVALID_PARAMS, "message": "params must be an object"},
    }


def test_a_ping_is_answered_in_both_eras() -> None:
    server = _server()
    assert _ask(server, "ping")["result"] == {}
    modern = _ask(server, "ping", _modern())["result"]
    assert modern["resultType"] == "complete"
    assert modern["_meta"]["io.modelcontextprotocol/serverInfo"]["name"] == "fixture"


def test_an_unknown_method_is_not_found_in_both_eras() -> None:
    server = _server()
    assert _code(_ask(server, "prompts/list")) == METHOD_NOT_FOUND
    assert _code(_ask(server, "prompts/list", _modern())) == METHOD_NOT_FOUND


def test_a_server_without_resources_has_none_to_list() -> None:
    answer = _ask(_server(), "resources/list")
    assert _code(answer) == METHOD_NOT_FOUND
    assert answer["error"]["message"] == "method not found: resources/list"


def test_an_unknown_tool_or_arguments_of_the_wrong_shape_are_refused() -> None:
    server = _server()
    unknown = _ask(server, "tools/call", {"name": "delete_everything"})
    assert unknown["error"] == {
        "code": INVALID_PARAMS,
        "message": "unknown tool delete_everything",
    }
    shapeless = _ask(server, "tools/call", {"name": "quick", "arguments": [1]})
    assert shapeless["error"] == {
        "code": INVALID_PARAMS,
        "message": "arguments must be an object",
    }


def test_capabilities_that_are_not_an_object_declare_no_extension() -> None:
    params = {"_meta": {"io.modelcontextprotocol/clientCapabilities": "tasks"}}
    assert declares_extension(params, TASKS_EXTENSION) is False


def test_a_task_stopped_while_it_runs_stays_cancelled() -> None:
    async def run():
        store = TaskStore()
        started = asyncio.Event()

        async def long_tool():
            started.set()
            await asyncio.Event().wait()
            return {}

        created = store.start(long_tool)
        await started.wait()
        store.cancel(created["taskId"])
        entry = store._entries[created["taskId"]]
        await asyncio.gather(entry.job, return_exceptions=True)
        return store.get(created["taskId"])

    task = asyncio.run(run())
    assert task["status"] == "cancelled"
    assert task["statusMessage"] == "cancelled by the client"


def test_a_tool_that_raises_a_protocol_error_fails_its_task_with_it() -> None:
    async def run():
        store = TaskStore()

        async def refused():
            raise WireError(INVALID_PARAMS, "the app is not launched")

        created = store.start(refused)
        await store._entries[created["taskId"]].job
        return store.get(created["taskId"])

    task = asyncio.run(run())
    assert task["status"] == "failed"
    assert task["statusMessage"] == "the app is not launched"
    assert task["error"]["code"] == INVALID_PARAMS


def test_a_task_that_stops_itself_is_cancelled() -> None:
    async def run():
        store = TaskStore()

        async def gives_up():
            raise asyncio.CancelledError

        created = store.start(gives_up)
        await asyncio.gather(
            store._entries[created["taskId"]].job, return_exceptions=True
        )
        return store.get(created["taskId"])

    assert asyncio.run(run())["status"] == "cancelled"
