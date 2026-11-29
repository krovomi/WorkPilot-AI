"""The parts of the AI-enhanced analyzer the command-line test does not reach:
each analyzer's prompt and default, the parser's fallbacks, the summary, an
expired cache, an empty project's cost and the client without its SDK."""

from __future__ import annotations

import os
import time

import pytest
from runners.ai_analyzer import analyzers, claude_client
from runners.ai_analyzer import runner as runner_module
from runners.ai_analyzer.cache_manager import CacheManager
from runners.ai_analyzer.cost_estimator import CostEstimator
from runners.ai_analyzer.models import AnalysisResult
from runners.ai_analyzer.result_parser import ResultParser
from runners.ai_analyzer.summary_printer import SummaryPrinter

INDEX = {
    "services": {
        "api": {
            "api": {
                "routes": [
                    {"methods": ["GET"], "path": "/users", "file": "api/users.py"}
                ]
            },
            "database": {"models": {"User": {}, "Order": {}}},
        }
    }
}


# --- analyzers -----------------------------------------------------------------


def test_the_relationships_prompt_names_routes_and_models() -> None:
    analyzer = analyzers.AnalyzerFactory.create("code_relationships", INDEX)
    prompt = analyzer.get_prompt()
    assert "['GET'] /users (in api/users.py)" in prompt
    assert "  - User" in prompt
    assert "  - Order" in prompt
    assert analyzer.get_default_result() == {"score": 0, "relationships": []}


def test_the_relationships_prompt_needs_a_service() -> None:
    analyzer = analyzers.AnalyzerFactory.create("code_relationships", {"services": {}})
    assert analyzer.get_first_service() is None
    with pytest.raises(ValueError, match="No services found"):
        analyzer.get_prompt()


@pytest.mark.parametrize(
    ("name", "word", "default"),
    [
        ("business_logic", "business logic", {"score": 0, "workflows": []}),
        ("architecture", "architecture", {"score": 0, "architecture_style": "unknown"}),
    ],
)
def test_each_analyzer_has_its_prompt_and_default(name, word, default) -> None:
    analyzer = analyzers.AnalyzerFactory.create(name, INDEX)
    assert word in analyzer.get_prompt().lower()
    assert analyzer.get_default_result() == default


def test_an_unknown_analyzer_is_refused() -> None:
    with pytest.raises(ValueError, match="Unknown analyzer: telepathy"):
        analyzers.AnalyzerFactory.create("telepathy", INDEX)


# --- parser --------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("response", "expected"),
    [
        ("", {"score": 0}),
        ('Here:\n```json\n{"score": 7}\n```', {"score": 7}),
        (
            "```json\n{broken}\n```",
            {"score": 0, "_raw_response": "```json\n{broken}\n```"},
        ),
        (
            "prefix {not: json} suffix",
            {"score": 0, "_raw_response": "prefix {not: json} suffix"},
        ),
        ("no json at all", {"score": 0, "_raw_response": "no json at all"}),
    ],
)
def test_the_parser_falls_back_step_by_step(response, expected) -> None:
    assert ResultParser.parse_json_response(response, {"score": 0}) == expected


# --- summary ----------------------------------------------------------------------------


def test_an_error_is_the_whole_summary(capsys) -> None:
    SummaryPrinter.print_summary({"error": "no token", "security": {}})
    out = capsys.readouterr().out
    assert "✗ Error: no token" in out
    assert "Overall Score" not in out


def test_the_summary_lists_the_first_findings(capsys) -> None:
    SummaryPrinter.print_summary(
        {
            "overall_score": 61,
            "security": {
                "score": 40,
                "vulnerabilities": [
                    {"severity": "high", "type": "SQL injection"},
                    {},
                    {"type": "XSS"},
                    {"type": "fourth, not shown"},
                ],
            },
            "performance": {
                "score": 70,
                "bottlenecks": [{"type": "N+1 query", "location": "orders.py"}, {}],
            },
        }
    )
    out = capsys.readouterr().out
    assert "🔒 Security: Found 4 vulnerabilities" in out
    assert "   - [high] SQL injection" in out
    assert "   - [unknown] Unknown" in out
    assert "fourth" not in out
    assert "⚡ Performance: Found 2 bottlenecks" in out
    assert "   - N+1 query in orders.py" in out
    assert "   - Unknown in unknown" in out


def test_no_security_or_performance_part_prints_nothing_for_them(capsys) -> None:
    SummaryPrinter.print_summary({"overall_score": 10})
    out = capsys.readouterr().out
    assert "Security" not in out
    assert "Performance" not in out


# --- cache, cost, model ---------------------------------------------------------------------


def test_an_expired_cache_is_not_used(tmp_path, capsys) -> None:
    cache = CacheManager(tmp_path / "cache")
    cache.save_result({"overall_score": 50})
    old = time.time() - (CacheManager.CACHE_VALIDITY_HOURS + 1) * 3600
    os.utime(cache.cache_file, (old, old))
    assert cache.get_cached_result() is None
    assert "Cache expired" in capsys.readouterr().out


def test_a_project_without_services_costs_nothing(tmp_path) -> None:
    estimate = CostEstimator(tmp_path, {}).estimate_cost()
    assert (estimate.estimated_tokens, estimate.estimated_cost_usd) == (0, 0.0)
    assert estimate.files_to_analyze == 0


def test_an_analysis_result_flattens_its_analyzers() -> None:
    result = AnalysisResult(
        analysis_timestamp="2026-11-29T12:00:00",
        project_dir="/p",
        cost_estimate={},
        overall_score=80,
        analyzers={"security": {"score": 80}},
    )
    assert result.to_dict() == {
        "analysis_timestamp": "2026-11-29T12:00:00",
        "project_dir": "/p",
        "cost_estimate": {},
        "overall_score": 80,
        "security": {"score": 80},
    }


# --- without the SDK -----------------------------------------------------------------------------


def test_the_client_needs_the_sdk(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(claude_client, "CLAUDE_SDK_AVAILABLE", False)
    with pytest.raises(RuntimeError, match="claude-agent-sdk not available"):
        claude_client.ClaudeAnalysisClient(tmp_path)


async def test_the_runner_says_the_sdk_is_missing(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(runner_module, "CLAUDE_SDK_AVAILABLE", False)
    analysis = runner_module.AIAnalyzerRunner(tmp_path, INDEX)
    assert await analysis.run_full_analysis(skip_cache=True) == {
        "error": "Claude SDK not installed"
    }
    assert "Claude Agent SDK not available" in capsys.readouterr().out


def test_no_selection_runs_every_analyzer(tmp_path) -> None:
    analysis = runner_module.AIAnalyzerRunner(tmp_path, INDEX)
    assert analysis._get_analyzers_to_run(None) == list(
        analyzers.AnalyzerFactory.ANALYZER_CLASSES
    )


class _Client:
    async def receive_response(self):
        yield type("ResultMessage", (), {"usage": {"input_tokens": 1}})()


async def test_a_usage_record_failure_does_not_lose_the_answer(tmp_path, monkeypatch):
    import core.usage_tracker as usage_tracker

    def broken(**kwargs):
        raise OSError("ledger locked")

    monkeypatch.setattr(usage_tracker, "record_session_usage", broken)
    client = claude_client.ClaudeAnalysisClient.__new__(
        claude_client.ClaudeAnalysisClient
    )
    client.project_dir = tmp_path
    client.spec_dir = tmp_path
    assert await client._collect_response(_Client()) == ""


def test_a_missing_sdk_is_noticed_at_import(monkeypatch) -> None:
    import importlib.util
    import sys

    monkeypatch.setitem(sys.modules, "claude_agent_sdk", None)
    spec = importlib.util.spec_from_file_location(
        "ai_analyzer_client_without_sdk", claude_client.__file__
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.CLAUDE_SDK_AVAILABLE is False
