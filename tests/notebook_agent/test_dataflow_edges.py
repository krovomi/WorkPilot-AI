"""Notebook dataflow edges: each cell-language marker, the Python statements
that bind, read or change a name, and Julia / F# function bodies."""

from __future__ import annotations

from notebook_agent import dataflow
from notebook_agent.dataflow import (
    analyze_dataflow,
    cell_language,
    python_flow,
    text_flow,
)
from notebook_agent.model import CellType, NotebookCell, ParsedNotebook


def _nb(language: str, sources: list[str], metadata: list[dict] | None = None):
    nb = ParsedNotebook(path="a.ipynb", language=language)
    for i, source in enumerate(sources):
        nb.cells.append(
            NotebookCell(
                index=i,
                cell_type=CellType.CODE,
                source=source,
                metadata=(metadata or [{}] * len(sources))[i],
            )
        )
    return nb


def test_cell_language_markers() -> None:
    nb = ParsedNotebook(language="", kernel="")
    assert cell_language(nb, "", {"dotnet_interactive": {"language": "C#"}}) == "csharp"
    assert cell_language(nb, "", {"polyglot_notebook": {"kernelName": "pwsh"}}) == (
        "powershell"
    )
    assert cell_language(nb, "%%bash\nls", {}) == "bash"
    assert cell_language(nb, "x = 1", {}) == ""
    nb.kernel = "python3"
    # A transparent magic keeps the kernel's language.
    assert cell_language(nb, "%%time\nx = 1", {}) == "python"


def test_python_cell_with_a_transparent_magic() -> None:
    flow = python_flow(0, "%%time\ntotal = 1")
    assert flow.defines == ["total"]


def test_python_bindings_of_every_kind() -> None:
    source = "\n".join(
        [
            "a, [b, *c] = 1, [2, 3]",
            "d: int = 1",
            "e += 1",
            "for f, g in pairs: pass",
            "with open(p) as (h, i): pass",
            "if (j := 1):",
            "    k = 2",
            "try:",
            "    pass",
            "except ValueError as err:",
            "    pass",
            "if ok:",
            "    def inner(): pass",
        ]
    )
    flow = python_flow(0, source)
    for name in ("a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "err"):
        assert name in flow.defines, name
    assert "inner" in flow.defines


def test_names_read_now_and_later() -> None:
    source = "\n".join(
        [
            "@deco",
            "def f(x=default, *, y=kwdef):",
            "    return later",
            "g = lambda z=lam_default: z",
            "class C(Base, metaclass=Meta):",
            "    attr = class_level",
            "    def m(self):",
            "        return method_body",
            "found = [v for v in items if v > cutoff]",
        ]
    )
    flow = python_flow(0, source)
    for name in ("deco", "default", "kwdef", "lam_default", "Base", "Meta"):
        assert name in flow.immediate, name
    assert "class_level" in flow.immediate
    assert "cutoff" in flow.immediate
    assert "later" not in flow.immediate
    assert "method_body" not in flow.immediate
    assert "v" not in flow.immediate


def test_in_place_changes() -> None:
    source = "\n".join(
        [
            "df['a'] = 1",
            "obj.x.y = 2",
            "count += 1",
            "rows: list = []",
            "del table[0]",
            "f()[0] = 1",
        ]
    )
    flow = python_flow(0, source)
    assert {"df", "obj", "count", "table"} <= set(flow.mutates)


def test_a_cell_python_cannot_parse() -> None:
    flow = python_flow(0, "def broken(:\n    pass")
    assert flow.parsed is False
    assert dataflow._deferred("def broken(:") == ([], {})
    nb = _nb("python", ["def broken(:", "x = y"])
    assert analyze_dataflow(nb).cells[0].parsed is False


def test_julia_function_bodies_are_read_later() -> None:
    source = "\n".join(
        [
            "function total(xs)",
            "    if isempty(xs)",
            "        return fallback",
            "    end",
            "    sum(xs)",
            "end",
            "end",
            "result = total(data)",
        ]
    )
    flow = text_flow(0, "julia", source)
    assert "fallback" in flow.deferred
    assert "data" in flow.immediate


def test_fsharp_let_bodies_are_read_later() -> None:
    source = "\n".join(
        [
            "let compute x =",
            "    x + offset",
            "",
            "let value = compute start",
        ]
    )
    flow = text_flow(0, "fsharp", source)
    assert "offset" in flow.deferred
    assert "start" in flow.immediate


def test_a_dotted_token_that_starts_with_a_dot() -> None:
    flow = text_flow(0, "javascript", "const a = 1;\n.5 + a")
    assert "" not in flow.immediate


def test_a_cell_reading_its_own_function_is_no_dependency() -> None:
    nb = _nb("javascript", ["function f() { return f(); }", "f();"])
    flow = analyze_dataflow(nb)
    assert flow.edges == [{"from": 0, "to": 1, "names": ["f"]}]


def test_topological_order_ignores_a_self_edge() -> None:
    edges = [{"from": 0, "to": 0}, {"from": 0, "to": 1}]
    assert dataflow._topological([0, 1], edges) == [0, 1]


def test_a_function_body_changes_nothing_when_the_function_is_defined() -> None:
    # Defining `f` does not touch `data`: calling it does. The cell used to be
    # reported as changing `data` in place, and `local` as a notebook name.
    flow = python_flow(0, "def f():\n    data.append(1)\n    local = 2\n")
    assert flow.defines == ["f"]
    assert flow.mutates == []


def test_names_bound_inside_a_nested_function_or_class_stay_there() -> None:
    source = "\n".join(
        [
            "if ok:",
            "    def inner():",
            "        local = 1",
            "    class K:",
            "        attr = 2",
        ]
    )
    flow = python_flow(0, source)
    assert flow.defines == ["inner", "K"]


def test_a_class_body_runs_at_definition_but_its_methods_do_not() -> None:
    source = "\n".join(
        [
            "class K:",
            "    items.append(1)",
            "    def m(self):",
            "        other.append(2)",
        ]
    )
    assert python_flow(0, source).mutates == ["items"]
