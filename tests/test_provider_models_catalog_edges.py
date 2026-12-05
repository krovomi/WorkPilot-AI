"""Provider model catalogue edges: the cache that cannot be read or written,
API keys found under an alias, pagination that loops, the OpenAI-compatible
providers (Mistral, DeepSeek, Grok) and the fallbacks of ``list_models``.

httpx and the provider configuration are faked: no server is contacted and no
real key is read.
"""

from __future__ import annotations

import importlib
import json
import sys
import time
import types

import httpx
import provider_models_catalog as cat
import pytest

_KEY_VARS = (
    "ANTHROPIC_API_KEY",
    "CLAUDE_API_KEY",
    "GOOGLE_API_KEY",
    "GEMINI_API_KEY",
    "OPENAI_API_KEY",
    "MISTRAL_API_KEY",
    "MISTRAL_BASE_URL",
    "DEEPSEEK_BASE_URL",
    "GROK_BASE_URL",
    "OLLAMA_BASE_URL",
    "LOCAL_LLM_BASE_URL",
)


@pytest.fixture(autouse=True)
def _isolate(monkeypatch, tmp_path):
    for name in _KEY_VARS:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(cat, "CACHE_PATH", tmp_path / "catalog.json")


def _config(monkeypatch, configs: dict[str, dict] | None = None, *, broken=False):
    """Install a stand-in for ``src.connectors.llm_config``."""

    def load_provider_config(provider: str):
        if broken:
            raise RuntimeError("config store unreadable")
        return (configs or {}).get(provider)

    module = types.ModuleType("src.connectors.llm_config")
    module.load_provider_config = load_provider_config
    monkeypatch.setitem(sys.modules, "src.connectors.llm_config", module)


class _Resp:
    def __init__(self, payload, status: int = 200):
        self._payload = payload
        self.status_code = status

    def raise_for_status(self):
        if self.status_code >= 400:
            request = httpx.Request("GET", "https://api.example.test")
            raise httpx.HTTPStatusError(
                "refused", request=request, response=httpx.Response(self.status_code)
            )

    def json(self):
        return self._payload


class _Client:
    def __init__(self, answer):
        self.answer = answer
        self.urls: list[str] = []

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def get(self, url, **kwargs):
        self.urls.append(url)
        return self.answer(url, kwargs)


def _serve(monkeypatch, answer) -> _Client:
    client = _Client(answer)
    monkeypatch.setattr(cat.httpx, "Client", lambda *a, **kw: client)
    return client


# --- thinking, cache ----------------------------------------------------------------------


def test_thinking_support_for_grok_and_mistral() -> None:
    assert cat._supports_thinking("grok", "grok-4.1") is True
    assert cat._supports_thinking("grok", "grok-2-mini") is False
    assert cat._supports_thinking("mistral", "magistral-medium") is True
    assert cat._supports_thinking("mistral", "mistral-large") is False
    # A provider without a known reasoning family claims none.
    assert cat._supports_thinking("copilot", "anything") is False


def test_an_unreadable_cache_is_empty(tmp_path) -> None:
    cat.CACHE_PATH.write_text("{broken", encoding="utf-8")
    assert cat._read_cache() == {}


def test_a_cache_that_cannot_be_written_is_left_as_is(monkeypatch, tmp_path) -> None:
    folder = tmp_path / "is-a-folder"
    folder.mkdir()
    monkeypatch.setattr(cat, "CACHE_PATH", folder)
    cat._write_cache({"openai": {}})
    assert folder.is_dir() and list(folder.iterdir()) == []


def test_a_fresh_cache_entry_answers_and_a_stale_one_does_not(monkeypatch) -> None:
    models = [{"value": "gpt-5", "label": "GPT-5", "tier": "flagship"}]
    cat.CACHE_PATH.write_text(
        json.dumps(
            {
                "openai": {"fetched_at": time.time(), "models": models},
                "mistral": {"fetched_at": 0, "models": models},
            }
        ),
        encoding="utf-8",
    )
    answer = cat.list_models("openai")
    assert answer["source"] == "cache" and answer["models"] == models
    assert cat._cached_entry("mistral") is None


# --- API keys -----------------------------------------------------------------------------


def test_no_key_when_the_provider_configuration_cannot_load(monkeypatch) -> None:
    monkeypatch.setitem(sys.modules, "src.connectors.llm_config", None)
    assert cat._api_key_for("openai") is None


def test_a_key_saved_under_the_alias_is_used(monkeypatch) -> None:
    _config(monkeypatch, {"anthropic": {"api_key": " sk-ant-test "}})
    assert cat._api_key_for("claude") == "sk-ant-test"


def test_a_key_in_the_alias_variable_is_used(monkeypatch) -> None:
    _config(monkeypatch, {})
    monkeypatch.setenv("GOOGLE_API_KEY", "g-test")
    assert cat._api_key_for("gemini") == "g-test"


# --- Anthropic, OpenAI, Google ------------------------------------------------------------


def test_anthropic_pagination_without_a_cursor_is_refused(monkeypatch) -> None:
    monkeypatch.setattr(cat, "_api_key_for", lambda provider: "k")
    _serve(monkeypatch, lambda url, kw: _Resp({"data": [], "has_more": True}))
    with pytest.raises(ValueError, match="pagination"):
        cat._fetch_anthropic()


def test_openai_keeps_only_the_families_it_offers(monkeypatch) -> None:
    monkeypatch.setattr(cat, "_api_key_for", lambda provider: "k")
    _serve(
        monkeypatch,
        lambda url, kw: _Resp(
            {"data": [{"id": "gpt-5"}, {"id": "babbage-002"}, {"id": "gpt-5"}]}
        ),
    )
    assert [m["value"] for m in cat._fetch_openai()] == ["gpt-5"]


def test_chatgpt_ids_are_humanized() -> None:
    assert cat._humanize_openai("chatgpt-4o-latest") == "ChatGPT 4O-LATEST"
    assert cat._humanize_openai("o4-mini") == "o4-mini"


def test_google_without_a_key_lists_nothing(monkeypatch) -> None:
    monkeypatch.setattr(cat, "_api_key_for", lambda provider: None)
    assert cat._fetch_google() == []


def test_google_pagination_that_repeats_a_token_is_refused(monkeypatch) -> None:
    monkeypatch.setattr(cat, "_api_key_for", lambda provider: "k")
    _serve(monkeypatch, lambda url, kw: _Resp({"models": [], "nextPageToken": "same"}))
    with pytest.raises(ValueError, match="pagination"):
        cat._fetch_google()


def test_google_drops_other_families_and_non_text_models(monkeypatch) -> None:
    monkeypatch.setattr(cat, "_api_key_for", lambda provider: "k")
    text = ["generateContent"]
    _serve(
        monkeypatch,
        lambda url, kw: _Resp(
            {
                "models": [
                    {
                        "name": "models/gemini-1.5-pro",
                        "supportedGenerationMethods": text,
                    },
                    {
                        "name": "models/gemini-3-pro-image",
                        "supportedGenerationMethods": text,
                    },
                    {
                        "name": "models/gemini-3.1-pro",
                        "displayName": "Gemini 3.1 Pro",
                        "supportedGenerationMethods": text,
                    },
                ]
            }
        ),
    )
    assert [m["value"] for m in cat._fetch_google()] == ["gemini-3.1-pro"]


# --- OpenAI-compatible providers ---------------------------------------------------------------


def test_compatible_providers_without_a_key_list_nothing(monkeypatch) -> None:
    monkeypatch.setattr(cat, "_api_key_for", lambda provider: None)
    assert cat._fetch_mistral() == []


@pytest.mark.parametrize(
    ("base", "expected"),
    [
        ("https://api.mistral.ai/v1", "https://api.mistral.ai/v1/models"),
        ("https://api.mistral.ai/v1/models", "https://api.mistral.ai/v1/models"),
        ("https://api.mistral.ai/", "https://api.mistral.ai/v1/models"),
    ],
)
def test_mistral_lists_its_chat_models_from_any_base(
    monkeypatch, base: str, expected: str
) -> None:
    monkeypatch.setattr(cat, "_api_key_for", lambda provider: "k")
    _config(monkeypatch, broken=True)
    monkeypatch.setenv("MISTRAL_BASE_URL", base)
    client = _serve(
        monkeypatch,
        lambda url, kw: _Resp(
            {
                "data": [
                    {"id": ""},
                    {"id": "mistral-embed"},
                    {"id": "open-mixtral"},
                    {"id": "magistral-medium-latest"},
                ]
            }
        ),
    )
    models = cat._fetch_mistral()
    assert client.urls == [expected]
    assert models == [
        {
            "value": "magistral-medium-latest",
            "label": "magistral-medium-latest",
            "tier": "flagship",
            "supportsThinking": True,
        }
    ]


def test_a_saved_base_url_wins_over_the_default(monkeypatch) -> None:
    monkeypatch.setattr(cat, "_api_key_for", lambda provider: "k")
    _config(monkeypatch, {"deepseek": {"base_url": "https://proxy.example.test/v1/"}})
    client = _serve(
        monkeypatch, lambda url, kw: _Resp({"data": [{"id": "deepseek-chat"}]})
    )
    assert [m["value"] for m in cat._fetch_deepseek()] == ["deepseek-chat"]
    assert client.urls == ["https://proxy.example.test/v1/models"]


def test_grok_drops_image_models(monkeypatch) -> None:
    monkeypatch.setattr(cat, "_api_key_for", lambda provider: "k")
    _config(monkeypatch, {})
    _serve(
        monkeypatch,
        lambda url, kw: _Resp({"data": [{"id": "grok-4"}, {"id": "grok-4-image"}]}),
    )
    assert [m["value"] for m in cat._fetch_grok()] == ["grok-4"]


# --- local servers, Windsurf, registry -----------------------------------------------------------


def test_a_broken_configuration_falls_back_to_the_default_local_root(
    monkeypatch,
) -> None:
    _config(monkeypatch, broken=True)
    assert cat._local_llm_root("lmstudio") == "http://localhost:1234"


def test_windsurf_has_no_live_list() -> None:
    assert cat._fetch_windsurf() == []


@pytest.mark.parametrize(
    ("provider", "kept", "dropped"),
    [
        ("google", "gemini-3.1-pro", "gemini-3-pro-image"),
        ("mistral", "mistral-large-latest", "mistral-embed"),
        ("deepseek", "deepseek-reasoner", "janus-pro"),
        ("grok", "grok-4", "grok-4-image"),
    ],
)
def test_the_registry_uses_the_live_filter(
    provider: str, kept: str, dropped: str
) -> None:
    assert cat._registry_allows(provider, kept) is True
    assert cat._registry_allows(provider, dropped) is False


def test_a_registry_with_only_filtered_models_gives_nothing(monkeypatch) -> None:
    monkeypatch.setattr(
        cat.public_model_registry,
        "models_for",
        lambda provider, force_refresh=False: ([{"id": "mistral-embed"}], 1.0),
    )
    assert cat._fetch_registry("mistral") is None


# --- list_models fallbacks ----------------------------------------------------------------


def test_codex_keeps_its_own_list_when_the_api_list_is_not_live(monkeypatch) -> None:
    codex_models = importlib.import_module("codex_models")
    codex = {"provider": "openai-codex", "models": [{"value": "gpt-5-codex"}]}
    monkeypatch.setattr(
        codex_models, "codex_model_catalog", lambda force_refresh=False: codex
    )
    monkeypatch.setattr(cat, "_api_key_for", lambda provider: "k")
    monkeypatch.setattr(
        cat,
        "list_models",
        _only_codex_then(cat.list_models, {"source": "static", "models": []}),
    )
    assert cat.list_models("openai-codex") == codex


def _only_codex_then(real, api_answer):
    """``list_models`` for the Codex call, a fixed answer for the OpenAI one."""

    def list_models(provider: str, *, force_refresh: bool = False):
        if provider == "openai":
            return api_answer
        return real(provider, force_refresh=force_refresh)

    return list_models


def test_an_http_refusal_is_reported_and_the_static_list_answers(monkeypatch) -> None:
    def refuse():
        _Resp({}, status=401).raise_for_status()

    monkeypatch.setitem(cat._FETCHERS, "mistral", refuse)
    monkeypatch.setattr(
        cat.public_model_registry,
        "models_for",
        lambda provider, force_refresh=False: None,
    )
    answer = cat.list_models("mistral", force_refresh=True)
    assert answer["source"] == "static" and answer["error"] == "HTTP 401"
    assert answer["models"] == cat.STATIC_FALLBACK.get("mistral", [])
