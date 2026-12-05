"""The tech-debt scanner in the cases the other tech-debt tests skip.

A long function followed by another one, code nested past the threshold,
source files that cannot be read by any scanner, a damaged trend file and a
report cut to its highest-ROI items.
"""

from __future__ import annotations

from pathlib import Path

from tech_debt import scanner


def _write(root: Path, name: str, text: str) -> Path:
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def test_a_long_function_followed_by_another_is_reported(tmp_path) -> None:
    body = "".join(f"        total += {i}\n" for i in range(8))
    _write(
        tmp_path,
        "app/cart.py",
        f"    def first(self):\n{body}    def second(self):\n        return 1\n",
    )
    [item] = scanner._scan_long_functions(tmp_path, threshold=5)
    assert (item.kind, item.file_path, item.line) == (
        "long_function",
        str(Path("app/cart.py")),
        1,
    )
    assert "def first is 9 lines (>5)" in item.message


def test_code_nested_past_the_threshold_is_reported(tmp_path) -> None:
    deep = " " * 28 + "if total > 0:\n" + " " * 32 + "return total\n"
    _write(tmp_path, "app/rules.py", deep)
    [item] = scanner._scan_deep_complexity(tmp_path, threshold=5)
    assert (item.kind, item.line, item.cost) == ("deep_complexity", 1, 3.0)


def test_files_that_cannot_be_read_are_skipped_by_every_scanner(
    tmp_path, monkeypatch
) -> None:
    _write(tmp_path, "app/locked.py", "# TODO: nothing to see\n")
    real = Path.read_text

    def refuse(self, *args, **kwargs):
        if self.name == "locked.py":
            raise OSError("permission denied")
        return real(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", refuse)
    assert scanner._scan_todos(tmp_path) == []
    assert scanner._scan_long_functions(tmp_path) == []
    assert scanner._scan_deep_complexity(tmp_path) == []
    assert scanner._scan_duplication(tmp_path) == []


def test_a_damaged_trend_starts_over(tmp_path) -> None:
    trend = _write(tmp_path, "trend.json", '[{"unknown": 1}]')
    assert scanner._load_trend(trend) == []
    trend.write_text("{ broken", encoding="utf-8")
    assert scanner._load_trend(trend) == []


def test_a_report_keeps_its_best_items_and_the_full_totals(tmp_path) -> None:
    _write(
        tmp_path,
        "app/notes.py",
        "".join(f"# TODO: item {i}\n" for i in range(5)),
    )
    report = scanner.scan_project(
        tmp_path, kinds=["todo_fixme"], persist=False, max_items=2
    )
    assert len(report.items) == 2
    assert report.summary["total"] == 5
