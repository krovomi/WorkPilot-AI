"""Import contracts between the backend's top-level units.

A unit is a package or a module directly under ``apps/backend``. The audit of
17 October found no import contract at all, and one cycle holding 60 of the
126 units (81 by the time lot M10 started): ``core`` was both the low-level
toolbox every unit reads and the composition root that imports the agents, so
any unit wanting ``safe_error`` sat in the agents' cycle. Lot M10 took the
toolbox out (``foundation``, ``offline_policy``, ``app_detection``, the stack
detectors into ``project``) and the cycle down to 26 units: the agent runtime
itself (``core.client`` and ``agents.session`` with the phases built on them).
The plan of 29 October (A1) took the logging toolbox, the base branch and the
build signals to ``foundation`` too, which let ``task_logger`` and
``consensus_arbiter`` out (24 units), then the ``agent_runtime`` port, through
which ``merge``, ``integrations``, ``analysis`` and ``architecture`` start a
session without importing ``core`` or ``agents`` (20 units), and the subagent
registry and test generation out of ``agents`` (18 units). This test keeps
it from growing back, and the units taken out of it that way.

The graph is read from the source with ``ast``, every ``import`` of the file
counted, including the ones inside a function: a lazy import is still a
dependency, it only moves the failure to run time. ``apps.backend.x`` counts as
``x``. Relative imports stay inside their unit and are ignored.

These contracts are written as a test rather than an ``import-linter``
configuration: the same check without a new dependency, and import-linter has
no contract for "this cycle may only shrink".
"""

from __future__ import annotations

import ast
from functools import cache
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
BACKEND = REPO_ROOT / "apps" / "backend"
SKIPPED_DIRS = {"__pycache__", "tests", "node_modules"}

# What each unit may import from the rest of the backend, and nothing more.
# Widening an entry is a design change: say why in the PR.
ALLOWED_IMPORTS: dict[str, set[str]] = {
    # The lowest layer. api_safety reads the server settings when server mode
    # is installed, and server imports nothing back.
    "foundation": {"server"},
    # airgapStrict: the phase's model and the local runtimes, nothing above.
    "offline_policy": {"ollama_model_detector", "phase_config"},
    # The preview's project detector, read by verify and the Kanban runner.
    "app_detection": set(),
    # The dependency guard (docs/architecture/dependency-guard.md): manifests,
    # registries and its record; git through foundation. The QA gate that
    # calls it, and offline_policy, live in qa. A leaf.
    "dependency_guard": {"foundation"},
    # The watch after a deployment (docs/architecture/deploy-watch.md): git and
    # atomic writes through foundation, the strict offline policy. A leaf the
    # deploy watch runner calls. Its incident report asks the project's model
    # through the agent_runtime port, with the metrics fenced by
    # security.untrusted; the revert PR's forge is handed in by the runner.
    "deploy_watch": {"agent_runtime", "foundation", "offline_policy", "security"},
    # The API contract watcher (docs/architecture/api-contract-watcher.md):
    # git through foundation; the consumer registry is read in the main
    # checkout (security.guardrail_policy.main_project). Its QA gate is in qa,
    # its PR section read by core.
    "api_watcher": {"foundation", "security"},
    # Agent Trace attribution (docs/architecture/agent-trace.md): git through
    # foundation, the records in the spec directory. A leaf the coder session,
    # the write hooks and the PR body read.
    "agent_trace": {"foundation"},
    # The mutation gate (docs/architecture/mutation-gate.md): git, the test
    # conventions and the platform through foundation; the child environment
    # without credentials from security. The QA gate that calls it is in qa.
    "mutation_gate": {"foundation", "security", "suite_runner"},
    # The schema guard (docs/architecture/schema-guard.md): migration rules
    # over text, git through foundation. The QA gate that calls it is in qa.
    "schema_guard": {"foundation"},
    "doc_drift_detector": {"doc_languages", "foundation"},
    # The red team (docs/architecture/red-team.md): the mutation gate's scratch
    # copy, scope and test commands, the suite runner and its reports, git
    # through foundation. Its session and the card's route are in qa
    # (qa/red_team_gate.py, qa/red_team_api.py), which imports it.
    "red_team": {"foundation", "mutation_gate", "security", "suite_runner"},
    # A suite run with its machine report, for the flaky detective and the
    # red team: the platform's command splitting, the child environment.
    "suite_runner": {"foundation", "security"},
    # The generational test archive: the suite runner's report converters and
    # TRX reader, so a generation reads every stack's report like the flaky
    # detective; the route's API helpers in foundation.
    "generational_tests": {"foundation", "suite_runner"},
    # Requirement -> subtask -> files -> tests (docs/architecture/requirement-links.md):
    # the plan's references, the Agent Trace records and the test conventions.
    # The build and the traceability route read it.
    "requirement_trace": {"foundation", "agent_trace"},
    # The provenance dossier of a PR (docs/architecture/provenance.md): it
    # reads what Agent Trace, the dependency guard and the build recorded.
    # The PR body (core) and the compliance collector read it.
    "provenance": {"foundation", "agent_trace", "dependency_guard"},
    # The compliance evidence collector (docs/architecture/compliance-evidence.md):
    # the records the tasks left, read as files, and git through foundation.
    "compliance_collector": {"foundation"},
    # MCP tool pins (docs/architecture/mcp-pins.md): the fingerprints, the
    # poisoning scan and the project's pins file; the desktop route reads the
    # API helpers of foundation. Probing a server is core's (mcp_pinning).
    "mcp_pins": {"foundation", "injection_guard"},
    # Splitting a task too big for one small PR (docs/architecture/task-split.md):
    # the plan's JSON, the spec approval, the build signal; the build and the
    # coder call it and hand it their task-event emitter (it sits below core);
    # the kind of the task (tasks.classify, pure) picks its ceiling.
    "task_split": {"foundation", "review", "tasks", "ui"},
    # MCP 2026-07-28 and its Tasks extension, for WorkPilot's own servers:
    # the standard library only (docs/architecture/mcp-2026.md).
    "mcp_tasks": set(),
    # « Interroger le tableau », ranking by meaning (docs/architecture/board-ask.md):
    # the brain's local embeddings model, secret masking and atomic writes
    # through foundation, the strict offline policy; and, for a server
    # project's question (lot 4c), the quoting of ticket text as data
    # (security.untrusted, S2). Its model is handed in by the runner. A leaf.
    "board_ask": {"brain", "foundation", "offline_policy", "security"},
    # The board as an MCP server: the spec numbering lock and the MCP layer,
    # nothing that runs an agent (docs/architecture/board-mcp.md).
    "board_mcp": {"core", "mcp_tasks"},
    # Import Design's render loop (docs/architecture/design-render-loop.md):
    # the model catalogue (does this model read images?), nothing else. Its
    # model call and its browser binary are handed in by the runner's glue
    # (services), so it stays out of the agents' cycle. A leaf.
    "design_to_code": {"models_registry"},
    # The changelog's prompts, git history and done cards, shared by its
    # runner and the server's routes: the board, git and the untrusted-content
    # fence, nothing that runs an agent (its model call is the runner's,
    # through core.oneshot).
    "changelog_generator": {"board_mcp", "foundation", "security"},
    # Stack detection, including the UI and test stacks moved here in M10,
    # and the WinDev-family project (a leaf).
    "project": {"mobile", "windev"},
    # The WinDev Mobile app of a WinDev project (`windev` is a leaf).
    "mobile": {"foundation", "windev"},
    "rtk": {"foundation"},
    # Read by the scheduler and the phase config: its LLM refine takes the
    # client factory from its runner instead of importing core. Formula Lab
    # reads the repo bench's judged builds as success history.
    "cost_intelligence": {"bench", "foundation", "models_registry", "phase_config"},
    # The repo bench: git, files and test runners, read by Formula Lab and
    # the model router. A leaf, or the router's cycle reaches it.
    "bench": {"foundation"},
    # Git snapshots of a task's worktree before each agent session, and the
    # rollback (docs/architecture/agent-safety.md): git through foundation only.
    "agent_snapshots": {"foundation"},
    # The security layer reads the project's stack (allowlist per stack), the
    # injection scanner, and rtk to see the command behind the proxy
    # (docs/architecture/rtk.md).
    "security": {"injection_guard", "project", "rtk"},
    # The evidence that ranks a security scan (docs/architecture/
    # security-priority.md): the scanner's types, and the APM inbox parser of
    # Regression Guardian. The QA loop hands it to the scanner, which never
    # imports it back.
    "security_reach": {"regression_guardian", "security"},
    # Server mode is mounted by provider_api; it reaches nothing back, but
    # the GenAI spans' tracer, a leaf, so its request spans share the
    # agents' exporter (server/telemetry.py), and the Azure OpenAI facts, a
    # leaf, so a member's account is held to the same endpoint rule as the
    # desktop's (server/services/ai_accounts.py).
    "server": {"azure_openai_provider", "genai_trace"},
    # The Azure OpenAI facts (docs/architecture/azure-openai.md): httpx and the
    # standard library only, so the server and the agent client share them.
    "azure_openai_provider": set(),
    # Model and provider per phase: the catalogue, the provider chosen in the
    # UI, the complexity router, and the carbon and cost budgets' degraded
    # modes (carbon_profiler.budget, cost_budget step a flagship down).
    "phase_config": {
        "carbon_profiler",
        "cost_budget",
        "models_registry",
        "provider_selection",
        "scheduling",
    },
    # The carbon profiler: the ledger, its estimates and the budget; model tiers
    # from the registry. phase_config calls it, so it never imports it back.
    "carbon_profiler": {"foundation", "models_registry"},
    # The cost budgets (docs/architecture/cost-budgets.md): the ledger, the
    # pause store, model tiers. phase_config steps a model down through it and
    # the coder and QA loops read it before each session: a leaf.
    "cost_budget": {"foundation", "models_registry"},
    "harness": {
        "agents",
        "context_mgmt",
        "core",
        "cost_intelligence",
        "docintel",
        "foundation",
        # The loop reports each measured model call as a GenAI span.
        "genai_trace",
        "security",
    },
    # GenAI spans: a leaf, read by the harness loop and the AgentClient base.
    "genai_trace": set(),
    # Read by core, phase_config and provider_api: a leaf, or the cycle it
    # was taken out of comes back.
    "provider_selection": set(),
    # The OS sandbox is read by core (client factory, tool executor, CLI
    # clients) and by the provider registry: a leaf, or it joins the cycle.
    # The card and the feed are written by core (`_report_sandbox`). A task's
    # microVM is sized by the suite placement's machine sampler, itself a
    # leaf on foundation (`os_sandbox.microvm.vm_resources`).
    "os_sandbox": {"foundation", "security", "test_placement"},
    # Code mode's tool: Node behind the session's executor, which it receives
    # (`code_mode.runner.Executor`) rather than imports; a leaf on foundation.
    "code_mode": {"foundation"},
    # Approval tiers (docs/architecture/approval-tiers.md): pure facts and
    # decision; git and the text-only list through foundation, path globs and
    # the main checkout's policy file through security, the Clean Architecture
    # layers of the project through architecture. No model, no forge.
    "approvals": {"architecture", "foundation", "security"},
    # The cross review's verdict, read by the pull request step in core: a
    # leaf, or it joins the cycle. Its session is `workflows/cross_review_phase.py`.
    "cross_review": {"foundation"},
    # REA's runner (rea-agents CLI, static readers): PATH lookup, the strict
    # offline policy and the credential-free child env; nothing above them.
    "rea": {"foundation", "offline_policy", "security"},
    # The agent runtime as a port (docs/architecture/agent-runtime.md): core
    # installs it, the units below reach a session through it. A leaf.
    "agent_runtime": set(),
    # The merge preview reads git and asks no model; the AI merge of a file
    # lives in core.workspace.
    "merge": {"foundation"},
    # Taken out of the agents' cycle by the port (plan of 29 October, A1):
    # each starts its session through agent_runtime, never core or agents.
    "integrations": {
        "agent_runtime",
        "foundation",
        "offline_policy",
        "phase_config",
        "server",
    },
    "analysis": {"agent_runtime", "foundation"},
    # The subagent registry, out of agents (it never imported it): read by
    # core, the skills emitter and the learning loop.
    "subagents": {"mobile", "project", "skills_registry"},
    # Test generation, the generator included; its model call goes through
    # the agent_runtime port; a package install gets security's child
    # environment.
    "test_generation": {"agent_runtime", "foundation", "project", "security"},
    # The QA loop's architecture gate; its reviewer's prompt is built here,
    # with the project's rules quoted as data (security.untrusted, rule S2).
    "architecture": {
        "agent_runtime",
        "foundation",
        "phase_config",
        "security",
        "task_logger",
    },
    # Out of the agents' cycle since A1's third step. The archify map builds its
    # own prompts, the task's text quoted as data (security.untrusted, rule S2);
    # its workflow phase lives in workflows/architecture_map_phase.py.
    "architecture_visualizer": {"foundation", "security"},
    # Attachments and diagnostics: the CI parsers and the traceability record
    # are read from foundation, not from self_healing or spec.
    "docintel": {
        "brain",
        "foundation",
        "injection_guard",
        "offline_policy",
        "project",
        "provider_models_catalog",
        "security",
        "test_generation",
        "watermarks",
    },
    # The shared brain and what sits on it: with docintel, a cycle of five of
    # their own below the agents' one; none of them imports core, agents or a
    # phase.
    # agent_runtime (a leaf) and security (clean_untrusted): the model's
    # opinion on a queued memory conflict, asked by a person
    # (brain/lifecycle/advisor.py); neither reaches back to brain.
    # offline_policy (local_endpoint, loopback only) and ollama_model_detector
    # (is_embedding_model), two leaves docintel already reads: a local
    # embeddings model finds memory conflicts in other words
    # (brain/lifecycle/embeddings.py).
    "brain": {
        "agent_runtime",
        "docintel",
        "foundation",
        "learning_loop",
        "offline_policy",
        "ollama_model_detector",
        "security",
        "skills_registry",
    },
    # The model analysis (F178) asks the agent_runtime port, never core.
    "learning_loop": {
        "agent_runtime",
        "brain",
        "foundation",
        "hermes",
        "memory",
        "security",
        "skills_registry",
        "subagents",
    },
    "hermes": {"brain", "foundation", "learning_loop"},
    "memory": {"brain"},
    "uiux": {"brain", "foundation", "injection_guard", "project", "skills_registry"},
    # .NET 11 / C# 15 for the projects WorkPilot builds: the project's toolchain
    # and the bundled skill through skills_registry, nothing that runs an agent
    # (docs/architecture/dotnet-upgrade.md). A leaf the CLI and the prompts read.
    "dotnet_upgrade": {"skills_registry"},
    # WinDev, WebDev and WinDev Mobile: the file formats, the integrity check,
    # the prompt section and its staged skills, nothing that runs an agent
    # (docs/architecture/windev.md). A leaf: the stack detection imports it.
    "windev": set(),
    # Mission Control's composition (docs/architecture/mission-control-composition.md):
    # the model registry, the price catalog, the context windows, the provider
    # matrix, the stack and the card's kind, the untrusted-content fence, the
    # API's path checks and the local Ollama's own word on tools (offline_policy,
    # a leaf of the toolbox). It runs no agent (the main process calls the model),
    # so nothing that reaches core or agents.
    "mission_control": {
        "context_mgmt",
        "cost_intelligence",
        "foundation",
        "models_registry",
        "offline_policy",
        "phase_config",
        "project",
        "public_model_registry",
        "security",
        "skills_registry",
        "tasks",
    },
    # The captures of a task for its pull request (docs/architecture/pr-captures.md):
    # the shared captures store and the local OCR chain in docintel, what a
    # screen is in uiux. The verification calls it; it never imports verify.
    "pr_captures": {"docintel", "uiux"},
    # Smart Estimation's calibration loop (docs/architecture/smart-estimation.md):
    # its ledger through foundation's JSON lock, the merge diff through
    # foundation's git. A leaf the estimation runner and the merge event read.
    "estimation_calibration": {"foundation"},
}

# The largest set of units that all import one another, directly or not. It
# may only shrink: lower the number when a change breaks a part of it.
MAX_CYCLE = 10


def _units() -> dict[str, Path]:
    units: dict[str, Path] = {}
    for entry in BACKEND.iterdir():
        if entry.name.startswith((".", "_")):
            continue
        if entry.is_dir() and entry.name not in SKIPPED_DIRS:
            if any(entry.rglob("*.py")):
                units[entry.name] = entry
        elif entry.suffix == ".py":
            units[entry.stem] = entry
    return units


def _files(path: Path) -> list[Path]:
    if path.is_file():
        return [path]
    return [
        f
        for f in path.rglob("*.py")
        if not SKIPPED_DIRS & set(f.relative_to(path).parts)
    ]


def _imported_units(file: Path, names: set[str]) -> set[str]:
    tree = ast.parse(file.read_text(encoding="utf-8"), filename=str(file))
    found: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            modules = [alias.name for alias in node.names]
        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            modules = [node.module]
            if node.module == "apps.backend":
                modules = [alias.name for alias in node.names]
        else:
            continue
        for module in modules:
            module = module.removeprefix("apps.backend.")
            top = module.split(".")[0]
            if top in names:
                found.add(top)
    return found


@cache
def _graph() -> dict[str, frozenset[str]]:
    units = _units()
    names = set(units)
    graph: dict[str, frozenset[str]] = {}
    for name, path in units.items():
        edges: set[str] = set()
        for file in _files(path):
            edges |= _imported_units(file, names)
        edges.discard(name)
        graph[name] = frozenset(edges)
    return graph


def _largest_cycle(graph: dict[str, frozenset[str]]) -> set[str]:
    """The largest strongly connected component (iterative Tarjan)."""
    index: dict[str, int] = {}
    low: dict[str, int] = {}
    stack: list[str] = []
    on_stack: set[str] = set()
    largest: set[str] = set()
    counter = 0
    for root in graph:
        if root in index:
            continue
        work = [(root, iter(sorted(graph[root])))]
        index[root] = low[root] = counter
        counter += 1
        stack.append(root)
        on_stack.add(root)
        while work:
            node, children = work[-1]
            child = next(children, None)
            if child is not None:
                if child not in index:
                    index[child] = low[child] = counter
                    counter += 1
                    stack.append(child)
                    on_stack.add(child)
                    work.append((child, iter(sorted(graph[child]))))
                elif child in on_stack:
                    low[node] = min(low[node], index[child])
                continue
            work.pop()
            if work:
                parent = work[-1][0]
                low[parent] = min(low[parent], low[node])
            if low[node] == index[node]:
                component: set[str] = set()
                while True:
                    member = stack.pop()
                    on_stack.discard(member)
                    component.add(member)
                    if member == node:
                        break
                if len(component) > len(largest):
                    largest = component
    return largest


def test_the_graph_is_read():
    graph = _graph()
    assert len(graph) > 100
    assert "core" in graph["agents"]


def test_each_contracted_unit_imports_only_what_it_may():
    graph = _graph()
    extra = {
        unit: sorted(graph[unit] - allowed)
        for unit, allowed in ALLOWED_IMPORTS.items()
        if graph[unit] - allowed
    }
    assert extra == {}, f"imports outside the contract: {extra}"


def test_the_contract_lists_no_import_that_is_gone():
    graph = _graph()
    stale = {
        unit: sorted(allowed - graph[unit])
        for unit, allowed in ALLOWED_IMPORTS.items()
        if allowed - graph[unit]
    }
    assert stale == {}, f"no longer imported, narrow ALLOWED_IMPORTS: {stale}"


def test_the_largest_cycle_does_not_grow():
    cycle = _largest_cycle(_graph())
    assert len(cycle) <= MAX_CYCLE, (
        f"{len(cycle)} units now import one another (limit {MAX_CYCLE}); "
        "the import that joined them is the one to move"
    )


def test_the_cycle_limit_follows_the_code_down():
    cycle = _largest_cycle(_graph())
    assert len(cycle) >= MAX_CYCLE, (
        f"the largest cycle is down to {len(cycle)} units: lower MAX_CYCLE"
    )


def test_cycle_detection_finds_a_cycle_and_ignores_a_chain():
    graph = {
        "a": frozenset({"b"}),
        "b": frozenset({"c"}),
        "c": frozenset({"a"}),
        "d": frozenset({"a"}),
    }
    assert _largest_cycle(graph) == {"a", "b", "c"}
    assert len(_largest_cycle({"x": frozenset({"y"}), "y": frozenset()})) == 1
