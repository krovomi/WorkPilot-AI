"""The agent client of Azure OpenAI, one deployment of the person's resource.

`create_agent_client` hands it the resolved request; the endpoint, the key
and the deployments come from the environment the app builds from Settings
(`azure_openai_provider`). Kept out of `core/client.py`, which is at its size
ceiling.
"""

from __future__ import annotations

import logging
from typing import Any

import azure_openai_provider as azure

logger = logging.getLogger(__name__)


def deployment_for(model: str | None) -> str:
    """The deployment a request runs on.

    `model` is the deployment when it is one of the named deployments, or
    when none is named (the person typed it on the task). Otherwise it is
    an id left by another provider (`claude-…` after a switch): the default
    deployment runs instead, and the log says so.
    """
    names = azure.env_deployments()
    wanted = (model or "").strip()
    if wanted and (not names or wanted in names):
        return wanted
    if not names:
        raise ValueError(
            "No Azure OpenAI deployment configured: name one in Settings > "
            "AI accounts > Azure OpenAI"
        )
    if wanted:
        logger.warning(
            "[create_agent_client] %r is not an Azure OpenAI deployment of this "
            "resource; running on %r",
            wanted,
            names[0],
        )
    return names[0]


def azure_openai_client(
    model: str | None,
    *,
    system_prompt: str | None,
    project_dir: str | None,
    agent_type: str,
    spec_dir: str | None = None,
    max_thinking_tokens: int | None = None,
    max_turns: int = 50,
):
    """`CompatibleProviderAgentClient` on the resource's v1 API.

    No cache key is sent: Azure caches a repeated prefix by itself. The
    effort goes as `reasoning_effort`, which a deployment of a model without
    reasoning refuses; the client then retries without it.
    """
    from core.agent_client import CompatibleProviderAgentClient
    from core.llm_optimization import compatible_effort_params

    api_key = azure.env_key()
    if not api_key:
        raise ValueError("No API key configured for azure-openai")
    endpoint = azure.env_endpoint()
    if not endpoint:
        raise ValueError(
            "No valid Azure OpenAI endpoint configured "
            "(https://<resource>.openai.azure.com)"
        )
    deployment = deployment_for(model)
    effort_params = compatible_effort_params(
        azure.PROVIDER, deployment, max_thinking_tokens
    )
    logger.info(
        "[create_agent_client] Using CompatibleProviderAgentClient "
        "(provider=azure-openai, deployment=%s, agent_type=%s, effort=%s)",
        deployment,
        agent_type,
        effort_params,
    )
    return CompatibleProviderAgentClient(
        provider=azure.PROVIDER,
        model=deployment,
        api_key=api_key,
        base_url=endpoint,
        effort_params=effort_params,
        system_prompt=system_prompt,
        max_turns=max_turns,
        project_dir=project_dir,
        agent_type=agent_type,
        spec_dir=spec_dir,
    )


def build_azure_openai_client(req: Any):
    """The client `create_agent_client` builds for a resolved request."""
    return azure_openai_client(
        req.model,
        system_prompt=req.prompt(tool_use_hint=True),
        project_dir=str(req.project_dir),
        agent_type=req.agent_type,
        spec_dir=str(req.spec_dir),
        max_thinking_tokens=req.max_thinking_tokens,
    )
