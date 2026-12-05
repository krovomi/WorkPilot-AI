"""
LLM Token Optimization — Common Trunk
=====================================

Provider-agnostic token optimizations shared by every (provider, model, effort)
pair used by the Kanban pipeline, plus small provider-specific parameter layers.

Design (matches industry guidance from Anthropic / OpenAI / Google docs):

1. **Stable prefix** — every provider with prompt caching (Anthropic explicit,
   OpenAI automatic >= 1024 tokens, Gemini implicit) caches on an exact prefix
   match. The shared system prompt is built once here so all providers send the
   same byte-stable text, assembled by `harness.domain.layout` from the most
   stable segment to the least: the worktree's path comes last.

2. **Single system prompt source** — `build_base_system_prompt()` replaces the
   four copies that used to live inline in `core/client.py` (Claude / Copilot /
   Windsurf / OpenAI branches). One source of truth, no drift.

3. **Effort mapping** — the Kanban thinking level (none/low/medium/high/
   ultrathink, stored as an Anthropic-style token budget) is translated to each
   provider's native effort control:
     - Anthropic: handled natively by the Claude Agent SDK (`max_thinking_tokens`)
     - OpenAI reasoning models (o-series, gpt-5+): `reasoning_effort`
     - Gemini 2.5+, Grok 4.5+, DeepSeek V4, Mistral reasoning models: their
       own `reasoning_effort` (DeepSeek's "none" is `thinking: disabled`)
     - others: no equivalent — omitted (the trunk never sends unknown params)
   `effort_plan()` is the one answer to "what does this provider receive for
   this level": the clients send it, the task feed traces it and the picker
   shows it (`GET /providers/effort`), so none of them can claim an effort
   the model never saw.

4. **Prompt-cache routing** — OpenAI's automatic caching benefits from a
   `prompt_cache_key` so requests of the same task/phase land on the same cache
   shard. Anthropic/Gemini need nothing (SDK / implicit).

5. **Tool-result truncation** — one shared head+tail truncation (errors usually
   sit at the END of a build/test output, so plain `[:N]` loses them).

6. **History compaction** — the generic multi-turn loops (OpenAI-style message
   lists used by Copilot / OpenAI / Windsurf) grow unbounded: old tool results
   are re-sent at full price on every turn. `compact_messages()` elides stale
   tool results once the conversation exceeds a char budget, in one batch down
   to well under it (`harness.domain.policies`): every elision rewrites the
   cached prefix from that point, so it happens rarely and frees a lot.

The Claude path is intentionally untouched beyond the shared system prompt:
the Claude Agent SDK already performs prompt caching (1h TTL is enabled in
core/client.py), context management and dynamic tool loading.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from core.project_instructions import project_instructions_section
from harness.domain.layout import Segment, Stability, assemble
from harness.domain.policies import ClearingPolicy, Entry, plan_clearing

# ---------------------------------------------------------------------------
# 1+2. Shared system prompt (single source of truth, byte-stable)
# ---------------------------------------------------------------------------

# Every artifact an agent writes is paid for in output tokens, and most of the
# prose they used to write was read by nobody: the orchestrator parses the plan's
# subtask fields and `qa_signoff`, and renders the QA reports itself. These rules
# sit in the shared system prompt (a cached prefix) so every phase and provider
# gets them once, instead of each prompt repeating its own variant.
ARTIFACT_RULES = (
    "\n\nArtifact rules (files you write under the spec directory):\n"
    "- Write only the fields the template asks for; omit optional ones you have "
    "nothing to say in.\n"
    "- One fact, one place: never restate in one artifact what another already "
    "holds (plan, spec, sign-off, commit).\n"
    "- No banners, recaps, completion summaries or decorative tables.\n"
    "- Bullets of 25 words at most; free-text fields of 2 lines at most."
)

# The role and the rules: the same text for every task, on every provider. The
# working directory is not in it: it differs from one worktree to the next, so
# it comes last (`system_prompt_segments`), after everything tasks share.
_BASE_PROMPT_STATIC = (
    "You are an expert full-stack developer building production-quality software. "
)

_BASE_PROMPT_RULES = (
    "Your filesystem access is RESTRICTED to your working directory, given at the "
    "end of this prompt. "
    "Use relative paths (starting with ./) for all file operations. "
    "Never use absolute paths or try to access files outside your working directory.\n\n"
    "You follow existing code patterns, write clean maintainable code, and verify "
    "your work through thorough testing. You communicate progress through Git commits "
    "and the status fields of implementation_plan.json."
    f"{ARTIFACT_RULES}"
)

# Extra paragraph for providers whose tool calling needs an explicit nudge
# (Windsurf text-based tool calling, OpenAI REST loop). It names no tool: what
# an agent is offered depends on its type (`get_tool_definitions`), and a
# read-only reviewer told to use `write_file` spends its turns on a tool it
# was never given.
_TOOL_USE_HINT = (
    "\n\n"
    "You MUST use the provided tools to read the project and, when you are given "
    "them, to write files and run commands. Do not just describe what to do — "
    "actually do it by calling the tools."
)

_DOCUMENT_SKILL = "convert-documents-to-markdown"


def build_base_system_prompt(
    project_dir: Path | str,
    *,
    tool_use_hint: bool = False,
    project_instructions: bool = False,
) -> str:
    """Build the shared agent system prompt used by every provider branch.

    Args:
        project_dir: Working directory of the agent (resolved to absolute).
        tool_use_hint: Add the explicit "use the tools" paragraph required
            by providers without native agentic tool training (Windsurf gRPC
            text-mode, OpenAI generic loop).
        project_instructions: Add the project's AGENTS.md (or CLAUDE.md), for
            providers that do not read it themselves
            (`core.project_instructions`).

    Returns:
        The system prompt string. Byte-stable for a given (project_dir,
        tool_use_hint) pair — never embed timestamps or per-request data here,
        it would invalidate provider-side prompt caches on every call.
    """
    return assemble(
        system_prompt_segments(
            project_dir,
            tool_use_hint=tool_use_hint,
            project_instructions=project_instructions,
        )
    )


def system_prompt_segments(
    project_dir: Path | str,
    *,
    tool_use_hint: bool = False,
    project_instructions: bool = False,
) -> list[Segment]:
    """The shared system prompt as segments, from the most stable to the least.

    What every task shares (role, rules, the tool hint of a provider, rtk, the
    brain's instructions) comes first, then the project's document skill, then
    the worktree's absolute path. A provider that caches on the first tokens of
    a prompt (OpenAI and its compatibles, DeepSeek, Gemini) can then reuse the
    shared part from one task to the next; with the path second, as it used to
    be, every task started a prefix of its own after one sentence.
    """
    resolved = Path(project_dir).resolve()
    return [
        Segment("rules", _BASE_PROMPT_STATIC + _BASE_PROMPT_RULES, Stability.STATIC),
        Segment(
            "tool_use_hint", _TOOL_USE_HINT if tool_use_hint else "", Stability.STATIC
        ),
        Segment("rtk", _rtk_awareness(), Stability.STATIC),
        Segment("brain", _brain_awareness(), Stability.STATIC),
        Segment(
            "project_instructions",
            project_instructions_section(resolved) if project_instructions else "",
            Stability.PROJECT,
        ),
        Segment("document_skill", _document_skill_section(resolved), Stability.PROJECT),
        Segment(
            "working_directory",
            f"\n\nYour working directory is: {resolved}",
            Stability.TASK,
        ),
    ]


def _document_skill_section(resolved: Path) -> str:
    """How to read document inputs: the project's skill when it has one."""
    # Bundled instructions also reach consumer worktrees without .agents/skills.
    from skills_registry.bundled import load_bundled_skill

    project_skill_paths = (
        f".agents/skills/{_DOCUMENT_SKILL}/SKILL.md",
        f".claude/commands/{_DOCUMENT_SKILL}.md",
    )
    project_skill = next(
        (path for path in project_skill_paths if (resolved / path).is_file()), None
    )
    if project_skill:
        return (
            f"\n\nFor document inputs, first read ./{project_skill} and follow "
            "the project's document skill, within the task's permissions and network policy."
        )
    document_skill = load_bundled_skill(_DOCUMENT_SKILL)
    if document_skill is None:
        return ""
    return (
        "\n\nDefault document handling follows. If the user invokes a project "
        "or user command overriding this skill, follow that command's instructions "
        "instead, within the task's permissions and network policy.\n\n"
        + document_skill[1]
    )


def _brain_awareness() -> str:
    """How to use the shared brain, and the instructions it carries.

    Here rather than in `create_client` for the reason `_rtk_awareness` is:
    every provider branch builds its prompt through this function, and the
    instructions have to apply to an Ollama build as much as to a Claude one.
    Read from the notes on disk, never pulled: building a prompt costs no
    network call, and the text changes only when an instruction does.
    """
    try:
        from brain.runtime import awareness_section

        return awareness_section()
    except Exception:  # noqa: BLE001 - an optional store never breaks a prompt
        return ""


def _rtk_awareness() -> str:
    """The "your command output is condensed" paragraph, when rtk is in play.

    It belongs in the shared prompt rather than in one provider branch because
    both places a command can be run from — the Claude SDK's Bash tool and the
    generic tool executor every other provider uses — rewrite through rtk. A
    model told about it on one path and not the other would doubt perfectly
    good output on the other.

    It is byte-stable in the sense this function's caller requires: the text
    carries no version, path or count, so the prefix is identical on every
    build of a machine that has rtk, and identical on every build of one that
    does not. It changes once, when the user installs or removes rtk — which
    costs exactly one cache miss.
    """
    try:
        from rtk import awareness_section

        return awareness_section()
    except Exception:  # noqa: BLE001 - an optional binary never breaks a prompt
        return ""


# ---------------------------------------------------------------------------
# 3. Effort mapping (thinking budget -> provider-native effort)
# ---------------------------------------------------------------------------

# Budget thresholds mirror phase_config.THINKING_BUDGET_MAP
# (none=None, low=1024, medium=4096, high=16384, ultrathink=63999).
_OPENAI_EFFORT_BY_LEVEL: dict[str, str | None] = {
    "none": None,  # resolved per model by _openai_lowest_effort
    "low": "low",
    "medium": "medium",
    "high": "high",
    "ultrathink": "high",  # "xhigh" where the model takes it
}

# Models that accept the `reasoning_effort` chat-completions parameter:
# o-series (o1, o3, o4-mini, ...) and gpt-5 onwards. gpt-4o/gpt-4.1 reject it,
# and so do the `-chat` snapshots (gpt-5-chat-latest), which do not reason.
_OPENAI_REASONING_MODEL_RE = re.compile(r"^(o\d|gpt-([5-9]|\d{2,}))")
_OPENAI_VERSION_RE = re.compile(r"^gpt-(\d+)(?:\.(\d+))?")


def _openai_version(model: str) -> tuple[int, int] | None:
    match = _OPENAI_VERSION_RE.match(model)
    if not match:
        return None
    return int(match.group(1)), int(match.group(2) or 0)


def _openai_lowest_effort(model: str) -> str:
    """The effort that comes closest to "no reasoning" on this model.

    gpt-5.1 and later take "none", gpt-5 itself "minimal"; the o-series and the
    Codex models stop at "low", the `-pro` models at "medium". Omitting the
    parameter instead runs the model's default — "medium" on most of them —
    which is the opposite of what the person asked for.
    """
    if model.startswith("o") or "codex" in model:
        return "low"
    if model.endswith("-pro") or "-pro-" in model:
        return "medium"
    version = _openai_version(model)
    if version is not None and version >= (5, 1):
        return "none"
    return "minimal"


def _openai_takes_xhigh(model: str) -> bool:
    """xhigh arrived with gpt-5.1-codex-max and is general from gpt-5.2."""
    if "codex-max" in model:
        return True
    version = _openai_version(model)
    return version is not None and version >= (5, 2)


def _thinking_level_from_budget(budget: int | None) -> str:
    """Map an Anthropic-style thinking budget back to its effort level name."""
    try:
        from phase_config import thinking_level_from_budget

        level = thinking_level_from_budget(budget)
    except Exception:  # pragma: no cover - import edge case
        level = "none" if budget is None else "medium"
    return level if level in _OPENAI_EFFORT_BY_LEVEL else "medium"


def openai_reasoning_effort(
    model: str,
    thinking_budget: int | None,
) -> str | None:
    """Translate the Kanban thinking budget to OpenAI's `reasoning_effort`.

    Returns None when the parameter must be omitted (a model that does not
    reason). Every level of the selector reaches a reasoning model: "none" as
    its lowest effort, "ultrathink" as its highest.
    """
    name = (model or "").strip().lower()
    if not name or not _OPENAI_REASONING_MODEL_RE.match(name) or "-chat" in name:
        return None
    level = _thinking_level_from_budget(thinking_budget)
    if level == "none":
        return _openai_lowest_effort(name)
    if level == "ultrathink" and _openai_takes_xhigh(name):
        return "xhigh"
    return _OPENAI_EFFORT_BY_LEVEL.get(level)


# Claude's `effort` has no "off": Opus 5.5 rejects disabled thinking at every
# effort, so "none" is the lowest effort. "xhigh" is the deepest level every
# Opus takes (the SDK falls back to "high" where it does not exist); "max"
# stays reachable through AUTO_CLAUDE_EFFORT.
_CLAUDE_EFFORT_BY_LEVEL: dict[str, str] = {
    "none": "low",
    "low": "low",
    "medium": "medium",
    "high": "high",
    "ultrathink": "xhigh",
}


# Which Claude models take `effort` (platform.claude.com, effort parameter):
# Opus 4.5 and later, Sonnet 4.6 and later, Haiku 5 and later, every Fable
# and Mythos. Sonnet 4.5, Haiku 4.5 and older answer it with an error: the
# Kanban level reaches them as a thinking budget only. Matched on the dashed
# id, so the Bedrock (`anthropic.`), Vertex (`@date`) and Copilot (dotted)
# spellings of one model give one answer.
_CLAUDE_MODEL_RE = re.compile(
    r"claude-(?P<family>opus|sonnet|haiku|fable|mythos)-(?P<major>\d+)(?:-(?P<minor>\d{1,2})(?!\d))?"
)
_CLAUDE_FIRST_EFFORT: dict[str, tuple[int, int]] = {
    "opus": (4, 5),
    "sonnet": (4, 6),
    "haiku": (5, 0),
    "fable": (0, 0),
    "mythos": (0, 0),
}


def claude_takes_effort(model: str | None) -> bool:
    """Whether a Claude model accepts the `effort` setting.

    A short alias (``opus``, ``sonnet-5``…) is resolved first, as the
    session will resolve it. A name that is not a Claude model id takes no
    effort: a provider without an adapter runs its own model on the SDK.
    """
    from phase_config import resolve_model_id

    name = (model or "").strip().lower()
    if not name:
        return False
    name = resolve_model_id(name).lower()
    match = _CLAUDE_MODEL_RE.search(name.replace(".", "-"))
    if not match:
        return False
    version = (int(match.group("major")), int(match.group("minor") or 0))
    return version >= _CLAUDE_FIRST_EFFORT[match.group("family")]


def claude_effort(thinking_budget: int | None) -> str:
    """Translate the Kanban thinking budget to the Claude Agent SDK's `effort`.

    The budget is the user's level for the phase, resolved by the caller; no
    budget (or 0) is the level "none".
    """
    if not thinking_budget:
        return _CLAUDE_EFFORT_BY_LEVEL["none"]
    return _CLAUDE_EFFORT_BY_LEVEL[_thinking_level_from_budget(thinking_budget)]


# Gemini's OpenAI-compatible endpoint takes `reasoning_effort` on its thinking
# models (ai.google.dev/gemini-api/docs/openai). "none" turns thinking off on
# 2.5 Flash only and is refused by 2.5 Pro and the 3.x models, so the level
# "none" asks for the lowest effort every model takes; "high" is the ceiling.
_GEMINI_EFFORT_BY_LEVEL: dict[str, str] = {
    "none": "low",
    "low": "low",
    "medium": "medium",
    "high": "high",
    "ultrathink": "high",
}

# Gemini 2.5 and later think; earlier models have no reasoning setting.
_GEMINI_THINKING_MODEL_RE = re.compile(r"^(models/)?gemini-(2\.5|[3-9])")
# ai.google.dev/gemini-api/docs/openai: "Reasoning cannot be turned off for
# Gemini 2.5 Pro or 3 models"; 2.5 Flash and Flash-Lite take "none".
_GEMINI_CAN_STOP_THINKING_RE = re.compile(r"^(models/)?gemini-2\.5-flash")


def gemini_reasoning_effort(model: str, thinking_budget: int | None) -> str | None:
    """Translate the Kanban thinking budget to Gemini's `reasoning_effort`.

    None when the model has no thinking to set.
    """
    if not model or not _GEMINI_THINKING_MODEL_RE.match(model):
        return None
    if not thinking_budget:
        # 2.5 Flash and Flash-Lite are the models that can stop thinking.
        if _GEMINI_CAN_STOP_THINKING_RE.match(model):
            return "none"
        return _GEMINI_EFFORT_BY_LEVEL["none"]
    return _GEMINI_EFFORT_BY_LEVEL[_thinking_level_from_budget(thinking_budget)]


# ---------------------------------------------------------------------------
# Grok, DeepSeek, Mistral: OpenAI-compatible APIs, each with its own scale
# ---------------------------------------------------------------------------

# xAI (docs.x.ai, "Reasoning"): grok-4.5 and later take low|medium|high, and
# xhigh from 4.6 (4.5 reads it as high). Reasoning cannot be turned off, so
# "none" is "low". grok-3-mini, the older reasoning model, takes low|high.
# The `-non-reasoning` variants take nothing, and on grok-4.20-multi-agent the
# same parameter sets how many agents collaborate: never sent there.
_GROK_VERSION_RE = re.compile(r"^grok-(\d+)(?:[.-](\d+))?")


def grok_reasoning_effort(model: str, thinking_budget: int | None) -> str | None:
    """Translate the Kanban thinking budget to xAI's `reasoning_effort`."""
    name = (model or "").strip().lower()
    if "non-reasoning" in name or "multi-agent" in name:
        return None
    level = _thinking_level_from_budget(thinking_budget) if thinking_budget else "none"
    if name.startswith("grok-3-mini"):
        return "low" if level in ("none", "low") else "high"
    match = _GROK_VERSION_RE.match(name)
    if not match:
        return None
    major = int(match.group(1))
    minor = match.group(2) or "0"
    # "4.20" is the release before 4.3, not after 4.9: only a one-digit minor
    # orders the 4.x line.
    if major == 4 and (len(minor) != 1 or int(minor) < 5):
        return None
    if major < 4:
        return None
    if level == "none":
        return "low"
    if level == "ultrathink":
        return "xhigh" if major > 4 or int(minor) >= 6 else "high"
    return level


# DeepSeek (api-docs.deepseek.com, "Thinking Mode"): deepseek-flash and
# deepseek-v4-pro think by default at "high"; `reasoning_effort` takes
# low|high|max and `thinking: {"type": "disabled"}` turns thinking off.
# deepseek-chat / deepseek-reasoner predate the setting.
_DEEPSEEK_THINKING_RE = re.compile(r"^deepseek-(flash|v([4-9]|\d{2,}))")
_DEEPSEEK_EFFORT_BY_LEVEL = {
    "low": "low",
    "medium": "high",
    "high": "high",
    "ultrathink": "max",
}


def deepseek_effort_params(
    model: str, thinking_budget: int | None
) -> dict[str, Any] | None:
    """The request fields that carry the effort to DeepSeek, or None."""
    name = (model or "").strip().lower()
    if not _DEEPSEEK_THINKING_RE.match(name):
        return None
    level = _thinking_level_from_budget(thinking_budget) if thinking_budget else "none"
    if level == "none":
        return {"thinking": {"type": "disabled"}}
    return {"reasoning_effort": _DEEPSEEK_EFFORT_BY_LEVEL[level]}


# Mistral (docs.mistral.ai, "Reasoning"): mistral-small-latest,
# mistral-medium-3-5 and mistral-large-4-0 take `reasoning_effort`, documented
# as "high" (a thinking chunk first) or "none" (minimal thinking). There is no
# step between the two. Small 4 is served as `mistral-small-2603`; the older
# dated snapshots (Small 3.x, Large 3 `-2512`) predate the setting, and the
# Magistral models reason on their own and are deprecated.
_MISTRAL_EFFORT_MODEL_RE = re.compile(
    r"^mistral-("
    r"(small|medium|large)-latest$"
    r"|medium-(3-[5-9]|[4-9])(-|$)"
    r"|large-[4-9](-|$)"
    r"|small-[4-9](-|$)"
    r")"
)
_MISTRAL_SMALL_DATED_RE = re.compile(r"^mistral-small-(\d{4})$")


def mistral_reasoning_effort(model: str, thinking_budget: int | None) -> str | None:
    """Translate the Kanban thinking budget to Mistral's `reasoning_effort`."""
    name = (model or "").strip().lower()
    dated = _MISTRAL_SMALL_DATED_RE.match(name)
    takes_effort = bool(_MISTRAL_EFFORT_MODEL_RE.match(name)) or bool(
        dated and int(dated.group(1)) >= 2603
    )
    if not takes_effort:
        return None
    return "high" if thinking_budget else "none"


# The gateways map one effort onto each model's own setting and drop it for a
# model without one. OpenRouter documents `reasoning.effort`
# (openrouter.ai/docs, "Reasoning Tokens"); the Hugging Face router takes the
# OpenAI field. "none" sends nothing: a model whose reasoning is mandatory
# would refuse it. A refusal of either is retried without it
# (`effort_was_rejected`).
_GATEWAY_EFFORT_BY_LEVEL = {
    "low": "low",
    "medium": "medium",
    "high": "high",
    "ultrathink": "xhigh",
}


def gateway_effort_params(
    provider: str, thinking_budget: int | None
) -> dict[str, Any] | None:
    """The effort fields for OpenRouter or Hugging Face, or None."""
    if not thinking_budget:
        return None
    effort = _GATEWAY_EFFORT_BY_LEVEL.get(_thinking_level_from_budget(thinking_budget))
    if effort is None:
        return None
    if provider == "openrouter":
        return {"reasoning": {"effort": effort}}
    return {"reasoning_effort": "high" if effort == "xhigh" else effort}


def compatible_effort_params(
    provider: str, model: str, thinking_budget: int | None
) -> dict[str, Any] | None:
    """The effort fields for one of the OpenAI-compatible providers, or None."""
    if provider == "deepseek":
        return deepseek_effort_params(model, thinking_budget)
    if provider in ("openrouter", "huggingface", "azure-openai"):
        # Azure OpenAI takes OpenAI's `reasoning_effort` on its reasoning
        # deployments; another deployment refuses it and is retried without.
        return gateway_effort_params(provider, thinking_budget)
    if provider == "grok":
        effort = grok_reasoning_effort(model, thinking_budget)
    elif provider == "mistral":
        effort = mistral_reasoning_effort(model, thinking_budget)
    else:
        return None
    return {"reasoning_effort": effort} if effort else None


def effort_was_rejected(status: int, error_text: str) -> bool:
    """Whether an API refusal is about the effort fields the request carried.

    A provider that does not take the setting on a model answers 400 (422 on
    some gateways) and names the field. The effort is an optimisation: such a
    refusal is answered by retrying without it, never by failing the phase.
    """
    if status not in (400, 422):
        return False
    text = (error_text or "").lower()
    return any(
        token in text
        for token in (
            "reasoning_effort",
            "reasoning.effort",
            "reasoning effort",
            "thinking",
        )
    )


def _positive_int(value: Any) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        return None
    return value


def copilot_thinking_budget(
    thinking_budget: int | None, capabilities: Any
) -> int | None:
    """The `thinking_budget` Copilot's chat completions take, or None to omit it.

    `capabilities` is a model's entry from Copilot's `/models`: `supports`
    gives `min_thinking_budget` and `max_thinking_budget`, and a model without
    a maximum takes no budget. The user's budget is kept inside those bounds,
    and below the model's `limits.max_output_tokens`, since a thinking budget
    must leave room for the answer.
    """
    if not thinking_budget or not isinstance(capabilities, dict):
        return None
    supports = capabilities.get("supports")
    if not isinstance(supports, dict):
        return None
    highest = _positive_int(supports.get("max_thinking_budget"))
    if highest is None:
        return None
    limits = capabilities.get("limits")
    output = (
        _positive_int(limits.get("max_output_tokens"))
        if isinstance(limits, dict)
        else None
    )
    if output is not None:
        highest = min(highest, output - 1)
    lowest = _positive_int(supports.get("min_thinking_budget")) or 0
    if highest < lowest:
        return None
    return max(lowest, min(thinking_budget, highest))


# ---------------------------------------------------------------------------
# 4. Prompt-cache routing key (OpenAI automatic caching)
# ---------------------------------------------------------------------------


def openai_prompt_cache_key(spec_dir: Path | str | None, agent_type: str) -> str | None:
    """Stable per-(task, phase) cache key for OpenAI's `prompt_cache_key`.

    OpenAI caches prompt prefixes automatically (>= 1024 tokens) but routes by
    prefix hash; a stable key makes consecutive sessions of the same task/phase
    land on the same cache shard, raising hit rates between coder sessions.
    """
    if spec_dir is None:
        return None
    task = Path(spec_dir).name or "task"
    return f"workpilot/{task}/{agent_type}"


@dataclass(frozen=True)
class CacheRouting:
    """How one OpenAI-compatible provider is told which requests share a cache.

    `body_key` goes into the payload as `prompt_cache_key`; `headers` are
    added to each request. Both empty: the provider caches on its own.
    """

    body_key: str | None = None
    headers: dict[str, str] = field(default_factory=dict)


_OPENROUTER_ATTRIBUTION = {
    "HTTP-Referer": "https://github.com/krovomi/WorkPilot-AI",
    "X-OpenRouter-Title": "WorkPilot AI",
}


def compatible_cache_routing(
    provider: str, spec_dir: Path | str | None, agent_type: str
) -> CacheRouting:
    """The cache routing an OpenAI-compatible provider documents.

    - Mistral (docs.mistral.ai, "Prompt caching"): caching is opt-in through
      `prompt_cache_key`; cached tokens bill at 10 % of the input price.
      Without it nothing was cached.
    - xAI (docs.x.ai, "Maximizing cache hits"): the cache lives per server and
      the `x-grok-conv-id` header routes one conversation to one server.
    - DeepSeek caches every prefix on disk with no setting: nothing to send.

    The key is the task/phase key OpenAI receives, hashed: these providers
    ask for no user data in it, and a task folder is named after the task.
    """
    if provider == "openrouter":
        # OpenRouter keeps a conversation on the provider holding its cache by
        # itself; the headers only name the app on the user's activity page
        # (openrouter.ai/docs, "App Attribution"). Nothing of the task.
        return CacheRouting(headers=dict(_OPENROUTER_ATTRIBUTION))
    key = openai_prompt_cache_key(spec_dir, agent_type)
    if key is None:
        return CacheRouting()
    opaque = "workpilot-" + hashlib.sha256(key.encode("utf-8")).hexdigest()[:32]
    if provider == "mistral":
        return CacheRouting(body_key=opaque)
    if provider == "grok":
        return CacheRouting(headers={"x-grok-conv-id": opaque})
    return CacheRouting()


# ---------------------------------------------------------------------------
# 5. Tool-result truncation (shared by all generic loops)
# ---------------------------------------------------------------------------

# Hard cap on a single tool result sent back to the model. Overridable for
# experimentation; 10_000 chars (~2.5k tokens) matches the previous per-client
# constants (10000 OpenAI/Copilot, 8000 Windsurf).
_DEFAULT_TOOL_RESULT_MAX_CHARS = 10_000


def tool_result_max_chars() -> int:
    """Max chars of a tool result kept in context (env: LLM_TOOL_RESULT_MAX_CHARS)."""
    try:
        return max(1000, int(os.environ.get("LLM_TOOL_RESULT_MAX_CHARS", "")))
    except (TypeError, ValueError):
        return _DEFAULT_TOOL_RESULT_MAX_CHARS


def truncate_tool_result(text: str, limit: int | None = None) -> str:
    """Truncate a tool result keeping the head AND the tail.

    Build/test outputs put the verdict (error, summary line) at the END; a
    plain `text[:N]` drops exactly the part the model needs. Keep 70% head /
    30% tail with an explicit elision marker so the model knows content is
    missing.
    """
    if text is None:
        return ""
    cap = limit if limit is not None else tool_result_max_chars()
    if len(text) <= cap:
        return text
    head = int(cap * 0.7)
    tail = cap - head
    omitted = len(text) - head - tail
    return (
        f"{text[:head]}\n"
        f"... [{omitted} chars omitted — output truncated to save context] ...\n"
        f"{text[-tail:]}"
    )


# ---------------------------------------------------------------------------
# 6. History compaction for OpenAI-style message lists
# ---------------------------------------------------------------------------

# Total conversation budget before old tool results get elided.
# ~300k chars ≈ 75k tokens — large enough that typical coder sessions never
# trigger compaction (preserving the provider-side prefix cache), small enough
# to keep runaway sessions inside every provider's context window.
_DEFAULT_HISTORY_CHAR_BUDGET = 300_000

# Recent messages always kept verbatim (the model needs the immediate context
# of the work in progress).
_KEEP_RECENT_MESSAGES = 8

_ELIDED_PLACEHOLDER = "[tool result elided to save context — re-run the tool if needed]"

# A past tool call's argument longer than this (a whole file handed to
# write_file) is elided with the old results; the call, its name and its short
# arguments (the path) stay, so the model knows what it did and can read it back.
_LONG_ARGUMENT_CHARS = 1_000
_ELIDED_ARGUMENT = "[argument elided to save context — {chars} chars, already used]"

# Windsurf text-mode embeds tool results in user messages with this prefix.
_TEXT_TOOL_RESULT_RE = re.compile(r"^<tool_result\b")


def history_char_budget() -> int:
    """Conversation char budget before compaction (env: LLM_HISTORY_CHAR_BUDGET)."""
    try:
        return max(50_000, int(os.environ.get("LLM_HISTORY_CHAR_BUDGET", "")))
    except (TypeError, ValueError):
        return _DEFAULT_HISTORY_CHAR_BUDGET


def _message_len(message: dict) -> int:
    """What a message weighs in the request: its text and its tool calls' arguments.

    The arguments are counted too: a history of writes is mostly the files they
    carried, and a budget that saw only ``content`` never saw them.
    """
    content = message.get("content")
    size = len(content) if isinstance(content, str) else 0
    for call in _tool_calls(message):
        size += _arguments_len(_call_arguments(call))
    return size


def _tool_calls(message: dict) -> list[dict]:
    calls = message.get("tool_calls")
    if not isinstance(calls, list):
        return []
    return [call for call in calls if isinstance(call, dict)]


def _call_arguments(call: dict) -> Any:
    function = call.get("function")
    return function.get("arguments") if isinstance(function, dict) else None


def _arguments_len(arguments: Any) -> int:
    """Arguments as sent: a JSON string (OpenAI and alike) or an object (Ollama)."""
    if isinstance(arguments, str):
        return len(arguments)
    if isinstance(arguments, (dict, list)):
        return len(json.dumps(arguments, ensure_ascii=False))
    return 0


def _elided_arguments(arguments: Any) -> Any:
    """The arguments with each long string value elided, in the shape they came.

    Arguments that are not a JSON object are left as they are.
    """
    parsed = arguments
    if isinstance(arguments, str):
        try:
            parsed = json.loads(arguments)
        except ValueError:
            return arguments
    if not isinstance(parsed, dict):
        return arguments
    elided = {
        key: (
            _ELIDED_ARGUMENT.format(chars=len(value))
            if isinstance(value, str) and len(value) > _LONG_ARGUMENT_CHARS
            else value
        )
        for key, value in parsed.items()
    }
    if elided == parsed:
        return arguments
    if isinstance(arguments, str):
        return json.dumps(elided, ensure_ascii=False)
    return elided


def _elided_call_message(message: dict) -> dict | None:
    """A past tool call with its long arguments elided, or ``None`` if none are."""
    calls = message.get("tool_calls")
    if message.get("role") != "assistant" or not isinstance(calls, list):
        return None
    new_calls: list[Any] = []
    changed = False
    for call in calls:
        arguments = _call_arguments(call) if isinstance(call, dict) else None
        elided = _elided_arguments(arguments)
        if elided is arguments:
            new_calls.append(call)
            continue
        changed = True
        new_calls.append(
            {**call, "function": {**call["function"], "arguments": elided}}
        )
    return {**message, "tool_calls": new_calls} if changed else None


def should_inline_file_context(
    provider: str | None,
    thinking_budget: int | None,
) -> bool:
    """Decide whether the coder prompt should inline file contents.

    The subtask prompt can embed up to ~200 lines of every `files_to_modify`
    and `patterns_from` file. Whether that helps depends on the
    (provider, effort) pair:

    - **Claude/Anthropic** (or unresolved → defaults to Claude): the Agent SDK
      coder always re-reads files with its Read tool before editing (the
      prompt instructs it to), so inline content is duplicated input paid on
      every turn of the session. Skip it.
    - **Generic providers at none/low/medium effort**: the model is expected
      to minimize tool round-trips; guided inline context keeps it performant
      and one inline costs about the same as one read_file round-trip.
    - **Generic providers at high/ultrathink effort**: the model explores by
      itself (and must re-read any file longer than the 200-line inline cap
      anyway) — inline is mostly duplicated. Skip it.

    Env override: LLM_INLINE_FILE_CONTEXT = always | never | auto (default).
    """
    policy = os.environ.get("LLM_INLINE_FILE_CONTEXT", "auto").strip().lower()
    if policy == "always":
        return True
    if policy == "never":
        return False

    if provider is None or provider in ("claude", "anthropic"):
        return False
    level = _thinking_level_from_budget(thinking_budget)
    return level in ("none", "low", "medium")


def compact_messages(
    messages: list[dict],
    *,
    char_budget: int | None = None,
    keep_recent: int = _KEEP_RECENT_MESSAGES,
) -> int:
    """Elide stale tool results and long past arguments, in place.

    The message list is OpenAI-style, as every WorkPilot loop keeps it.

    Only triggers when the total content size exceeds `char_budget`, and then
    elides oldest-first, in one batch, down to 60 % of it
    (`ClearingPolicy.for_budget`): the next turns fit without another rewrite
    of the cached prefix. A batch that would free less than a tenth of the
    budget is not worth that rewrite and is skipped. The size counts the
    arguments of tool calls; a past call keeps its name and short arguments,
    and only its long ones go (a whole file handed to a write), so the model
    still sees what it did, and where, and can read it back. Never touches: the system
    message(s), the first user message (the task prompt), an assistant's text,
    or the `keep_recent` most recent messages.

    Returns the number of messages elided (0 when nothing was).
    """
    budget = char_budget if char_budget is not None else history_char_budget()
    first_user_idx = next(
        (i for i, m in enumerate(messages) if m.get("role") == "user"), None
    )
    entries: list[Entry] = []
    lighter: dict[int, dict] = {}
    for idx, msg in enumerate(messages):
        size = _message_len(msg)
        if idx != first_user_idx and _is_tool_result(msg):
            entries.append(Entry(size, clearable=True))
            continue
        elided = _elided_call_message(msg)
        if elided is None:
            entries.append(Entry(size, clearable=False))
            continue
        lighter[idx] = elided
        entries.append(Entry(size, clearable=True, cleared_chars=_message_len(elided)))
    chosen = plan_clearing(
        entries,
        ClearingPolicy.for_budget(budget, keep_recent=keep_recent),
        marker_chars=len(_ELIDED_PLACEHOLDER),
    )
    for idx in chosen:
        if idx in lighter:
            messages[idx]["tool_calls"] = lighter[idx]["tool_calls"]
        else:
            messages[idx]["content"] = _ELIDED_PLACEHOLDER
    return len(chosen)


def _is_tool_result(message: dict) -> bool:
    """A tool's answer: a ``tool`` message, or Windsurf's text-mode result."""
    content = message.get("content")
    if not isinstance(content, str):
        return False
    role = message.get("role")
    return role == "tool" or (
        role == "user" and bool(_TEXT_TOOL_RESULT_RE.match(content))
    )
