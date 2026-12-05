"""Azure OpenAI as a real provider: a deployment of the person's own resource.

The endpoint is checked before any key travels to it (an Azure OpenAI host,
https only); the models are the deployments named in Settings; the key test
asks the model list, then one token of the default deployment; every place
that lists providers knows it. Microsoft's v1 API
(learn.microsoft.com/azure/foundry/openai/api-version-lifecycle, read
2026-12-05): `<resource>/openai/v1`, no `api-version`, `model` = deployment.
"""

from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
from pathlib import Path

import azure_openai_provider as azure
import httpx
import pytest

from tests.backend.provider_api_world import World, world  # noqa: F401  (fixture)

ROOT = "https://res.openai.azure.com/openai/v1"
_ENV = (
    "AZURE_OPENAI_API_KEY",
    "AZURE_OPENAI_BASE_URL",
    "AZURE_OPENAI_ENDPOINT",
    "AZURE_OPENAI_DEPLOYMENTS",
    "AZURE_OPENAI_DEPLOYMENT",
)


@pytest.fixture(autouse=True)
def _no_azure_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in _ENV:
        monkeypatch.delenv(name, raising=False)


def _configured(
    monkeypatch: pytest.MonkeyPatch, deployments: str = "gpt-5, gpt-5-mini"
) -> None:
    monkeypatch.setenv("AZURE_OPENAI_API_KEY", "azure-test-0000")
    monkeypatch.setenv("AZURE_OPENAI_BASE_URL", "https://res.openai.azure.com")
    monkeypatch.setenv("AZURE_OPENAI_DEPLOYMENTS", deployments)


# ---------------------------------------------------------------------------
# Endpoint and deployments
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("typed", "root"),
    [
        ("https://res.openai.azure.com", ROOT),
        ("  https://RES.openai.azure.com/openai/v1/ ", ROOT),
        (
            "https://res.openai.azure.com/openai/deployments/gpt-5/chat/completions"
            "?api-version=2025-01-01-preview",
            ROOT,
        ),
        (
            "https://res.services.ai.azure.com/api/projects/p1",
            "https://res.services.ai.azure.com/openai/v1",
        ),
        ("https://res.openai.azure.us:443/", "https://res.openai.azure.us/openai/v1"),
        (
            "https://res.openai.azure.cn:8443",
            "https://res.openai.azure.cn:8443/openai/v1",
        ),
    ],
)
def test_any_pasted_resource_url_becomes_its_v1_root(typed, root):
    assert azure.normalize_endpoint(typed) == root


@pytest.mark.parametrize(
    "typed",
    [
        "http://res.openai.azure.com",
        "https://evil.example.com",
        "https://res.openai.azure.com.evil.example",
        "https://openai.azure.com",
        "https://user:pw@res.openai.azure.com",
        "",
        None,
    ],
)
def test_no_key_travels_to_a_host_that_is_not_a_resource(typed):
    with pytest.raises(ValueError):
        azure.normalize_endpoint(typed)


def test_the_deployments_are_azure_names_in_order_the_default_first(monkeypatch):
    assert azure.parse_deployments("gpt-5, gpt-5-mini;o4.mini\nbad! gpt-5 _x") == [
        "gpt-5",
        "gpt-5-mini",
        "o4.mini",
    ]
    assert azure.env_deployments() == []
    assert azure.default_deployment() is None
    monkeypatch.setenv("AZURE_OPENAI_DEPLOYMENTS", "gpt-5, gpt-5-mini")
    monkeypatch.setenv("AZURE_OPENAI_DEPLOYMENT", "gpt-5-mini")
    assert azure.env_deployments() == ["gpt-5-mini", "gpt-5"]
    assert azure.catalog() == [
        {
            "value": "gpt-5-mini",
            "label": "gpt-5-mini",
            "tier": "standard",
            "supportsThinking": False,
        },
        {
            "value": "gpt-5",
            "label": "gpt-5",
            "tier": "standard",
            "supportsThinking": False,
        },
    ]


def test_the_environment_config_needs_a_key_and_a_resource(monkeypatch):
    assert azure.env_config() is None
    monkeypatch.setenv("AZURE_OPENAI_API_KEY", "azure-test-0000")
    assert azure.env_config() is None  # no endpoint
    monkeypatch.setenv("AZURE_OPENAI_ENDPOINT", "https://evil.example.com")
    assert azure.env_endpoint() is None
    assert azure.env_config() is None
    monkeypatch.setenv("AZURE_OPENAI_ENDPOINT", "https://res.openai.azure.com")
    assert azure.env_config() == {
        "api_key": "azure-test-0000",
        "model": "",
        "base_url": ROOT,
    }
    monkeypatch.setenv("AZURE_OPENAI_DEPLOYMENTS", "gpt-5")
    assert azure.env_config()["model"] == "gpt-5"
    assert azure.is_azure_openai(" Azure_OpenAI ")
    assert not azure.is_azure_openai("openai")


# ---------------------------------------------------------------------------
# Key test
# ---------------------------------------------------------------------------


def _check(
    handler, deployment: str | None = "gpt-5", endpoint: str = ROOT, key: str = "k"
):
    return asyncio.run(
        azure.check_key(
            key, endpoint, deployment, transport=httpx.MockTransport(handler)
        )
    )


def test_a_key_is_asked_on_the_model_list_then_one_token_of_the_deployment():
    asked: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        asked.append(request)
        return httpx.Response(200, json={"data": []})

    assert _check(handler) == {"success": True}
    assert [str(r.url) for r in asked] == [f"{ROOT}/models", f"{ROOT}/chat/completions"]
    assert all(r.headers["api-key"] == "k" for r in asked)
    assert json.loads(asked[1].content) == {
        "model": "gpt-5",
        "messages": [{"role": "user", "content": "ping"}],
        "max_completion_tokens": 1,
    }


@pytest.mark.parametrize(
    ("status", "ok"), [(400, True), (429, True), (404, False), (500, False)]
)
def test_the_deployment_probe_tells_a_missing_deployment(status, ok):
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/models"):
            return httpx.Response(200, json={"data": []})
        return httpx.Response(status)

    result = _check(handler)
    assert result["success"] is ok
    if status == 404:
        assert (
            result["error"]
            == 'No deployment named "gpt-5" on this Azure OpenAI resource'
        )
    if status == 500:
        assert result["error"] == "Azure OpenAI answered HTTP 500"


@pytest.mark.parametrize(
    ("status", "error"),
    [
        (401, "Azure OpenAI refused the key (HTTP 401)"),
        (404, "No Azure OpenAI v1 API at this endpoint (HTTP 404)"),
    ],
)
def test_a_refused_key_or_a_wrong_endpoint_is_said(status, error):
    assert _check(lambda request: httpx.Response(status)) == {
        "success": False,
        "error": error,
    }


def test_without_a_deployment_only_the_key_is_checked():
    asked: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        asked.append(str(request.url))
        return httpx.Response(200, json={})

    assert _check(handler, deployment=None) == {"success": True}
    assert asked == [f"{ROOT}/models"]


def test_the_key_test_refuses_before_any_request():
    def handler(
        request: httpx.Request,
    ) -> httpx.Response:  # pragma: no cover - never asked
        raise AssertionError(request.url)

    assert _check(handler, endpoint="https://evil.example.com")["success"] is False
    assert _check(handler, key="  ") == {
        "success": False,
        "error": "No Azure OpenAI key configured",
    }


def test_an_unreachable_resource_names_the_error_not_the_key():
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("down")

    assert _check(handler, key="azure-test-0000") == {
        "success": False,
        "error": "Azure OpenAI unreachable: ConnectError",
    }


def test_the_local_api_tests_an_azure_key_on_the_typed_resource(world: World):
    world.net.on("GET", f"{ROOT}/models", httpx.Response(200, json={"data": []}))
    world.net.on("POST", f"{ROOT}/chat/completions", httpx.Response(404))
    answer = world.client().post(
        "/providers/test-key/azure-openai",
        json={
            "api_key": "azure-test-0000",
            "base_url": "https://res.openai.azure.com",
            "deployment": "gpt-5",
        },
    )
    assert answer.status_code == 200
    assert answer.json()["success"] is False
    assert world.validated[("azure-openai", "azure-test-0000")] is False

    sent = world.client().post(
        "/providers/test-key/azure-openai",
        json={"api_key": "azure-test-0000", "base_url": "https://evil.example.com"},
    )
    assert sent.json()["success"] is False
    assert [str(r.url) for r in world.net.asked] == [
        f"{ROOT}/models",
        f"{ROOT}/chat/completions",
    ]


def test_the_env_config_route_reads_the_resource(world: World, monkeypatch):
    import provider_api

    _configured(monkeypatch)
    assert provider_api.get_env_provider_config("azure-openai") == {
        "api_key": "azure-test-0000",
        "model": "gpt-5",
        "base_url": ROOT,
    }


# ---------------------------------------------------------------------------
# The agent client
# ---------------------------------------------------------------------------


class _Request:
    def __init__(self, model: str, tmp_path: Path, thinking: int | None = None):
        self.model = model
        self.agent_type = "coder"
        self.project_dir = tmp_path
        self.spec_dir = tmp_path / "spec"
        self.max_thinking_tokens = thinking

    def prompt(self, *, tool_use_hint: bool) -> str:
        return "system"


def test_the_factory_runs_a_named_deployment_on_the_v1_api(monkeypatch, tmp_path):
    from core import client
    from core.agent_client import CompatibleProviderAgentClient
    from phase_config import THINKING_BUDGET_MAP

    _configured(monkeypatch)
    assert client._PROVIDER_ALIASES["azure_openai"] == "azure-openai"
    builder = client._CLIENT_BUILDERS["azure-openai"]
    agent = builder(_Request("gpt-5-mini", tmp_path, THINKING_BUDGET_MAP["high"]))
    assert isinstance(agent, CompatibleProviderAgentClient)
    assert agent.model == "gpt-5-mini"
    assert agent.provider_name() == "azure-openai"
    assert agent._api_base == f"{ROOT}/chat/completions"
    assert agent._effort_params == {"reasoning_effort": "high"}
    assert agent._prompt_cache_key is None
    assert agent._cache_headers == {}


def test_an_id_of_another_provider_runs_on_the_default_deployment(
    monkeypatch, tmp_path
):
    from core.azure_openai_client import build_azure_openai_client, deployment_for

    _configured(monkeypatch)
    assert deployment_for("claude-sonnet-4-6") == "gpt-5"
    assert deployment_for("") == "gpt-5"
    assert (
        build_azure_openai_client(_Request("claude-sonnet-4-6", tmp_path)).model
        == "gpt-5"
    )
    monkeypatch.delenv("AZURE_OPENAI_DEPLOYMENTS")
    # No list: the task names its deployment itself.
    assert deployment_for("my-deployment") == "my-deployment"
    with pytest.raises(ValueError, match="No Azure OpenAI deployment configured"):
        deployment_for("")


def test_the_factory_refuses_without_a_key_or_a_resource(monkeypatch, tmp_path):
    from core.azure_openai_client import build_azure_openai_client

    with pytest.raises(ValueError, match="No API key configured for azure-openai"):
        build_azure_openai_client(_Request("gpt-5", tmp_path))
    monkeypatch.setenv("AZURE_OPENAI_API_KEY", "azure-test-0000")
    monkeypatch.setenv("AZURE_OPENAI_BASE_URL", "https://evil.example.com")
    with pytest.raises(ValueError, match="No valid Azure OpenAI endpoint"):
        build_azure_openai_client(_Request("gpt-5", tmp_path))


def test_one_shot_calls_run_the_default_deployment(monkeypatch, tmp_path):
    from core import oneshot
    from core.agent_client import CompatibleProviderAgentClient

    _configured(monkeypatch)
    assert oneshot.drives_itself("azure-openai")
    assert oneshot._resolve_model("azure-openai", None, None) == "gpt-5"
    monkeypatch.delenv("AZURE_OPENAI_DEPLOYMENTS")
    assert oneshot._resolve_model("azure-openai", None, None) == ""
    _configured(monkeypatch)
    agent = oneshot._build_client(
        "azure-openai", "gpt-5", "system", str(tmp_path), None, 3, chosen=True
    )
    assert isinstance(agent, CompatibleProviderAgentClient)
    assert agent.model == "gpt-5"


def test_the_effort_plan_and_the_models_catalog_know_azure(monkeypatch):
    from core.effort_plan import describe_effort
    from core.llm_optimization import compatible_effort_params
    from provider_models_catalog import list_models

    assert compatible_effort_params("azure-openai", "gpt-5", None) is None
    plan = describe_effort("azure_openai", "gpt-5")
    assert plan["control"] == "native"
    assert plan["levels"]["ultrathink"] == "high"
    _configured(monkeypatch)
    listed = list_models("azure-openai", force_refresh=True)
    assert listed["source"] == "live"
    assert [m["value"] for m in listed["models"]] == ["gpt-5", "gpt-5-mini"]


def test_every_provider_list_knows_azure_openai(monkeypatch):
    from services.provider_registry import ProviderRegistry
    from skills_registry.providers import load_providers

    root = Path(__file__).resolve().parents[1]
    listed = json.loads(
        (root / "config/configured_providers.json").read_text(encoding="utf-8")
    )
    assert "azure-openai" in {p["name"] for p in listed["providers"]}
    assert load_providers()["azure-openai"].adapter == "CompatibleProviderAgentClient"
    monkeypatch.delenv("AZURE_OPENAI_DEPLOYMENTS", raising=False)
    monkeypatch.delenv("AZURE_OPENAI_DEPLOYMENT", raising=False)
    names = {p["name"] for p in ProviderRegistry().get_all_providers()}
    assert "azure-openai" not in names, "nothing to pick without a deployment"
    _configured(monkeypatch)
    offered = {p["name"]: p for p in ProviderRegistry().get_all_providers()}
    assert [m["value"] for m in offered["azure-openai"]["models"]] == [
        "gpt-5",
        "gpt-5-mini",
    ]


def test_phase_config_starts_azure_on_the_default_deployment(tmp_path):
    """Read in a fresh interpreter: `phase_config` reads it at import."""
    backend = Path(__file__).resolve().parents[1] / "apps" / "backend"
    code = (
        "import json, phase_config as p; "
        "print(json.dumps(sorted(set(p.PROVIDER_DEFAULT_MODELS['azure-openai'].values()))))"
    )
    base = {k: v for k, v in os.environ.items() if not k.startswith("AZURE_OPENAI_")}
    answers = []
    for extra in (
        {"AZURE_OPENAI_DEPLOYMENTS": " gpt-5, gpt-5-mini"},
        {"AZURE_OPENAI_DEPLOYMENT": "o4-mini", "AZURE_OPENAI_DEPLOYMENTS": "gpt-5"},
        {},
    ):
        out = subprocess.run(
            [sys.executable, "-c", code],
            cwd=tmp_path,
            env={**base, "PYTHONPATH": str(backend), **extra},
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=True,
            timeout=120,
        ).stdout
        answers.append(json.loads(out.strip().splitlines()[-1]))
    assert answers == [["gpt-5"], ["o4-mini"], [""]]
