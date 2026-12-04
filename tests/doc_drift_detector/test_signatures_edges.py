"""The edges of the doc comment checks: every docstring layout, declarations that cannot be read, and fixes that find nothing to change."""

from __future__ import annotations

from doc_drift_detector.signatures import (
    SignatureDrift,
    documented_params,
    retype_in_doc,
    signature_drifts,
)


def test_a_drift_is_as_severe_as_what_it_breaks():
    def drift(**kw) -> SignatureDrift:
        return SignatureDrift(path="a.py", line=1, symbol="f", language="python", **kw)

    assert drift(removed=["a"]).severity == "high"
    assert drift(renamed=[("a", "b")]).severity == "high"
    assert drift(types=[("a", "int", "str")]).severity == "medium"
    assert drift(added=["a"]).severity == "low"


def test_python_docstring_layouts():
    google = (
        "Do.\n\nArgs:\n    a: first.\n    a: again.\n    b (list of int): second.\n"
    )
    assert documented_params(google, "python") == (["a", "b"], {"b": "list of int"})
    numpy = (
        "Do.\n\nParameters\n----------\na : int\n    first.\nb : str\n\n"
        "Returns\n-------\nint\n"
    )
    assert documented_params(numpy, "python") == (["a", "b"], {"a": "int", "b": "str"})
    numpy_end = "Parameters\n----------\na : int\nReturns:\nb : str\n"
    assert documented_params(numpy_end, "python")[0] == ["a"]
    sphinx = ":param a: first\n:type a: int\n:type ghost: str\n"
    assert documented_params(sphinx, "python") == (["a"], {"a": "int"})


def test_swift_and_rust_doc_comments():
    swift = (
        "/// - Parameter single: one\n"
        "/// - Parameters:\n"
        "///   - item: x\n"
        "///     more about item\n"
        "///   - Returns: not a parameter\n"
        "/// - Note: the list is over\n"
        "///   - late: not in the list\n"
    )
    assert documented_params(swift, "swift") == (["single", "item"], {})
    rust = "/// # Arguments\n/// * `item` - x\n/// # Examples\n/// * `example` - y\n"
    assert documented_params(rust, "rustdoc") == (["item"], {})
    assert documented_params("@param x", "no-such-style") == ([], {})


def test_python_declarations_that_say_nothing_to_compare():
    assert signature_drifts("broken.py", "def broken(:\n") == []
    assert signature_drifts("plain.py", 'def f(a):\n    """Just do it."""\n') == []
    varargs = 'def f(a, *rest):\n    """Do.\n\n    Args:\n        a: first.\n        rest: others.\n    """\n'
    assert signature_drifts("var.py", varargs) == []
    vague = 'def f(a: list[int]):\n    """Do.\n\n    Args:\n        a (list of int): first.\n    """\n'
    assert signature_drifts("vague.py", vague) == []
    assert signature_drifts("notes.unknown", "@param a") == []


def test_defaults_strings_and_block_comments_in_a_declaration():
    code = (
        "/**\n * Greets.\n *\n * @param name who\n * @param greeting how\n */\n"
        'export function greet(name: string /* who */, greeting = "hi \\"you\\" (x)", mark = \'!\') {}\n'
    )
    [drift] = signature_drifts("greet.ts", code)
    assert drift.added == ["mark"]
    assert drift.removed == [] and drift.renamed == []


def test_declarations_whose_parentheses_cannot_be_read_are_not_compared():
    open_comment = "# @param a x\n# @param b y\ndef f(a /* never closed\nend\n"
    open_list = "# @param a x\n# @param b y\ndef g(a\n"
    arrow = "/**\n * @param a x\n * @param b y\n */\nexport const h = (a) => a;\n"
    for path, code in [("f.rb", open_comment), ("g.rb", open_list), ("h.ts", arrow)]:
        assert signature_drifts(path, code) == [], path


def test_a_retype_with_nothing_to_retype_changes_nothing():
    assert retype_in_doc("def f(a):\n    pass\n", 1, "a", "int", "str") is None
    documented = 'def f(a: str):\n    """Do.\n\n    Args:\n        a: first.\n    """\n'
    assert retype_in_doc(documented, 1, "a", "int", "str") is None
