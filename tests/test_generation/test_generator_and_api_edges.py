"""Edges of the test generator (streamed JSON, fallbacks, odd model answers)
and the HTTP routes of test generation, with the agent replaced."""

from __future__ import annotations

import ast
import json
import sys
import types
from pathlib import Path

import pytest
from test_generation import api
from test_generation import generator as gen
from test_generation.generator import (
    CodeAnalyzer,
    CoverageGap,
    FunctionInfo,
    GeneratedTest,
    ProjectAnalyzer,
    StreamingJsonFieldExtractor,
    TestGenerationResult,
    TestGeneratorAgent,
    _decode_json_string_prefix,
    _slice_test_block,
)

# --------------------------------------------------------------------------
# Streaming decoder
# --------------------------------------------------------------------------


def test_unicode_escapes_are_decoded_or_kept_or_held_back() -> None:
    assert _decode_json_string_prefix('caf\\u00e9"', 0) == ("café", True)
    # Not hexadecimal: kept verbatim.
    assert _decode_json_string_prefix('\\uZZZZ!"', 0) == ("\\uZZZZ!", True)
    # Incomplete \\uXXXX waits for the next chunk.
    assert _decode_json_string_prefix("ab\\u00", 0) == ("ab", False)


def test_extractor_waits_for_the_colon_and_the_opening_quote() -> None:
    extractor = StreamingJsonFieldExtractor()
    assert extractor.feed('{"test_file_content"   ') == ""
    assert extractor.feed("\n: ") == ""
    assert extractor.feed('"line\\n') == "line\n"
    assert extractor.feed('done"}') == "done"
    assert extractor.feed("more") == ""


def test_extractor_ignores_a_non_string_value() -> None:
    extractor = StreamingJsonFieldExtractor()
    assert extractor.feed('{"test_file_content" 1') == ""
    assert extractor.feed('{"test_file_content": 12}') == ""


def test_slice_needs_content_and_a_closed_block() -> None:
    assert _slice_test_block("", "test_a", "python") == ""
    assert _slice_test_block("x", "", "python") == ""
    assert _slice_test_block("it('a', () => { open", "it('a'", "typescript") == ""


# --------------------------------------------------------------------------
# Project and code analysis
# --------------------------------------------------------------------------


def test_project_root_by_marker_or_solution(tmp_path: Path) -> None:
    analyzer = ProjectAnalyzer()
    (tmp_path / "py" / "pkg").mkdir(parents=True)
    (tmp_path / "py" / "pyproject.toml").write_text("", encoding="utf-8")
    assert analyzer._find_project_root(str(tmp_path / "py" / "pkg" / "m.py")) == str(
        (tmp_path / "py").resolve()
    )
    (tmp_path / "net").mkdir()
    (tmp_path / "net" / "App.sln").write_text("", encoding="utf-8")
    assert analyzer._find_project_root(str(tmp_path / "net" / "A.cs")) == str(
        (tmp_path / "net").resolve()
    )


def test_parent_of_a_node_outside_the_tree() -> None:
    tree = ast.parse("x = 1")
    assert CodeAnalyzer()._find_parent_node(tree, ast.Name(id="y")) is None


def test_return_type_that_cannot_be_printed(monkeypatch: pytest.MonkeyPatch) -> None:
    def broken(node: ast.AST) -> str:
        raise ValueError("no")

    monkeypatch.setattr(gen.ast, "unparse", broken)
    [info] = CodeAnalyzer().analyze_source("def f() -> int:\n    return 1\n", "m")
    assert info.return_type is None


# --------------------------------------------------------------------------
# Agent helpers
# --------------------------------------------------------------------------


def test_libraries_section_never_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    libraries = __import__("test_generation.libraries", fromlist=["x"])

    def broken(*args, **kwargs):
        raise OSError("unreadable manifest")

    monkeypatch.setattr(libraries, "resolve_selection", broken)
    assert TestGeneratorAgent._libraries_section(None, {}, None) == ""


def test_e2e_info_without_project_reads_the_target_root(tmp_path: Path) -> None:
    (tmp_path / "go.mod").write_text("module x", encoding="utf-8")
    target = tmp_path / "flow.go"
    target.write_text("package x", encoding="utf-8")
    info = TestGeneratorAgent()._e2e_framework_info(str(target), None)
    assert info["language"] == "go"
    assert info["project_root"] == str(tmp_path.resolve())


def test_event_consumer_errors_are_swallowed() -> None:
    def broken(event: dict) -> None:
        raise RuntimeError("ui gone")

    TestGeneratorAgent._emit(broken, {"type": "stage"})


SOURCE = """\
class Cart:
    def __init__(self):
        self.items = []

    def add(self, item):
        self.items.append(item)

    def _hidden(self):
        return 1

def total(cart):
    return len(cart.items)
"""


def test_unparseable_gap_answer_falls_back_to_the_source(tmp_path: Path) -> None:
    source = tmp_path / "cart.py"
    source.write_text(SOURCE, encoding="utf-8")
    existing = "def test_add_success():\n    pass\n\ndef helper():\n    pass\n"
    gaps = TestGeneratorAgent()._parse_gaps("not json", str(source), existing)
    names = [g.function.full_name for g in gaps]
    assert names == ["Cart.__init__", "total"]


def test_fallback_on_an_empty_source_keeps_no_gaps(tmp_path: Path) -> None:
    source = tmp_path / "empty.py"
    source.write_text("", encoding="utf-8")
    assert TestGeneratorAgent()._parse_gaps("nope", str(source)) == []


def test_fallback_failure_is_logged_not_raised(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken(self, source: str, module: str):
        raise RuntimeError("analyzer down")

    source = tmp_path / "a.py"
    source.write_text("def f():\n    pass\n", encoding="utf-8")
    monkeypatch.setattr(CodeAnalyzer, "analyze_source", broken)
    assert TestGeneratorAgent()._parse_gaps("nope", str(source)) == []


def test_tested_functions_from_valid_and_broken_test_files() -> None:
    agent = TestGeneratorAgent()
    assert agent._extract_tested_functions(
        "def test_load_valid():\n    pass\ndef test_save():\n    pass\n"
    ) == {"load", "save"}
    # Not Python: the names are read with a regex instead.
    assert agent._extract_tested_functions(
        "def test_parse_error(:\ndef test_run_test(\ndef test_plain("
    ) == {"parse", "run", "plain"}


def test_generation_result_counts_the_tests_the_model_listed() -> None:
    response = json.dumps(
        {
            "test_file_content": "def test_a():\n    assert True\n",
            "test_file_path": "tests/test_a.py",
            "generated_tests": [{"test_name": "test_a", "description": "a"}],
        }
    )
    result = TestGeneratorAgent()._parse_generation_result(
        response, "a.py", "unit", {"language": "python", "test_framework": "pytest"}
    )
    assert result.tests_generated == 1
    assert result.generated_tests[0].test_code.startswith("def test_a")


def test_json_inside_a_plain_fence_and_broken_braces() -> None:
    agent = TestGeneratorAgent()
    assert agent._extract_json('```\n{"a": 1}\n```') == {"a": 1}
    assert agent._extract_json("prose {not: json} more") == {}


# --------------------------------------------------------------------------
# HTTP routes
# --------------------------------------------------------------------------


def _result() -> TestGenerationResult:
    function = FunctionInfo(name="add", module="cart.py", class_name="Cart")
    return TestGenerationResult(
        source_file="cart.py",
        functions_analyzed=1,
        tests_generated=1,
        coverage_gaps=[CoverageGap(function=function, reason="untested")],
        generated_tests=[GeneratedTest("test_add", "code", "cart.py")],
        test_file_content="code",
        test_file_path="tests/test_cart.py",
    )


class _Agent:
    fail = False

    def _check(self) -> None:
        if self.fail:
            raise RuntimeError("provider down")

    def analyze_coverage(self, file_path, existing):
        self._check()
        return [CoverageGap(function=FunctionInfo(name="f", module=file_path))]

    def generate_unit_tests(self, file_path, existing, max_tests=3):
        self._check()
        return _result()

    def generate_tests_from_user_story(self, story, module):
        self._check()
        return _result()

    def generate_tdd_tests(self, spec):
        self._check()
        return _result()

    def _compute_test_file_path(self, path: str) -> str:
        self._check()
        return path + ".test"


@pytest.fixture
def fake_agent(monkeypatch: pytest.MonkeyPatch) -> type[_Agent]:
    agent_class = type("Agent", (_Agent,), {"fail": False})
    module = types.ModuleType("test_generation.generator")
    module.TestGeneratorAgent = agent_class
    monkeypatch.setitem(sys.modules, "test_generation.generator", module)
    return agent_class


def test_routes_answer_with_the_agent_result(fake_agent: type[_Agent]) -> None:
    gaps = api.analyze_test_coverage("cart.py")
    assert gaps["success"] is True
    assert gaps["gaps"][0]["function"]["name"] == "f"

    unit = api.generate_unit_tests("cart.py")
    assert unit["result"]["coverage_gaps"][0]["function"]["full_name"] == "Cart.add"
    assert unit["result"]["generated_tests"][0]["test_name"] == "test_add"

    e2e = api.generate_e2e_tests("as a user I pay", "cart")
    assert e2e["result"]["test_file_path"] == "tests/test_cart.py"
    tdd = api.generate_tdd_tests({"description": "a cart"})
    assert tdd["result"]["tests_generated"] == 1


def test_routes_turn_failures_into_a_safe_answer(
    tmp_path: Path, fake_agent: type[_Agent]
) -> None:
    source = tmp_path / "x.py"
    source.write_text("x = 1\n", encoding="utf-8")
    fake_agent.fail = True
    for answer in (
        api.analyze_test_coverage("cart.py"),
        api.generate_unit_tests("cart.py"),
        api.generate_e2e_tests("story", "cart"),
        api.generate_tdd_tests({}),
        api.run_post_build_test_generation(str(tmp_path), [str(source)]),
    ):
        assert answer["success"] is False
        assert "provider down" not in answer["error"]


def test_post_build_collects_files_with_new_tests(
    tmp_path: Path, fake_agent: type[_Agent]
) -> None:
    project = tmp_path / "repo"
    project.mkdir()
    source = project / "cart.py"
    source.write_text("x = 1\n", encoding="utf-8")
    answer = api.run_post_build_test_generation(str(project), [str(source)])
    assert answer["success"] is True
    assert answer["summary"]["total_tests_generated"] == 1
    assert answer["results"][0]["source_file"] == "cart.py"
