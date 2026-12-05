"""Fixes without a model: retypes, paths cited where they are not, ids that do not hold, files that fail."""

from __future__ import annotations

from pathlib import Path

import pytest
from doc_drift_detector import autosync
from doc_drift_detector.autosync import apply_fixes, parse_fix_id

CART_PY = '''def add(qty: int, price: float) -> float:
    """Add items.

    Args:
        qty (str): how many.
        price (float): unit price.
    """
    return qty * price
'''


def _write(root: Path, rel: str, text: str) -> Path:
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


@pytest.mark.parametrize(
    "fix_id",
    [
        "nonsense",
        "rename:a.ts:1:qty:$(id)",
        "retype:a.py:1:1x:int",
        "retype:a.py:1:qty:int;rm",
    ],
)
def test_ids_that_do_not_hold_are_refused(fix_id):
    assert parse_fix_id(fix_id) is None


def test_a_docstring_type_follows_the_annotation(tmp_path):
    _write(tmp_path, "cart.py", CART_PY)
    outcome = apply_fixes(
        tmp_path,
        [
            "retype:cart.py:9:qty:int",
            "retype:cart.py:1:price:int",
            "retype:cart.py:1:qty:int",
        ],
    )
    assert [a["fixId"] for a in outcome.applied] == ["retype:cart.py:1:qty:int"]
    assert len(outcome.missing) == 2
    assert "qty (int): how many." in (tmp_path / "cart.py").read_text(encoding="utf-8")


def test_a_path_fix_needs_the_citation_on_its_line_and_the_old_path_gone(tmp_path):
    _write(tmp_path, "src/billing/pay.ts", "export {}")
    _write(tmp_path, "src/old.ts", "still here")
    _write(tmp_path, "docs/a.md", "# Pay\nSee `src/pay.ts`.\n")
    outcome = apply_fixes(
        tmp_path,
        [
            "path:docs/a.md:1:src/pay.ts:src/billing/pay.ts",  # not cited on line 1
            "path:docs/a.md:40:src/pay.ts:src/billing/pay.ts",  # no such line
            "path:docs/a.md:2:src/old.ts:src/billing/pay.ts",  # the old path is still there
            "path:docs/a.md:2:src/pay.ts:src/gone.ts",  # the new path is not a file
        ],
    )
    assert outcome.applied == [] and len(outcome.missing) == 4


def test_a_file_that_cannot_be_resolved_or_read_is_missing(tmp_path, monkeypatch):
    _write(tmp_path, "cart.py", CART_PY)
    _write(tmp_path, "latin.py", "")
    (tmp_path / "latin.py").write_bytes(b"\xff\xfe not utf-8")
    real_resolve = Path.resolve

    def resolve(self, *args, **kwargs):
        if self.name == "loop.py":
            raise OSError("loop")
        return real_resolve(self, *args, **kwargs)

    monkeypatch.setattr(Path, "resolve", resolve)
    outcome = apply_fixes(
        tmp_path, ["retype:loop.py:1:qty:int", "retype:latin.py:1:qty:int"]
    )
    assert outcome.missing == ["retype:loop.py:1:qty:int", "retype:latin.py:1:qty:int"]


def test_a_file_replaced_by_a_link_before_the_write_is_not_written(
    tmp_path, monkeypatch
):
    _write(tmp_path, "cart.py", CART_PY)
    real_inside = autosync._inside
    calls = []

    def inside(root, rel):
        calls.append(rel)
        return real_inside(root, rel) if len(calls) == 1 else None

    monkeypatch.setattr(autosync, "_inside", inside)
    outcome = apply_fixes(tmp_path, ["retype:cart.py:1:qty:int"])
    assert len(outcome.applied) == 1
    assert "qty (str)" in (tmp_path / "cart.py").read_text(encoding="utf-8")
