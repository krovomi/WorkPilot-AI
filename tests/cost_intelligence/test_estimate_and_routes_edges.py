"""Estimate and routes edges: models that cannot be resolved, a bad price file, the matrix route."""

from __future__ import annotations

import sys
import types

from cost_intelligence import api as cost_api
from cost_intelligence import estimator
from cost_intelligence.catalog import PricingCatalog
from cost_intelligence.success_model import estimate_success_probability
from fastapi import FastAPI
from fastapi.testclient import TestClient


def _spec(tmp_path):
    spec = tmp_path / "001-cart"
    spec.mkdir()
    (spec / "spec.md").write_text(
        "# Cart\n" + "Keep the cart between visits. " * 40, encoding="utf-8"
    )
    return spec


def test_without_phase_settings_the_default_model_prices_the_build(
    tmp_path, monkeypatch
):
    monkeypatch.setitem(sys.modules, "phase_config", None)
    estimate = estimator.estimate_build_cost(_spec(tmp_path))
    assert "phase_config not importable — using fallback model" in estimate.warnings
    assert {p.model for p in estimate.phases} == {
        "claude-sonnet-4-6"
    } and estimate.confidence == "medium"


def test_a_model_that_cannot_be_resolved_is_warned(tmp_path, monkeypatch):
    def broken(*args):
        raise KeyError("phase")

    monkeypatch.setitem(
        sys.modules,
        "phase_config",
        types.SimpleNamespace(get_phase_model=broken, get_phase_provider=broken),
    )
    estimate = estimator.estimate_build_cost(_spec(tmp_path))
    assert [w.split(":")[0] for w in estimate.warnings] == [
        f"could not resolve {p} model" for p in ("planning", "coding", "qa")
    ]


def test_a_price_file_that_does_not_hold_keeps_the_defaults(tmp_path):
    prices = tmp_path / "prices.json"
    prices.write_text('{"acme": {"m": {"no_such_field": 1}}}', encoding="utf-8")
    assert PricingCatalog(prices).get_pricing("acme", "m") is None


def test_a_success_estimate_speaks_to_the_dashboard():
    payload = estimate_success_probability(
        "anthropic", "claude-sonnet-4-6", "high"
    ).to_dict()
    assert payload["provider"] == "anthropic" and 0 < payload["probability"] <= 1


def _client() -> TestClient:
    app = FastAPI()
    app.include_router(cost_api.router)
    return TestClient(app)


def test_an_estimate_that_fails_answers_a_safe_error(tmp_path, monkeypatch):
    def broken(spec_dir):
        raise RuntimeError(f"{tmp_path} exploded")

    monkeypatch.setattr(cost_api, "estimate_build_cost", broken)
    body = (
        _client()
        .post("/api/cost-estimator/preview", json={"spec_dir": str(tmp_path)})
        .json()
    )
    assert body["success"] is False and str(tmp_path) not in body["error"]


def test_the_formula_matrix_route_compares_the_local_models_too(tmp_path, monkeypatch):
    monkeypatch.setattr(cost_api, "discover_local_models", lambda: ["qwen3:8b"])
    body = (
        _client()
        .post(
            "/api/cost-estimator/formula-matrix",
            json={
                "ticket_id": "T-1",
                "description": "Add a cart",
                "project_root": str(tmp_path),
                "spec_dir": str(tmp_path),
                "providers": ["ollama"],
            },
        )
        .json()
    )
    assert body["success"] is True
    assert "qwen3:8b" in {f["model"] for f in body["matrix"]["formulas"]}


def test_a_matrix_for_a_folder_that_is_not_one_is_a_safe_error(tmp_path, monkeypatch):
    monkeypatch.setattr(cost_api, "discover_local_models", lambda: [])
    body = (
        _client()
        .post(
            "/api/cost-estimator/formula-matrix",
            json={"ticket_id": "T-1", "spec_dir": str(tmp_path / "gone")},
        )
        .json()
    )
    assert body["success"] is False and str(tmp_path) not in body["error"]
