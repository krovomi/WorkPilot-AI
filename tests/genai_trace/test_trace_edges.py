"""The GenAI trace at its edges: a tracer that cannot start or fails mid-way, tools that end out of order, clients that keep no attribute, a response closed from another context."""

from __future__ import annotations

import asyncio
import logging
import sys
from collections.abc import AsyncIterator
from types import SimpleNamespace

import pytest
from genai_trace import session
from genai_trace import tracer as tracer_module
from genai_trace.session import AgentTrace, model_call, note_prompt, traced_response
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import (
    InMemorySpanExporter,
)
from opentelemetry.trace import StatusCode


@pytest.fixture
def exporter():
    spans = InMemorySpanExporter()
    provider = TracerProvider()
    provider.add_span_processor(SimpleSpanProcessor(spans))
    tracer_module.use_tracer_for_tests(provider.get_tracer("test"))
    yield spans
    tracer_module.reset()


class Client:
    model = "m-1"
    genai_agent = "coder"

    def provider_name(self) -> str:
        return "openai"


class Slotted:
    """A client that keeps no attribute it was not built with."""

    __slots__ = ("model",)

    def __init__(self) -> None:
        self.model = "m-1"

    def provider_name(self) -> str:
        raise RuntimeError("no provider")


def _block(kind: str, **fields):
    return SimpleNamespace(type=SimpleNamespace(value=kind), **fields)


def _message(*blocks):
    return SimpleNamespace(content=list(blocks))


class FailingTracer:
    """Starts the first ``ok`` spans, then fails."""

    def __init__(self, real, ok: int) -> None:
        self.real, self.ok = real, ok

    def start_span(self, *args, **kwargs):
        if self.ok <= 0:
            raise RuntimeError("exporter down")
        self.ok -= 1
        return self.real.start_span(*args, **kwargs)


# -- tracer -------------------------------------------------------------------


def test_an_endpoint_that_is_not_a_url_turns_spans_off(monkeypatch, caplog):
    monkeypatch.setenv(tracer_module.ENDPOINT_ENV, "ftp://user:pw@host")
    with caplog.at_level(logging.WARNING):
        assert tracer_module._build(None) is None
    assert "spans are off" in caplog.text
    monkeypatch.delenv(tracer_module.ENDPOINT_ENV)
    assert tracer_module._build(None) is None


def test_an_http_endpoint_builds_a_tracer():
    assert tracer_module._build("http://127.0.0.1:4318/v1/traces") is not None


def test_without_the_sdk_spans_are_off(monkeypatch):
    monkeypatch.setitem(
        sys.modules, "opentelemetry.exporter.otlp.proto.http.trace_exporter", None
    )
    assert tracer_module._build("http://127.0.0.1:4318/v1/traces") is None


def test_a_tracer_read_by_another_thread_meanwhile_is_kept(monkeypatch):
    tracer_module.reset()
    mine = object()

    class Racing:
        def __enter__(self):
            tracer_module._tracer = mine  # another thread got there first

        def __exit__(self, *exc):
            return False

    monkeypatch.setattr(tracer_module, "_lock", Racing())
    try:
        assert tracer_module.get_tracer() is mine
    finally:
        tracer_module._tracer = tracer_module._UNREAD


# -- one response ---------------------------------------------------------------


def test_a_tracer_that_cannot_start_the_agent_span_leaves_no_span(exporter):
    trace = AgentTrace(Client(), FailingTracer(tracer_module.get_tracer(), 0), None)
    assert trace.span is None
    trace.observe(_message(_block("tool_use", tool_name="Read", tool_id="t1")))
    trace.observe(_message(_block("tool_result", tool_use_id="t1")))
    trace.model_call(None, None)
    trace.finish(None)
    assert exporter.get_finished_spans() == ()


def test_tools_ended_without_their_id_and_after_everything_closed(exporter):
    trace = AgentTrace(Client(), tracer_module.get_tracer(), None)
    trace.observe(
        _message(
            _block("thinking"),
            _block("tool_use", tool_name="Read", tool_id="t1"),
            _block("tool_result", tool_use_id=None),
            _block("tool_result", tool_use_id="never-opened"),
        )
    )
    trace.finish(None)
    names = [s.name for s in exporter.get_finished_spans()]
    assert names == ["execute_tool Read", "invoke_agent coder"]
    tool = exporter.get_finished_spans()[0]
    assert tool.status.status_code is not StatusCode.ERROR


def test_a_message_that_cannot_be_read_is_passed_over():
    class Unreadable:
        @property
        def content(self):
            raise RuntimeError("stream broken")

    trace = AgentTrace(Client(), None, None)
    trace.observe(Unreadable())
    assert trace.output_chars == 0


def test_a_chat_span_that_cannot_start_does_not_stop_the_build(exporter):
    trace = AgentTrace(Client(), FailingTracer(tracer_module.get_tracer(), 1), None)
    assert trace.span is not None
    trace.model_call(None, "main")
    trace.finish(None)
    assert [s.name for s in exporter.get_finished_spans()] == ["invoke_agent coder"]


def test_open_tools_are_closed_as_unfinished(exporter):
    trace = AgentTrace(Client(), tracer_module.get_tracer(), None)
    trace.observe(_message(_block("tool_use", tool_name="Bash", tool_id="t1")))
    trace._tools["t2"] = None  # a tool whose span could not start
    trace._tool_order.append("t2")
    trace.finish(None)
    [tool] = [s for s in exporter.get_finished_spans() if s.name.startswith("execute")]
    assert tool.attributes["workpilot.tool.unfinished"] is True
    assert trace._tools == {}


def test_an_agent_span_that_cannot_end_does_not_stop_the_build(exporter):
    trace = AgentTrace(Client(), tracer_module.get_tracer(), None)

    class Broken:
        def set_attributes(self, _attrs):
            raise RuntimeError("exporter down")

    trace.span = Broken()
    trace.finish(None)  # no exception


def test_a_session_total_of_zeros_is_no_report():
    client = Client()
    client.last_usage = {"input_tokens": 0, "output_tokens": 0}
    trace = AgentTrace(client, None, None)
    trace.finish(None)
    assert client.genai_estimate is not None


def test_a_client_that_keeps_no_attribute_is_traced_anyway():
    client = Slotted()
    note_prompt(client, "a prompt")
    trace = AgentTrace(client, None, None)
    assert trace.provider == "unknown"
    trace.finish(None)  # the estimate cannot be kept: no exception


def test_a_model_call_outside_a_response_is_ignored():
    model_call(None)


async def test_a_response_closed_from_another_context_restores_the_parent(
    exporter,
):
    class Streaming(Client):
        async def stream(self) -> AsyncIterator[str]:
            yield "first"
            yield "second"

    Streaming.receive_response = traced_response(Streaming.stream)
    client = Streaming()
    stream = client.receive_response()
    assert await stream.__anext__() == "first"
    assert session._current.get() is not None
    # Closed by another task, so in another context than the one it opened in.
    await asyncio.create_task(stream.aclose())
    assert client._genai_active is False
    assert [s.name for s in exporter.get_finished_spans()] == ["invoke_agent coder"]
