"""Import parsing on the lines and layer prefixes that name nothing."""

from __future__ import annotations

from architecture.import_analyzer import _has_module_prefix
from architecture.lang_imports import parse_rust


def test_rust_lines_that_are_not_imports_are_passed_over():
    source = "fn main() {\n    let used = 1;\n}\nuse crate::orders::cart;\n"

    assert parse_rust(source) == [("crate.orders.cart", 4, "use crate::orders::cart;")]


def test_an_empty_layer_prefix_covers_no_module():
    assert _has_module_prefix("MyApp.Domain", "") is False
