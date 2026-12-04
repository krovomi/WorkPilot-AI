"""The edges of the code-example checks: what a module defines, calls that cannot be judged, other stacks' foreign imports, manifests that do not hold."""

from __future__ import annotations

import json
from pathlib import Path

from doc_drift_detector.examples import (
    OwnCode,
    check_examples,
    ignored_lines,
    own_code_from_manifests,
    python_index,
)


def _own(files: dict[str, str], **extra) -> OwnCode:
    modules, packages = python_index(set(files))
    words = {w for text in files.values() for w in text.replace("(", " ").split()}
    return OwnCode(
        python_modules=modules,
        python_packages=packages,
        code_words=words,
        files=set(files),
        read=files.get,
        **extra,
    )


def _kinds(markdown: str, own: OwnCode) -> list[tuple[str, str]]:
    return [(i.kind, i.symbol) for i in check_examples(markdown, own)]


def _py(code: str) -> str:
    return f"# Shop\n\n```python\n{code}\n```\n"


def _block(lang: str, code: str) -> str:
    return f"# Shop\n\n```{lang}\n{code}\n```\n"


def test_front_matter_comes_before_the_mark_and_blank_lines_before_the_block():
    assert (
        ignored_lines("---\ntitle: x\n---\n\n<!-- no-drift-check -->\n# Draft\n")
        is None
    )
    assert ignored_lines("---\ntitle: x\n---\n# Doc\n") == set()
    marked = "Intro.\n\n<!-- no-drift-check -->\n\n\n```python\nfrom shop.gone import y\n```\n"
    assert {3, 6, 7, 8} <= ignored_lines(marked)
    assert check_examples(marked, _own({"shop/__init__.py": ""})) == []


def test_every_kind_of_top_level_definition_counts():
    own = _own(
        {
            "shop/__init__.py": "",
            "shop/conf.py": (
                "LIMIT: int = 3\n"
                "count = 0\n"
                "count += 1\n"
                "import os.path\n"
                "if LIMIT:\n    FAST = True\nelse:\n    FAST = False\n"
                "try:\n    import json as fast_json\nexcept ImportError:\n    fast_json = None\n"
                "finally:\n    DONE = 1\n"
                "with lock:\n    HEAD = 1\n"
                "print(LIMIT)\n"
            ),
        }
    )
    names = "LIMIT, count, os, FAST, fast_json, DONE, HEAD"
    assert _kinds(_py(f"from shop.conf import {names}"), own) == []
    assert _kinds(_py("from shop.conf import nothing"), own) == [
        ("unknown_name", "shop.conf.nothing")
    ]


def test_a_module_that_cannot_say_what_it_defines_accepts_any_name():
    own = _own(
        {
            "shop/__init__.py": "",
            "shop/star.py": "from os import *\n",
            "shop/nested.py": "if True:\n    from os import *\n",
            "shop/lazy.py": "def __getattr__(name):\n    return name\n",
            "shop/broken.py": "def broken(:\n",
        }
    )
    for module in ("star", "nested", "lazy", "broken"):
        assert _kinds(_py(f"from shop.{module} import anything"), own) == [], module


def test_a_module_the_project_cannot_read_accepts_any_name_and_call():
    own = _own({"shop/__init__.py": "", "shop/gone.py": "def f(a):\n    pass\n"})
    own.read = {"shop/__init__.py": ""}.get
    assert _kinds(_py("from shop.gone import f\nf(1, 2, 3)"), own) == []
    own.read = None
    assert _kinds(_py("from shop.gone import f\nf(1, 2, 3)"), own) == []


def test_calls_that_cannot_be_judged_are_not_reported():
    own = _own(
        {
            "shop/__init__.py": "",
            "shop/api.py": (
                "import functools\n\n"
                "@functools.cache\ndef cached(a):\n    pass\n\n"
                "def twice(a):\n    pass\n\n"
                "def twice(a, b):\n    pass\n\n"
                "def loose(a, **options):\n    pass\n"
            ),
            "shop/broken.py": "x = (\n",
        }
    )
    code = (
        "from shop.api import cached, twice, loose\n"
        "from shop.broken import x\n"
        "cached(1, 2)\n"
        "twice(1, 2, 3)\n"
        "loose(1, colour='red')\n"
        "x(1)\n"
        "print(cached)\n"
    )
    assert _kinds(_py(code), own) == []
    assert _kinds(_py("from shop.api import loose\nloose()"), own) == [
        ("wrong_arguments", "shop.api.loose")
    ]


def test_star_imports_and_plain_imports_of_the_project():
    own = _own({"shop/__init__.py": "", "shop/cart.py": "def add():\n    pass\n"})
    assert _kinds(_py("from shop.cart import *"), own) == []
    assert _kinds(_py("import shop.cart\nimport shop.basket\nimport os"), own) == [
        ("unknown_module", "shop.basket")
    ]


def test_other_stacks_pass_over_what_is_not_the_project_s_own():
    own = _own(
        {
            "go/internal/cart/cart.go": "package cart\n",
            "app/lib/cart.dart": "class Cart {}\n",
        },
        js_packages={"@acme/web"},
        go_modules={"github.com/acme/shop": "go"},
        rust_crates={"acme_shop"},
        dart_packages={"acme_app": "app"},
        namespaces={"com.acme.shop", "Acme.Shop"},
        ruby_gems={"acme": "."},
        php_prefixes={"Acme\\"},
    )
    own.code_words |= {"Cart", "createClient"}
    blocks = [
        (
            "ts",
            "import { createClient, , 1bad } from '@acme/web'\nimport { x } from 'react'",
        ),
        (
            "go",
            'import (\n  "github.com/acme/shop"\n  "github.com/other/lib"\n  "github.com/acme/shop/internal/cart"\n)',
        ),
        ("rust", "use serde::Deserialize;"),
        (
            "dart",
            "import 'package:flutter/material.dart';\nimport 'package:acme_app/cart.dart';",
        ),
        (
            "java",
            "import java.util.List;\nimport com.acme.shop.*;\nimport com.acme.shop.helpers;\nimport com.acme.shop.Cart;",
        ),
        ("ruby", "require 'json'\nrequire 'acme'\nrequire 'other/thing'"),
        ("php", "use Other\\Lib;\nuse Acme\\Cart;"),
        ("bash", "npm install"),
    ]
    for lang, code in blocks:
        assert _kinds(_block(lang, code), own) == [], lang


def test_json_with_a_placeholder_is_not_checked():
    assert check_examples(_block("json", '{"key": "<your-key>",}'), _own({})) == []


def test_only_the_outermost_package_is_a_package():
    _, packages = python_index({"a/__init__.py", "a/b/__init__.py", "a/b/c.py"})
    assert packages == {"a"}
    # a project that is itself a package has no package of its own to import
    _, packages = python_index({"__init__.py", "a/__init__.py", "a/b.py"})
    assert packages == set()


def test_manifests_that_do_not_hold_name_nothing(tmp_path: Path):
    files = {
        "bad/package.json": "{not json",
        "list/package.json": json.dumps(["a"]),
        "hidden/package.json": json.dumps({"name": ".hidden"}),
        "go.mod": "// no module line\n",
        "Cargo.toml": "[workspace]\nmembers = []\n",
        "pubspec.yaml": "description: no name\n",
        "composer.json": "{not json",
        "php/composer.json": json.dumps(["a"]),
    }
    for rel, text in files.items():
        (tmp_path / rel).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / rel).write_text(text, encoding="utf-8")
    (tmp_path / "dir" / "package.json").mkdir(parents=True)
    rels = {*files, "dir/package.json", "missing/package.json"}
    try:
        (tmp_path / "linked").mkdir()
        (tmp_path / "linked" / "package.json").symlink_to(
            tmp_path / "hidden" / "package.json"
        )
        rels.add("linked/package.json")
    except (OSError, NotImplementedError):
        pass  # no links on this system
    found = own_code_from_manifests(tmp_path, rels)
    assert found == {
        "js_packages": set(),
        "go_modules": {},
        "rust_crates": set(),
        "dart_packages": {},
        "php_prefixes": set(),
        "ruby_gems": {},
    }
