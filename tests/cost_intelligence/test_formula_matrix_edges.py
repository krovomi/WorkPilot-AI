"""Formula matrix edges: history rows, the local Ollama server, a spec or history that fails."""

from __future__ import annotations

import io
import json

import pytest
from cost_intelligence import formula_matrix as fm
from cost_intelligence.catalog import PricingCatalog


def test_history_rows_without_a_model_or_a_result_are_skipped():
    rows = [
        {"provider": "", "model": "m", "success": True},
        {"provider": "openai", "model": "gpt", "success_rate": 1.4},
        {"provider": "openai", "model": "gpt", "success": False},
        {"provider": "openai", "model": "gpt"},
    ]
    assert fm._per_model_history(rows) == {("openai", "gpt"): (0.5, 2)}


class _Answer(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def test_the_local_server_lists_its_pulled_models_and_the_configured_one(monkeypatch):
    asked = []

    def urlopen(url, timeout):
        asked.append(url)
        return _Answer(
            json.dumps(
                {"models": [{"name": "llama3"}, {"model": "hf.co/a/b"}, {}]}
            ).encode()
        )

    monkeypatch.setattr("urllib.request.urlopen", urlopen)
    monkeypatch.setenv("OLLAMA_MODEL", "qwen3")
    assert fm.discover_local_models("http://box:11434/v1") == [
        "llama3",
        "hf.co/a/b",
        "qwen3",
    ]
    assert asked == ["http://box:11434/api/tags"]


def test_a_base_url_that_is_not_http_is_never_asked(monkeypatch):
    monkeypatch.setattr("urllib.request.urlopen", lambda *a, **k: pytest.fail("asked"))
    assert fm.discover_local_models("file:///etc") == []


def test_a_local_model_the_catalog_prices_is_kept_as_it_is():
    catalog = PricingCatalog()
    name = catalog.list_models("ollama")[0]
    known = catalog.get_pricing("ollama", name)
    fm._register_local_models(catalog, ["", name])
    assert catalog.get_pricing("ollama", name) is known


def _matrix(**kwargs):
    return fm.compute_formula_matrix(ticket_id="T-1", providers=["ollama"], **kwargs)


def test_a_spec_folder_sets_the_complexity(tmp_path):
    (tmp_path / "implementation_plan.json").write_text(
        json.dumps({"phases": []}), encoding="utf-8"
    )
    assert 1.0 <= _matrix(spec_dir=tmp_path).complexity_score <= 13.0


def test_a_missing_spec_without_a_description_is_warned(tmp_path):
    matrix = _matrix(spec_dir=tmp_path / "gone")
    assert (
        "no spec directory and no description — using minimum footprint"
        in matrix.warnings
    )


def test_a_history_that_cannot_be_read_is_warned_and_defaults_stand(
    tmp_path, monkeypatch
):
    def broken(root):
        raise OSError("disk")

    monkeypatch.setattr(fm, "_load_history_samples", broken)
    monkeypatch.setattr(fm, "bench_history_samples", broken)
    monkeypatch.setattr(fm, "_derive_history_averages", lambda samples: (0, 0, 0, 0.6))
    warnings = _matrix(project_root=tmp_path, description="Add a cart").warnings
    assert warnings == [
        "could not load history: disk",
        "could not load the bench table: disk",
    ]
