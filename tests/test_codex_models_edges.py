"""Codex models edges: flagship names, the cache's dates and slugs, a CLI that vanished."""

from __future__ import annotations

import json
from unittest.mock import Mock

import codex_models
import pytest


@pytest.fixture(autouse=True)
def isolated(monkeypatch, tmp_path):
    monkeypatch.setenv("CODEX_HOME", str(tmp_path))
    monkeypatch.setattr(codex_models, "_catalogs", {})
    monkeypatch.setattr(
        codex_models, "airgap_status", lambda *_: {"airgapStrict": False}
    )


def _cache(tmp_path, fetched_at) -> None:
    models = [
        {"slug": "gpt-5.5-pro", "visibility": "list"},
        {"slug": " ", "visibility": "list"},
        {"display_name": "no slug", "visibility": "list"},
    ]
    payload = {"fetched_at": fetched_at, "models": models}
    (tmp_path / "models_cache.json").write_text(json.dumps(payload), encoding="utf-8")


def test_a_pro_model_is_a_flagship():
    assert codex_models._model_tier("gpt-5.5-pro") == "flagship"


def test_the_cache_keeps_named_models_and_its_date(tmp_path):
    _cache(tmp_path, "2026-11-29T10:00:00Z")
    catalog = codex_models._cached_catalog()
    assert [(m["value"], m["tier"]) for m in catalog["models"]] == [
        ("gpt-5.5-pro", "flagship")
    ]
    assert catalog["source"] == "cache" and catalog["fetchedAt"] == 1795946400.0


def test_a_cache_date_that_is_not_one_is_no_date(tmp_path):
    _cache(tmp_path, "yesterday")
    catalog = codex_models._cached_catalog()
    assert catalog["source"] == "cache" and catalog["fetchedAt"] is None


def test_a_cli_that_cannot_be_stat_is_keyed_by_its_path(monkeypatch, tmp_path):
    gone = str(tmp_path / "bin" / "codex")
    monkeypatch.setattr(codex_models, "find_executable", lambda name: gone)
    discover = Mock(return_value=[{"value": "gpt-5.5"}])
    monkeypatch.setattr(codex_models, "_discover_models", discover)
    assert codex_models.codex_model_catalog()["source"] == "live"
    (key,) = codex_models._catalogs
    assert key[2:] == (gone, 0, 0)
