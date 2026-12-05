"""The context optimizer when its budget runs out, and the route's refusals."""

from __future__ import annotations

from pathlib import Path

from cognitive_context import api as context_api
from cognitive_context.optimizer import CognitiveContextOptimizer, _extract_keywords
from fastapi import FastAPI
from fastapi.testclient import TestClient


def _files(tmp_path: Path, second_tokens: int) -> list[Path]:
    first = tmp_path / "orders.py"
    first.write_text(
        "x" * 396 + "\norders", encoding="utf-8"
    )  # 100 tokens, names the keyword
    second = tmp_path / "other.py"
    second.write_text("y" * (second_tokens * 4), encoding="utf-8")
    return [first, second]


def test_two_letter_words_are_no_keywords():
    assert _extract_keywords("an id of the orders") == {"the", "orders"}


def test_a_file_after_the_budget_is_full_is_skipped(tmp_path):
    result = CognitiveContextOptimizer().optimize(
        "orders", _files(tmp_path, 10), token_budget=100
    )
    assert [s.file_path.rsplit("/", 1)[-1] for s in result.slices] == ["orders.py"]
    assert result.summary["skipped"] == 1


def test_a_file_too_big_for_the_room_left_is_skipped(tmp_path):
    result = CognitiveContextOptimizer().optimize(
        "orders", _files(tmp_path, 400), token_budget=150
    )
    assert len(result.slices) == 1 and result.summary["skipped"] == 1


def test_a_keyword_on_the_first_line_keeps_the_lines_after_it():
    content = "\n".join(
        ["orders = []", "a = 1", "b = 2", *["# filler" for _ in range(80)]]
    )
    cut = CognitiveContextOptimizer()._truncate_smart(content, 30, {"orders"})
    assert cut.startswith("orders = []\na = 1\nb = 2")


def _post(json: dict) -> dict:
    app = FastAPI()
    app.include_router(context_api.router)
    return TestClient(app).post("/api/cognitive-context/optimize", json=json).json()


def test_a_project_that_is_not_a_folder_is_refused(tmp_path):
    body = _post({"prompt": "orders", "project_dir": str(tmp_path / "missing")})
    assert body["success"] is False and str(tmp_path) not in body["error"]


def test_a_refused_candidate_list_is_an_error(tmp_path, monkeypatch):
    def refused(project_dir, files):
        raise ValueError(f"{tmp_path} is out of the project")

    monkeypatch.setattr(context_api, "resolve_candidates", refused)
    body = _post(
        {"prompt": "orders", "project_dir": str(tmp_path), "candidate_files": ["a.py"]}
    )
    assert body["success"] is False and str(tmp_path) not in body["error"]
