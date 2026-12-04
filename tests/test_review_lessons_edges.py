"""Review lessons at their edges: a lessons file whose list is not one, a
thread with no comment or with nothing left after cleaning, a file that
cannot be written, and a thread of an unexpected shape."""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

import learning_loop.review_lessons as review_lessons
from learning_loop.review_lessons import load_lessons, record_review_threads


def _thread(thread_id: str, *bodies: str):
    comments = [
        SimpleNamespace(body=b, url=f"https://x/{thread_id}", author="ana")
        for b in bodies
    ]
    return SimpleNamespace(id=thread_id, path="src/a.py", comments=comments)


def test_a_lessons_file_without_a_list_has_no_lesson(tmp_path) -> None:
    path = review_lessons._file(tmp_path)
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps({"lessons": "none"}), encoding="utf-8")

    assert load_lessons(tmp_path) == []


def test_threads_with_nothing_to_learn_are_skipped(tmp_path) -> None:
    added = record_review_threads(
        tmp_path,
        "https://forge/pr/1",
        [
            _thread("t1"),
            _thread("t2", "   "),
            _thread("t3", "Name tests by behaviour."),
        ],
    )

    assert added == 1
    (lesson,) = load_lessons(tmp_path)
    assert lesson["text"] == "Name tests by behaviour."


def test_lessons_that_cannot_be_saved_count_as_none(tmp_path, monkeypatch) -> None:
    real = Path.write_text

    def read_only(self, *args, **kwargs):
        if self == review_lessons._file(tmp_path):
            raise OSError("read-only file system")
        return real(self, *args, **kwargs)

    monkeypatch.setattr(Path, "write_text", read_only)

    assert record_review_threads(tmp_path, "pr", [_thread("t1", "Rule.")]) == 0
    assert load_lessons(tmp_path) == []


def test_a_thread_of_an_unexpected_shape_records_nothing(tmp_path) -> None:
    odd = SimpleNamespace(comments=[SimpleNamespace(body="Rule.", url="")])

    assert record_review_threads(tmp_path, "pr", [odd]) == 0


def test_a_lesson_that_does_not_exist_cannot_be_dismissed(tmp_path) -> None:
    record_review_threads(tmp_path, "pr", [_thread("t1", "Rule.")])

    assert review_lessons.dismiss(tmp_path, "no-such-lesson") is False
