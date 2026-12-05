"""Offline mode and the local model sources at their edges.

`test_offline_mode.py` routes tasks to local runtimes; here a provider that
is not local, an endpoint given with its API path, a policy file that lies
about its strictness, a strict route to a runtime that is remote or stopped,
a discovery that is redirected, the Ollama library's other links and
queries, and the provider the UI selected.
"""

from __future__ import annotations

import json
from pathlib import Path

import httpx
import offline_policy
import pytest
from offline_policy import local_model_catalog


def test_a_provider_that_is_not_local_has_no_offline_endpoint() -> None:
    with pytest.raises(ValueError, match="requires a local provider: anthropic"):
        offline_policy.local_endpoint("anthropic")


@pytest.mark.parametrize(
    ("given", "root"),
    [
        ("http://127.0.0.1:1234/v1", "http://127.0.0.1:1234"),
        ("http://localhost:1234/v1/chat/completions/", "http://localhost:1234"),
    ],
)
def test_an_endpoint_given_with_its_api_path_is_cut_to_its_root(
    given, root, monkeypatch
) -> None:
    monkeypatch.setenv("LMSTUDIO_BASE_URL", given)
    assert offline_policy.local_endpoint("lmstudio") == root


def _policy(root: Path, policy: dict) -> Path:
    (root / ".workpilot").mkdir(parents=True, exist_ok=True)
    (root / ".workpilot" / "offline-mode.json").write_text(
        json.dumps(policy), encoding="utf-8"
    )
    return root


def test_a_missing_spec_folder_is_skipped(tmp_path) -> None:
    _policy(tmp_path, {"airgapStrict": False})
    assert offline_policy.project_policies(None, tmp_path) == [{"airgapStrict": False}]


def test_a_policy_whose_strictness_is_not_a_yes_or_no_is_refused(tmp_path):
    _policy(tmp_path, {"airgapStrict": "yes"})
    with pytest.raises(ValueError, match="Invalid offline policy"):
        offline_policy.project_policies(tmp_path)


def _strict(root: Path) -> Path:
    return _policy(
        root,
        {
            "airgapStrict": True,
            "routing": {"coder": {"provider": "ollama", "model": "qwen3:8b"}},
        },
    )


def test_a_strict_route_to_a_remote_runtime_is_refused(tmp_path, monkeypatch):
    root = _strict(tmp_path)
    monkeypatch.setenv("OLLAMA_BASE_URL", "https://ollama.example.com")
    with pytest.raises(ValueError, match="loopback endpoint for ollama"):
        offline_policy.resolve_offline_route(root, root, "coder", "claude", "opus")


def test_a_strict_route_to_a_stopped_runtime_says_where_to_turn_it_off(
    tmp_path, monkeypatch
) -> None:
    root = _strict(tmp_path)
    monkeypatch.delenv("OLLAMA_BASE_URL", raising=False)
    monkeypatch.setattr(
        local_model_catalog,
        "detect_runtime",
        lambda _provider: {"available": False, "models": []},
    )
    with pytest.raises(ValueError) as refused:
        offline_policy.resolve_offline_route(root, root, "coder", "claude", "opus")
    message = str(refused.value)
    assert message.startswith("Local runtime ollama is not running, and coder")
    assert "replacing claude" in message
    assert offline_policy.STRICT_EXIT_HINT in message


def test_discovery_never_follows_a_redirect() -> None:
    handler = local_model_catalog._NoRedirect()
    with pytest.raises(ValueError, match="does not follow redirects"):
        handler.redirect_request(None, None, 302, "Found", {}, "http://evil.test/")


def test_discovery_of_a_provider_that_is_not_local_finds_nothing() -> None:
    assert local_model_catalog.detect_runtime("openai") == {
        "available": False,
        "models": [],
    }


def test_the_library_search_reads_only_its_links_and_the_query(monkeypatch):
    from official_ollama_catalog import search_models

    def get(url, **kwargs):
        return httpx.Response(
            200,
            text=(
                '<div><img src="/library/fake"></div>'
                '<a href="/library/qwen3">Qwen3</a>'
                '<a href="/library/llama4">Llama 4</a>'
            ),
            request=httpx.Request("GET", url),
        )

    monkeypatch.setattr(httpx, "get", get)
    assert search_models("qwen") == [
        {"value": "qwen3", "source": "https://ollama.com/library/qwen3"}
    ]


def test_the_provider_selected_in_the_ui_is_read_back() -> None:
    import provider_selection

    before = provider_selection.get_selected_provider()
    try:
        provider_selection.select_provider("mistral")
        assert provider_selection.get_selected_provider() == "mistral"
    finally:
        provider_selection.select_provider(before)
