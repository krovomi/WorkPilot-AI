"""A project scan's edges: links, big or unreadable files, ignored docs and lines, parameters added or gone."""

from __future__ import annotations

from pathlib import Path

from doc_drift_detector import project
from doc_drift_detector.project import scan_project

PAY_PY = '''def pay(amount, currency, note):
    """Pay.

    Args:
        amount: how much.
    """


def refund(amount):
    """Refund.

    Args:
        amount: how much.
        reason: why.
        when: date.
    """
'''


def _write(root: Path, rel: str, text: str) -> Path:
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def _by_type(report: dict) -> dict[str, list[dict]]:
    out: dict[str, list[dict]] = {}
    for issue in report["issues"]:
        out.setdefault(issue["driftType"], []).append(issue)
    return out


def test_parameters_added_or_gone_are_reported(tmp_path):
    _write(tmp_path, "src/pay.py", PAY_PY)
    issues = _by_type(scan_project(tmp_path, use_git=False))
    assert issues["signature_mismatch"][0]["params"] == {"removed": "reason, when"}
    assert issues["undocumented_param"][0]["params"] == {"added": "currency, note"}


def test_ignored_documents_and_lines_and_unreadable_files_are_passed_over(
    tmp_path, monkeypatch
):
    _write(tmp_path, "src/pay.py", "def pay(amount):\n    return amount\n")
    _write(
        tmp_path,
        "docs/skip.md",
        "<!-- no-drift-check -->\nCall `missing_fn(1)` from `src/gone.py`.\n",
    )
    _write(
        tmp_path,
        "docs/partial.md",
        "# Pay\n\n<!-- no-drift-check -->\nSee `src/gone.py`.\n\nCall `pay(1)`.\n",
    )
    report = scan_project(tmp_path, use_git=False)
    assert [i for i in report["issues"] if i["docFile"].startswith("docs/")] == []


def test_files_too_big_or_gone_are_passed_over(tmp_path, monkeypatch):
    _write(tmp_path, "src/pay.py", "def pay(amount):\n    return amount\n")
    _write(
        tmp_path,
        "src/huge.py",
        'def huge(a):\n    """Huge.\n\n    Args:\n        b: gone.\n    """\n',
    )
    _write(tmp_path, "docs/big.md", "See `src/gone.py` and `missing_fn()`, " + "x" * 50)
    monkeypatch.setattr(project, "MAX_SOURCE_BYTES", 40)
    walk = project._walk
    monkeypatch.setattr(
        project, "_walk", lambda root: [*walk(root), root / "src" / "ghost.py"]
    )
    report = scan_project(tmp_path, use_git=False)
    assert report["issues"] == []


def test_a_documented_type_the_annotation_contradicts_is_reported(tmp_path):
    _write(
        tmp_path,
        "src/pay.py",
        'def pay(amount: str):\n    """Pay.\n\n    Args:\n        amount (int): how much.\n    """\n',
    )
    [issue] = _by_type(scan_project(tmp_path, use_git=False))["type_mismatch"]
    assert issue["params"] == {
        "name": "amount",
        "documented": "int",
        "annotated": "str",
    }
    assert issue["fixId"] == "retype:src/pay.py:1:amount:str"


def test_only_the_changed_files_are_checked(tmp_path):
    _write(tmp_path, "src/pay.py", PAY_PY)
    _write(tmp_path, "docs/pay.md", "Call `missing_fn()`.\n")
    _write(tmp_path, "docs/other.md", "Call `other_missing()`.\n")
    report = scan_project(tmp_path, use_git=False, changed={"docs/pay.md"})
    assert {i["docFile"] for i in report["issues"]} == {"docs/pay.md"}


def test_a_reference_to_a_folder_or_to_a_name_two_files_share_is_not_stale(tmp_path):
    _write(tmp_path, "src/a/util.py", "def a():\n    pass\n")
    _write(tmp_path, "src/b/util.py", "def b():\n    pass\n")
    _write(tmp_path, "docs/guide.md", "See `util.py` and `src/a.py`.\n")
    (tmp_path / "src" / "a.py").mkdir()
    issues = scan_project(tmp_path, use_git=False)["issues"]
    assert [i for i in issues if i["driftType"] == "stale_reference"] == []


def test_a_linked_file_is_not_walked_and_the_walk_stops_at_its_bound(
    tmp_path, monkeypatch
):
    _write(tmp_path, "a.py", "")
    _write(tmp_path, "b.py", "")
    try:
        (tmp_path / "c.py").symlink_to(tmp_path / "a.py")
    except (OSError, NotImplementedError):
        pass  # no links on this system: the bound is still checked
    assert tmp_path / "c.py" not in project._walk(tmp_path)
    (tmp_path / "sub").mkdir()
    _write(tmp_path, "sub/d.py", "")
    monkeypatch.setattr(project, "MAX_FILES", 1)
    assert len(project._walk(tmp_path)) == 2  # the first folder is listed whole


def test_a_code_example_that_imports_nothing_known_is_an_issue(tmp_path):
    _write(tmp_path, "shop/__init__.py", "")
    _write(tmp_path, "shop/cart.py", "def total(items):\n    return sum(items)\n")
    _write(
        tmp_path,
        "docs/cart.md",
        "# Cart\n\n```python\nfrom shop.missing import nothing\n```\n",
    )
    issues = _by_type(scan_project(tmp_path, use_git=False))
    [issue] = issues["example_import"]
    assert issue["severity"] == "high"


def test_a_call_with_the_wrong_arguments_in_an_example_is_an_issue(tmp_path):
    _write(tmp_path, "shop/__init__.py", "")
    _write(tmp_path, "shop/cart.py", "def total(items):\n    return sum(items)\n")
    _write(
        tmp_path,
        "docs/cart.md",
        "# Cart\n\n```python\nfrom shop.cart import total\ntotal(1, 2)\n```\n",
    )
    issues = _by_type(scan_project(tmp_path, use_git=False))
    assert [i["referencedSymbol"] for i in issues["example_arguments"]] == [
        "shop.cart.total"
    ]
