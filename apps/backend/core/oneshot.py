"""
Provider-agnostic one-shot LLM completion
==========================================

A single helper for the lightweight utilities (task title, terminal name, spec
interview, visual-proof navigation) so they honour the **user's selected
provider** (Claude / Copilot / OpenAI / Windsurf / …) instead of hardcoding the
Claude Agent SDK.

Routing mirrors ``core.client.create_agent_client``:
  - claude / anthropic        → ``create_simple_client`` (lightweight, text-only)
  - copilot / openai / windsurf → the matching AgentClient directly (no project
                                  context required — works for context-free
                                  utilities like title generation)
  - any other provider        → ``create_agent_client`` when a project/spec
                                context is available (its own routing + fallback),
                                otherwise the Claude lightweight client.

Always single-turn, text-only (no tools). Callers post-process the returned
text (strip, parse JSON, …) and degrade gracefully when it is empty.
"""

from __future__ import annotations

import json
import logging
import os
from collections.abc import Callable
from pathlib import Path

logger = logging.getLogger(__name__)

# Providers `_build_client` drives itself, without borrowing another vendor's
# SDK. Providers outside `_DIRECT_PROVIDERS` need the task context to use their
# agent client, or fall back to Claude when no project context exists.
#
# For a build that is the right trade: the task runs. For a caller that is
# *comparing* providers it is the wrong one, because the answer comes back
# labelled with a vendor that never saw the prompt. `require_provider` is how
# such a caller says so; see `oneshot_completion`. It also keeps the model: a
# client that would retry on another model when the provider refuses this one
# (Copilot's `model_not_supported`) fails instead.
_DIRECT_PROVIDERS = frozenset(
    {
        "claude",
        "anthropic",
        "copilot",
        "openai",
        "windsurf",
        "google",
        "mistral",
        "deepseek",
        "grok",
        "openrouter",
        "huggingface",
        "azure-openai",
        "ollama",
        "local",
        "lmstudio",
        "lm-studio",
        "llama-cpp",
    }
)


def drives_itself(provider: str) -> bool:
    """True when `provider` runs its own models here rather than degrading."""
    return (provider or "").strip().lower() in _DIRECT_PROVIDERS


def runs_own_agent(
    provider: str, project_dir: str | None, spec_dir: str | None
) -> bool:
    """True when `provider` answers through its own agent client here.

    The CLIs (pi, OpenCode, Antigravity, the ACP agents such as Gemini CLI)
    have no context-free client: with a project and a spec directory,
    ``_build_client`` hands them to ``create_agent_client``, which drives
    each one with its own builder. That is still the named vendor answering,
    so a caller that refuses substitutes may take it. A name with no builder
    there (meta, aws, cursor, custom) would degrade to Claude: never this.
    """
    if not (project_dir and spec_dir):
        return False
    from core.client import _CLIENT_BUILDERS, _normalize_provider_name

    return _normalize_provider_name(provider or "") in _CLIENT_BUILDERS


# Cheap default model per provider for these tiny one-shot calls.
_DEFAULT_MODELS = {
    "claude": "claude-haiku-4-5",
    "anthropic": "claude-haiku-4-5",
    "copilot": "gpt-4o-mini",
    "openai": "gpt-4.1-mini",
    "windsurf": "claude-3.5-haiku",
    "google": "gemini-2.0-flash",
    "gemini": "gemini-2.0-flash",
    "mistral": "mistral-small-latest",
    "deepseek": "deepseek-chat",
    "grok": "grok-4-fast",
}
_FALLBACK_MODEL = "claude-haiku-4-5"

# Providers answering through `CompatibleProviderAgentClient` (OpenAI format,
# their own key): the base URLs live in `core.client._COMPATIBLE_PROVIDER_URLS`.
_COMPATIBLE = frozenset({"mistral", "deepseek", "grok", "openrouter", "huggingface"})


def _registry_default(provider: str) -> str | None:
    """The provider's fast model in the shipped registry, else its default."""
    from models_registry import get_default, get_tier

    entry = get_tier(provider, "fast") or get_default(provider)
    return entry.model_id if entry else None


# When the provider has no known cheap default (exotic provider), fall back to a
# model the task already uses (guaranteed valid for that provider).
_PHASE_MODEL_PRIORITY = ("qa_review", "qa_fixing", "spec", "planning", "coding")


def _model_from_task(spec_dir: Path | None) -> str | None:
    """Pick a model the task already uses, from task_metadata.json phaseModels."""
    if not spec_dir:
        return None
    try:
        meta_path = spec_dir / "task_metadata.json"
        if not meta_path.exists():
            return None
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        phase_models = meta.get("phaseModels") or {}
        if not isinstance(phase_models, dict):
            return None
        for key in _PHASE_MODEL_PRIORITY:
            value = phase_models.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip()
        for value in phase_models.values():
            if isinstance(value, str) and value.strip():
                return value.strip()
    except Exception:
        return None
    return None


def _resolve_model(provider: str, explicit: str | None, spec_dir: Path | None) -> str:
    if explicit:
        return explicit
    if provider == "azure-openai":
        # A deployment of the person's resource: no id is the same everywhere.
        from azure_openai_provider import default_deployment

        return default_deployment() or _model_from_task(spec_dir) or ""
    if provider in _COMPATIBLE:
        return (
            _DEFAULT_MODELS.get(provider)
            or _registry_default(provider)
            or _model_from_task(spec_dir)
            or _FALLBACK_MODEL
        )
    if provider == "openai":
        # Codex ChatGPT auth has its own account-specific model inventory. A
        # configured API key allows the cheap OpenAI API default instead.
        from core.codex_cli_client import (
            openai_model_uses_api_key,
            openai_uses_codex_cli,
        )

        if openai_uses_codex_cli() and not openai_model_uses_api_key(
            _DEFAULT_MODELS["openai"]
        ):
            return "default"
    default = _DEFAULT_MODELS.get(provider)
    if default:
        return default
    # Local providers have no fixed cheap default — prefer a model the task
    # already uses, then an env override, then a sensible local default. Never
    # fall back to _FALLBACK_MODEL (a Claude model) for a local provider.
    if provider in ("ollama", "local", "lmstudio", "lm-studio", "llama-cpp"):
        import os

        return (
            _model_from_task(spec_dir)
            or os.environ.get("OLLAMA_MODEL")
            or os.environ.get("LOCAL_LLM_MODEL")
            or "llama3.3"
        )
    return _model_from_task(spec_dir) or _FALLBACK_MODEL


class ProviderReportedError(RuntimeError):
    """An API failure the provider delivered as a message instead of raising.

    The Claude CLI turns a failed API call into an assistant message of its own
    ("There's an issue with the selected model (x). It may not exist or you may
    not have access to it.") tagged with ``error``. Read as text, that sentence
    became the completion: the prompt optimizer showed it as the optimized
    prompt, with "no changes needed".
    """

    def __init__(self, kind: str, message: str) -> None:
        super().__init__(message or kind)
        self.kind = kind


def _provider_reported_error(msg) -> ProviderReportedError | None:
    """The failure carried by ``msg``, when the Claude SDK flagged one."""
    raw = getattr(msg, "raw", None)
    if type(raw).__name__ != "AssistantMessage":
        return None
    kind = getattr(raw, "error", None)
    if not isinstance(kind, str) or not kind:
        return None
    return ProviderReportedError(kind, _extract_text(msg).strip())


def _error_code(error: Exception, message: str) -> str:
    from foundation.error_details import (
        AUTH,
        MODEL_UNAVAILABLE,
        PROVIDER_UNAVAILABLE,
        QUOTA,
        RATE_LIMIT,
        classify,
    )

    if isinstance(error, ProviderReportedError):
        code = {
            "authentication_failed": AUTH,
            "billing_error": QUOTA,
            "rate_limit": RATE_LIMIT,
            "server_error": PROVIDER_UNAVAILABLE,
            "model_not_found": MODEL_UNAVAILABLE,
        }.get(error.kind)
        if code:
            return code
        return classify(error.kind, message)
    return classify(type(error).__name__, message)


def _is_status_message(msg) -> bool:
    """Whether ``msg`` is a status line the client emits about itself.

    Every ``MessageRole.SYSTEM`` message an AgentClient yields is one (see
    ``AgentClient.notice`` and ``agents.session``): a provider error such as
    "Copilot auth error: …" arrives that way. Read as text, it became the
    completion, and the Arena offered it as a model's answer to vote for.
    """
    from core.agent_client import MessageRole

    return getattr(msg, "role", None) == MessageRole.SYSTEM


def _extract_text(msg) -> str:
    """Collect plain text from a provider-agnostic AgentMessage."""
    from core.agent_client import ContentBlockType

    text = ""
    for block in getattr(msg, "content", []) or []:
        if getattr(block, "type", None) == ContentBlockType.TEXT and getattr(
            block, "text", None
        ):
            text += block.text
    return text


def _claude_client(
    model: str,
    system_prompt: str | None,
    project_dir: str | None,
    thinking_level: str | None = None,
):
    from core.agent_client import ClaudeAgentClient
    from core.simple_client import create_simple_client

    # Without a level the agent type's own default applies (``None``). With one,
    # "none" has no budget and must say 0: ``None`` would mean "the default"
    # again, and a page set to no thinking would think at the default level.
    max_thinking_tokens = None
    if thinking_level:
        from phase_config import get_thinking_budget

        max_thinking_tokens = get_thinking_budget(thinking_level) or 0

    sdk = create_simple_client(
        agent_type="commit_message",  # text-only, no tools
        model=model,
        system_prompt=system_prompt,
        cwd=Path(project_dir) if project_dir else None,
        max_turns=1,
        max_thinking_tokens=max_thinking_tokens,
    )
    return ClaudeAgentClient(sdk)


def _build_client(
    provider: str,
    model: str,
    system_prompt: str | None,
    project_dir: str | None,
    spec_dir: str | None,
    max_turns: int,
    *,
    chosen: bool = False,
    thinking_level: str | None = None,
    exact_model: bool = False,
):
    cwd = str(Path(project_dir).resolve()) if project_dir else None
    from offline_policy import local_endpoint, resolve_offline_route

    # `chosen` says whether this pair is a decision taken for this call — the
    # Arena names one provider per contestant — or the fallback nobody asked
    # for. Outside strict mode an offline route is a default, and a default
    # does not get to answer a question the caller already answered.
    provider, model, offline_base_url = resolve_offline_route(
        Path(cwd or Path.cwd()),
        Path(spec_dir or cwd or Path.cwd()),
        "commit_message",
        provider,
        model,
        chosen=chosen,
    )

    if provider in ("claude", "anthropic"):
        return _claude_client(model, system_prompt, project_dir, thinking_level)

    if provider == "copilot":
        from core.agent_client import CopilotAgentClient

        return CopilotAgentClient(
            model=model,
            system_prompt=system_prompt,
            allowed_tools=[],
            cwd=cwd,
            agent_type="commit_message",
            max_turns=max_turns,
            # A caller that compares models wants this one's answer or a
            # failure, never another model's answer under its name.
            allow_model_fallback=not exact_model,
        )

    if provider == "openai":
        from core.agent_client import OpenAIAgentClient
        from core.codex_cli_client import (
            CodexCliAgentClient,
            openai_model_uses_api_key,
            openai_uses_codex_cli,
        )

        if openai_uses_codex_cli() and not openai_model_uses_api_key(model):
            return CodexCliAgentClient(
                model=None if model == _DEFAULT_MODELS["openai"] else model,
                system_prompt=system_prompt,
                project_dir=cwd or str(Path.cwd()),
                agent_type="commit_message",
            )

        return OpenAIAgentClient(
            model=model,
            system_prompt=system_prompt,
            max_turns=max_turns,
            project_dir=cwd,
            agent_type="commit_message",
        )

    if provider in _COMPATIBLE:
        from core.agent_client import CompatibleProviderAgentClient
        from core.client import _COMPATIBLE_PROVIDER_URLS
        from provider_models_catalog import _api_key_for

        from src.connectors.llm_config import load_provider_config

        config = load_provider_config(provider) or {}
        key = _api_key_for(provider)
        if not key:
            raise ValueError(f"No API key configured for {provider}")
        base_url = (
            os.environ.get(f"{provider.upper()}_BASE_URL")
            or config.get("base_url")
            or _COMPATIBLE_PROVIDER_URLS[provider]
        )
        return CompatibleProviderAgentClient(
            provider=provider,
            model=model,
            api_key=key,
            base_url=base_url,
            system_prompt=system_prompt,
            max_turns=max_turns,
            project_dir=cwd,
            agent_type="commit_message",
        )

    if provider == "azure-openai":
        from core.azure_openai_client import azure_openai_client

        return azure_openai_client(
            model,
            system_prompt=system_prompt,
            project_dir=cwd,
            agent_type="commit_message",
            max_turns=max_turns,
        )

    if provider == "windsurf":
        from core.agent_client import WindsurfAgentClient

        return WindsurfAgentClient(
            model=model,
            system_prompt=system_prompt,
            max_turns=max_turns,
            project_dir=cwd or ".",
            agent_type="commit_message",
        )

    if provider in ("google", "gemini"):
        from core.agent_client import GoogleAgentClient

        return GoogleAgentClient(
            model=model,
            system_prompt=system_prompt,
            max_turns=max_turns,
            project_dir=cwd,
            agent_type="commit_message",
        )

    if provider in ("ollama", "local", "lmstudio", "lm-studio", "llama-cpp"):
        # Local OpenAI-compatible server — no project context required, so
        # context-free utilities (title, terminal name, …) run locally too.
        from core.agent_client import LocalAgentClient

        return LocalAgentClient(
            model=model,
            base_url=offline_base_url
            or (
                local_endpoint(provider)
                if provider in ("lmstudio", "lm-studio", "llama-cpp")
                else None
            ),
            api_format="openai"
            if provider in ("lmstudio", "lm-studio", "llama-cpp")
            else "ollama",
            offline_only=offline_base_url is not None,
            system_prompt=system_prompt,
            max_turns=max_turns,
            project_dir=cwd,
            agent_type="commit_message",
        )

    # Exotic provider (mistral/deepseek/…): use the full factory when a
    # project/spec context is available (it carries the provider routing +
    # fallback), otherwise degrade to the Claude lightweight client.
    if project_dir and spec_dir:
        from core.client import create_agent_client

        return create_agent_client(
            project_dir=Path(project_dir),
            spec_dir=Path(spec_dir),
            model=model,
            agent_type="commit_message",
            provider=provider,
            system_prompt=system_prompt,
        )

    logger.info(
        "[oneshot] Provider '%s' has no context-free client — using Claude.", provider
    )
    return _claude_client(_DEFAULT_MODELS["claude"], system_prompt, project_dir)


def _report_usage(client, on_usage: Callable[[dict], None] | None) -> None:
    """Hand the provider's own usage record to the caller, once, if there is one.

    Absence is information: a client that reported nothing must not be turned
    into ``{"input_tokens": 0, ...}``, because the caller would then have no way
    to tell a measurement from a default.
    """
    if on_usage is None:
        return
    usage = getattr(client, "last_usage", None)
    if not isinstance(usage, dict) or not usage:
        return
    try:
        on_usage(usage)
    except Exception:  # noqa: BLE001 — reporting must not break the completion
        logger.debug("[oneshot] on_usage callback raised", exc_info=True)


async def oneshot_completion(
    prompt: str,
    system_prompt: str | None = None,
    *,
    provider: str | None = None,
    model: str | None = None,
    project_dir: str | None = None,
    spec_dir: str | None = None,
    max_turns: int = 1,
    on_delta: Callable[[str], None] | None = None,
    on_error: Callable[[dict], None] | None = None,
    on_usage: Callable[[dict], None] | None = None,
    require_provider: bool = False,
    thinking_level: str | None = None,
) -> str:
    """Run a single text completion against the active provider; return the text.

    Returns an empty string on any failure inside the stream (the caller decides
    how to degrade). Raising exceptions is left to the caller's runner so they
    surface on stderr.

    ``on_delta`` — optional callback invoked with each chunk of assistant text as
    it arrives from ``receive_response()``. Streaming providers (Copilot / OpenAI
    / local) yield many small chunks → genuinely live output; the Claude one-shot
    client yields the full text in a single final message, so ``on_delta`` fires
    once. Callers that want a uniformly live UX buffer these and reveal them.
    Exceptions raised inside the callback are swallowed so a flaky consumer can
    never break the generation.

    ``on_error`` — optional callback invoked with a **redacted** diagnostic dict
    (``foundation.error_details.ErrorDetail.to_dict``) when the provider call fails.
    The return value stays an empty string either way; this is how a caller that
    wants to *explain* the failure gets something to explain, instead of having
    to guess from "the model returned nothing". Nothing here re-raises: the
    empty-string contract above is what every existing caller depends on.

    ``on_usage`` — optional callback invoked once, whatever the outcome, with
    the provider's own ``last_usage`` (``input_tokens`` / ``output_tokens`` /
    ``cost_usd``) when it reported one. It is **not** called when the client
    reported nothing: a caller that needs a number then knows it is estimating,
    instead of being handed a zero it cannot tell from a measurement. Local
    clients legitimately report ``cost_usd: 0.0`` — that is a measurement.

    ``thinking_level`` — ``none`` / ``low`` / ``medium`` / ``high`` /
    ``ultrathink``, the effort a page chose. Applied on Claude, the one
    one-shot client with a thinking budget; ``None`` keeps the default.
    """
    from core.client import _resolve_active_provider

    spec_path = Path(spec_dir) if spec_dir else None
    named_provider = (provider or "").strip().lower()
    resolved_provider, provider_chosen = (
        (named_provider, True)
        if named_provider
        else _resolve_active_provider(spec_path)
    )
    resolved_model = _resolve_model(resolved_provider, model, spec_path)
    client_model = None if resolved_model == "default" else resolved_model

    logger.info(
        "[oneshot] provider=%s model=%s (context=%s)",
        resolved_provider,
        resolved_model,
        "yes" if (project_dir and spec_dir) else "no",
    )

    if (
        require_provider
        and not drives_itself(resolved_provider)
        and not runs_own_agent(resolved_provider, project_dir, spec_dir)
    ):
        message = (
            f"Provider '{resolved_provider}' has no adapter of its own here: "
            "running it would answer from a different vendor's model."
        )
        logger.warning("[oneshot] %s", message)
        if on_error is not None:
            from foundation.error_details import PROVIDER_UNAVAILABLE, ErrorDetail

            detail = ErrorDetail(
                message=message,
                code=PROVIDER_UNAVAILABLE,
                details=message,
                provider=resolved_provider,
                model=resolved_model,
            )
            try:
                on_error(detail.to_dict())
            except Exception:  # noqa: BLE001 — reporting must not mask the refusal
                logger.debug("[oneshot] on_error callback raised", exc_info=True)
        return ""

    client = _build_client(
        resolved_provider,
        client_model,
        system_prompt,
        project_dir,
        spec_dir,
        max_turns,
        chosen=provider_chosen,
        thinking_level=thinking_level,
        exact_model=require_provider,
    )

    text = ""
    status_lines: list[str] = []
    try:
        try:
            async with client:
                await client.query(prompt)
                async for msg in client.receive_response():
                    reported = _provider_reported_error(msg)
                    if reported is not None:
                        raise reported
                    if _is_status_message(msg):
                        # A line the client says about itself (an auth error, a
                        # retry notice), never the model's answer: kept out of
                        # the completion, and the reason if nothing else came.
                        status = _extract_text(msg).strip()
                        if status:
                            status_lines.append(status)
                        continue
                    delta = _extract_text(msg)
                    if not delta:
                        continue
                    text += delta
                    if on_delta is not None:
                        try:
                            on_delta(delta)
                        except Exception:  # noqa: BLE001 — a flaky consumer must not break generation
                            logger.debug(
                                "[oneshot] on_delta callback raised", exc_info=True
                            )
            if not text.strip() and status_lines:
                raise ProviderReportedError("provider_error", status_lines[-1])
        except Exception as error:  # noqa: BLE001 — one-shot callers own degradation
            # Never echo a raw provider diagnostic: it may carry credential material.
            # ``ErrorDetail`` redacts it, which is what makes it safe to hand to the
            # caller (and, through it, to a copy-to-clipboard button in the UI).
            logger.warning(
                "[oneshot] provider completion failed (%s)", type(error).__name__
            )
            if on_error is not None:
                from foundation.error_details import ErrorDetail

                message = str(error).strip() or type(error).__name__
                label = (
                    error.kind
                    if isinstance(error, ProviderReportedError)
                    else type(error).__name__
                )
                detail = ErrorDetail(
                    message=message,
                    code=_error_code(error, message),
                    details=f"{label}: {message}",
                    provider=resolved_provider,
                    model=resolved_model,
                )
                try:
                    on_error(detail.to_dict())
                except Exception:  # noqa: BLE001 — reporting must not mask the failure
                    logger.debug("[oneshot] on_error callback raised", exc_info=True)
            return ""
        return text.strip()
    finally:
        # A run that failed halfway still spent tokens; a caller billing or
        # ranking on them must see what the provider actually reported.
        _report_usage(client, on_usage)
