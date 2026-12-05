"""Azure OpenAI: OpenAI models deployed in the person's own Azure resource.

Driven by `CompatibleProviderAgentClient` like Mistral or the gateways, on the
v1 API that Azure serves since August 2025
(https://learn.microsoft.com/azure/foundry/openai/api-version-lifecycle):
`https://<resource>.openai.azure.com/openai/v1/`, the OpenAI request format,
no `api-version` parameter, and `model` naming a **deployment** of the
resource, not a model id. What differs from the other providers is what this
module holds:

- the endpoint is the person's resource, so it is checked before any key
  travels to it (`normalize_endpoint`): https on an Azure OpenAI host only,
  reduced to its origin plus `/openai/v1` whatever was pasted (a portal URL,
  a Foundry project URL, a legacy `/openai/deployments/...` URL);
- the models are the resource's deployments. An API key cannot list them
  (the deployment list is on Azure's management plane), so the person names
  them on the provider page and they reach the backend in
  `AZURE_OPENAI_DEPLOYMENTS`, the first being the default;
- the key test asks the model list with the key, then sends a one-token
  request to the default deployment, so a wrong deployment name is said at
  test time instead of at the first task.

A leaf: it imports nothing from the backend, so `core.client`,
`core.oneshot`, `provider_api` and `provider_models_catalog` can all read it.
"""

from __future__ import annotations

import os
import re
from typing import Any
from urllib.parse import urlsplit

import httpx

PROVIDER = "azure-openai"
#: Every spelling the provider may arrive under, mapped to `PROVIDER`.
ALIASES = {"azure-openai": PROVIDER, "azure_openai": PROVIDER, "azureopenai": PROVIDER}

KEY_ENV = "AZURE_OPENAI_API_KEY"
#: `AZURE_OPENAI_BASE_URL` is the name the app writes (the `<NAME>_BASE_URL`
#: of every provider); `AZURE_OPENAI_ENDPOINT` is Microsoft's own.
ENDPOINT_ENVS = ("AZURE_OPENAI_BASE_URL", "AZURE_OPENAI_ENDPOINT")
DEPLOYMENTS_ENV = "AZURE_OPENAI_DEPLOYMENTS"
DEPLOYMENT_ENV = "AZURE_OPENAI_DEPLOYMENT"

#: The hosts of an Azure OpenAI resource: public cloud (classic and Foundry),
#: Azure Government and Azure China. A private endpoint keeps the same name.
HOST_SUFFIXES = (
    ".openai.azure.com",
    ".services.ai.azure.com",
    ".cognitiveservices.azure.com",
    ".openai.azure.us",
    ".cognitiveservices.azure.us",
    ".openai.azure.cn",
    ".cognitiveservices.azure.cn",
)

API_PATH = "/openai/v1"

# Azure's rule for a deployment name: letters, digits, `-`, `_` and `.`,
# up to 64 characters.
_DEPLOYMENT = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}")
_SEPARATORS = re.compile(r"[\s,;]+")
_HTTP_TIMEOUT = httpx.Timeout(10.0, connect=4.0)


def is_azure_openai(provider: str | None) -> bool:
    """Whether `provider` names Azure OpenAI, in any of its spellings."""
    return (provider or "").strip().lower() in ALIASES


def normalize_endpoint(url: str | None) -> str:
    """The v1 API root of an Azure OpenAI resource URL.

    Raises ValueError for anything that is not https on an Azure OpenAI host:
    the key would travel to it.
    """
    text = (url or "").strip()
    if not text:
        raise ValueError("No Azure OpenAI endpoint configured")
    parts = urlsplit(text)
    host = (parts.hostname or "").lower()
    if parts.scheme != "https" or parts.username or parts.password:
        raise ValueError("The Azure OpenAI endpoint must be an https URL")
    if not any(
        host.endswith(suffix) and host != suffix[1:] for suffix in HOST_SUFFIXES
    ):
        raise ValueError(
            "The Azure OpenAI endpoint must be an Azure OpenAI resource "
            "(https://<resource>.openai.azure.com)"
        )
    port = f":{parts.port}" if parts.port and parts.port != 443 else ""
    return f"https://{host}{port}{API_PATH}"


def parse_deployments(text: str | None) -> list[str]:
    """The deployment names of a list typed on the provider page.

    Commas, semicolons, spaces and new lines separate them; a name Azure
    would refuse is dropped, as is a repeat.
    """
    names: list[str] = []
    for name in _SEPARATORS.split(text or ""):
        if _DEPLOYMENT.fullmatch(name) and name not in names:
            names.append(name)
    return names


def env_key() -> str | None:
    """The key from the environment, or None."""
    return (os.environ.get(KEY_ENV) or "").strip() or None


def env_endpoint() -> str | None:
    """The v1 root of the endpoint from the environment, or None.

    None as well for an endpoint `normalize_endpoint` refuses: nothing is
    sent to it.
    """
    for name in ENDPOINT_ENVS:
        value = (os.environ.get(name) or "").strip()
        if value:
            try:
                return normalize_endpoint(value)
            except ValueError:
                return None
    return None


def env_deployments() -> list[str]:
    """The deployments named on the provider page, the default first.

    Read when asked, not at import, so the long-running API follows a list
    changed after it started.
    """
    default = parse_deployments(os.environ.get(DEPLOYMENT_ENV))
    listed = parse_deployments(os.environ.get(DEPLOYMENTS_ENV))
    return default[:1] + [name for name in listed if name not in default[:1]]


def default_deployment() -> str | None:
    """The deployment a task runs when it names none, or None."""
    names = env_deployments()
    return names[0] if names else None


def catalog() -> list[dict[str, Any]]:
    """The deployments as entries of a model list.

    Nothing is known of the model behind a name (`gpt-5` may deploy any
    version), so no tier, price or window is invented for it.
    """
    return [
        {"value": name, "label": name, "tier": "standard", "supportsThinking": False}
        for name in env_deployments()
    ]


def env_config() -> dict[str, Any] | None:
    """The provider's configuration from the environment, or None.

    None without a key or without a usable endpoint: a run could not start.
    """
    key = env_key()
    endpoint = env_endpoint()
    if not key or not endpoint:
        return None
    return {"api_key": key, "model": default_deployment() or "", "base_url": endpoint}


def _failure(status: int, deployment: str | None = None) -> str:
    if status in (401, 403):
        return f"Azure OpenAI refused the key (HTTP {status})"
    if status == 404 and deployment:
        return f'No deployment named "{deployment}" on this Azure OpenAI resource'
    if status == 404:
        return "No Azure OpenAI v1 API at this endpoint (HTTP 404)"
    return f"Azure OpenAI answered HTTP {status}"


async def check_key(
    api_key: str,
    endpoint: str | None,
    deployment: str | None = None,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> dict[str, Any]:
    """Whether `api_key` opens the resource at `endpoint`, and its deployment.

    The model list refuses a bad key (401). With a deployment, a request of
    one token then tells a deployment that does not exist (404) from one that
    answers; a 400 or a 429 there still proves it exists. Never raises: the
    answer is `{"success": bool, "error"?: str}`.
    """
    try:
        root = normalize_endpoint(endpoint)
    except ValueError as exc:
        return {"success": False, "error": str(exc)}
    if not (api_key or "").strip():
        return {"success": False, "error": "No Azure OpenAI key configured"}
    headers = {"api-key": api_key.strip()}
    try:
        async with httpx.AsyncClient(
            timeout=_HTTP_TIMEOUT, transport=transport
        ) as client:
            resp = await client.get(f"{root}/models", headers=headers)
            if resp.status_code != 200:
                return {"success": False, "error": _failure(resp.status_code)}
            if not deployment:
                return {"success": True}
            probe = await client.post(
                f"{root}/chat/completions",
                headers=headers,
                json={
                    "model": deployment,
                    "messages": [{"role": "user", "content": "ping"}],
                    "max_completion_tokens": 1,
                },
            )
    except httpx.HTTPError as exc:
        return {
            "success": False,
            "error": f"Azure OpenAI unreachable: {type(exc).__name__}",
        }
    if probe.status_code in (200, 400, 429):
        return {"success": True}
    return {"success": False, "error": _failure(probe.status_code, deployment)}
