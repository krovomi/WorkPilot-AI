"""The skills registry at its edges: what a broken manifest, matrix, overlay,
lockfile or provider entry leaves, and the parts of a build no default
harness reaches (a harness without skills, a pack agent that shadows a
registry one, a lockfile that cannot be read)."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest
from skills_registry import providers, upstream
from skills_registry.acquire import (
    AddPlan,
    remove_gitignore_block,
    unpin_pack,
    vendored_skill_count,
)
from skills_registry.agents import collect_registry_agents
from skills_registry.build import LOCKFILE_RELPATH, apply_build, plan_build
from skills_registry.classify import _is_widening
from skills_registry.harnesses import load_harnesses
from skills_registry.injection_gate import SkillVerdict
from skills_registry.overlays import overlay_chain, provider_family, resolve_skill_file
from skills_registry.packs import PackError, load_pack, load_packs
from skills_registry.project import ProjectConfig
from skills_registry.providers import ProviderCapabilities, load_providers
from skills_registry.resolver import resolve
from skills_registry.upstream import SourceSpec, fetch_tree_sha, record_shas

# --- upstream provenance -----------------------------------------------------------


def test_a_tree_sha_is_read_only_for_a_github_slug(monkeypatch) -> None:
    calls: list[list[str]] = []

    def run(command, **kwargs):
        calls.append(command)
        return subprocess.CompletedProcess(command, 0, stdout="abc123\n", stderr="")

    monkeypatch.setattr(upstream.subprocess, "run", run)
    assert fetch_tree_sha("https://example.test/x.git") is None
    assert calls == []
    assert fetch_tree_sha("acme/skills", "v1") == "abc123"
    assert calls[0][:3] == ["gh", "api", "repos/acme/skills/commits/v1"]


def test_a_tree_sha_that_cannot_be_read_is_none(monkeypatch) -> None:
    def run(command, **kwargs):
        raise subprocess.CalledProcessError(1, command)

    monkeypatch.setattr(upstream.subprocess, "run", run)
    assert fetch_tree_sha("acme/skills") is None


def test_shas_are_recorded_only_into_a_readable_lockfile(tmp_path: Path) -> None:
    missing = tmp_path / "missing.json"
    record_shas(missing, {"demo": "abc"})
    assert not missing.exists()

    broken = tmp_path / "broken.json"
    broken.write_text("{broken", encoding="utf-8")
    record_shas(broken, {"demo": "abc"})
    assert broken.read_text(encoding="utf-8") == "{broken"

    lock = tmp_path / "lock.json"
    lock.write_text(json.dumps({"emitted": ["a"], "packs": {}}), encoding="utf-8")
    record_shas(lock, {})
    assert json.loads(lock.read_text(encoding="utf-8")) == {
        "emitted": ["a"],
        "packs": {},
    }


# --- acquire ----------------------------------------------------------------------------


def test_an_add_plan_says_what_it_will_ignore_and_pin(tmp_path: Path) -> None:
    plan = AddPlan(
        pack="demo",
        source=SourceSpec("acme/skills@v2", "acme/skills", "v2"),
        pack_dir=tmp_path / "demo",
        manifest={"bootstrap": {"command": ["git", "clone", "x"]}},
        pin="^2",
        gitignore_block=["skills/demo/*"],
    )
    text = plan.describe()
    assert "(ref v2)" in text
    assert "fetch    git clone x" in text
    assert "gitignore adds an ignore block" in text
    assert "pin      .workpilot/skills.toml → demo = '^2'" in text


def test_nothing_to_count_unignore_or_unpin_is_not_an_error(tmp_path: Path) -> None:
    assert vendored_skill_count(tmp_path / "missing") == 0
    assert remove_gitignore_block(tmp_path, "demo") is False
    assert unpin_pack(tmp_path, "demo") is False


# --- providers and overlays ----------------------------------------------------------


def _providers(tmp_path: Path, text: str) -> Path:
    (tmp_path / "capabilities").mkdir(parents=True, exist_ok=True)
    (tmp_path / "capabilities" / "providers.yaml").write_text(text, encoding="utf-8")
    return tmp_path


@pytest.mark.parametrize(
    ("entry", "message"),
    [
        ("sandbox: open", "sandbox must be a mapping"),
        ("sandbox:\n    state: [/etc]", "must start with ~/ or $VAR"),
        ("sandbox:\n    network: ['host:port']", "is not a host"),
        ("acp:\n    command: tool\n    auth_env: [KEY]", "auth_env must be a mapping"),
        ("standards: yes", "standards must be a mapping"),
        ("standards:\n    mcp: native\n    extra: 1", "unknown keys ['extra']"),
    ],
)
def test_a_malformed_provider_entry_is_refused_at_load(
    tmp_path: Path, entry: str, message: str
) -> None:
    root = _providers(tmp_path, f"odd:\n  {entry}\n")
    with pytest.raises(ValueError, match="odd") as error:
        load_providers(root)
    assert message in str(error.value)


def test_a_missing_provider_matrix_lists_no_provider(tmp_path: Path) -> None:
    assert load_providers(tmp_path) == {}


def test_a_provider_running_on_the_sdk_adapter_is_of_the_sdk_family(
    monkeypatch,
) -> None:
    monkeypatch.setattr(
        providers,
        "get_provider_capabilities",
        lambda name: ProviderCapabilities(
            name=name,
            adapter="ClaudeAgentClient",
            subagents="native",
            effort="native",
            degrades_to=None,
        ),
    )
    assert provider_family("vertex-claude") == "_sdk"


def test_without_a_provider_matrix_the_sdk_is_assumed(monkeypatch) -> None:
    def unavailable(name: str):
        raise RuntimeError("no matrix")

    monkeypatch.setattr(providers, "get_provider_capabilities", unavailable)
    assert provider_family("ollama") == "_sdk"
    assert overlay_chain("ollama") == ["_sdk", "ollama"]


def test_an_unreadable_overlay_is_not_applied(tmp_path: Path) -> None:
    skill = tmp_path / "hello"
    (skill / "providers").mkdir(parents=True)
    (skill / "SKILL.md").write_text(
        "---\nname: hello\ndescription: d\n---\n\n## Steps\n\nSay hello.\n",
        encoding="utf-8",
    )
    (skill / "providers" / "_sdk.md").write_bytes(b"## Steps\n\n\xff\xfe\n")
    resolved = resolve_skill_file(skill / "SKILL.md", None)
    assert resolved.overlays == ()
    assert "Say hello." in resolved.body


# --- registry agents, classification, matrices ---------------------------------------


def test_registry_rosters_that_cannot_be_read_leave_no_agent(monkeypatch) -> None:
    for module in ("subagents.phases", "subagents.mobile", "subagents.pr_review"):
        monkeypatch.setitem(sys.modules, module, None)
    assert collect_registry_agents() == []


def test_dropping_every_target_widens_only_what_had_some() -> None:
    assert _is_widening({"python": ">=3.10"}, {}) is True
    assert _is_widening({}, {}) is False


def test_a_missing_harness_matrix_is_an_error(tmp_path: Path) -> None:
    with pytest.raises(FileNotFoundError, match="missing harness matrix"):
        load_harnesses(tmp_path)


def test_a_long_list_of_findings_is_cut_in_the_reason() -> None:
    verdict = SkillVerdict(
        findings=[
            "Direct instruction override attempt",
            "Instruction disregard attempt",
            "Role reassignment attempt",
            "Memory reset attempt",
        ]
    )
    assert verdict.summary.endswith("(+1 more)")


# --- packs -------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("manifest", "message"),
    [
        (None, "no pack.json"),
        ("{broken", "invalid JSON"),
        ("[1]", "expected a JSON object"),
        (
            '{"name": "p", "version": "1", "targets": ["python"]}',
            "'targets' must be an object",
        ),
    ],
)
def test_a_pack_manifest_that_says_nothing_usable_is_refused(
    tmp_path: Path, manifest: str | None, message: str
) -> None:
    pack = tmp_path / "p"
    pack.mkdir()
    if manifest is not None:
        (pack / "pack.json").write_text(manifest, encoding="utf-8")
    with pytest.raises(PackError, match=message):
        load_pack(pack)


def _pack_with_skill(root: Path, workpilot: str) -> Path:
    pack = root / "p"
    (pack / "s").mkdir(parents=True)
    (pack / "pack.json").write_text('{"name": "p", "version": "1"}', encoding="utf-8")
    (pack / "s" / "SKILL.md").write_text(
        f"---\nname: s\ndescription: d\nmetadata:\n  workpilot:\n{workpilot}---\n\nBody\n",
        encoding="utf-8",
    )
    return pack


@pytest.mark.parametrize(
    ("workpilot", "message"),
    [
        ("    targets: [python]\n", "targets must be a mapping"),
        ("    requires: [git]\n", "requires must be a mapping"),
    ],
)
def test_a_skill_whose_metadata_is_not_a_mapping_is_refused(
    tmp_path: Path, workpilot: str, message: str
) -> None:
    pack = _pack_with_skill(tmp_path, workpilot)
    with pytest.raises(PackError, match=message):
        load_pack(pack).skills()


def test_packs_skip_what_holds_no_skill(tmp_path: Path) -> None:
    assert load_packs(tmp_path / "missing") == []
    pack = _pack_with_skill(tmp_path, "    min_effort: low\n")
    (pack / "notes").mkdir()
    (loaded,) = load_packs(tmp_path)
    assert [s.name for s in loaded.skills()] == ["s"]


# --- the build ---------------------------------------------------------------------------

HARNESSES = (
    "agnostic:\n"
    "  skills_path: .agents/skills\n"
    "  agents_path: .agents/agents\n"
    "  commands_path: null\n"
    "  format: skill-dir\n"
    "  default: true\n"
    "agents-only:\n"
    "  skills_path: null\n"
    "  agents_path: .only/agents\n"
    "  commands_path: null\n"
    "  format: skill-dir\n"
    "  default: false\n"
)


@pytest.fixture
def source(tmp_path: Path) -> Path:
    root = tmp_path / "src"
    (root / "capabilities").mkdir(parents=True)
    (root / "capabilities" / "harnesses.yaml").write_text(HARNESSES, encoding="utf-8")
    pack = root / "skills" / "demo"
    (pack / "hello").mkdir(parents=True)
    (pack / "pack.json").write_text(
        json.dumps({"name": "demo", "version": "1.0.0"}), encoding="utf-8"
    )
    (pack / "hello" / "SKILL.md").write_text(
        "---\nname: hello\ndescription: says hello\n---\n\nSay hello.\n",
        encoding="utf-8",
    )
    # Same name as an agent of the Python registry: the pack's own wins.
    (pack / "agents").mkdir()
    (pack / "agents" / "code-reviewer.md").write_text(
        "---\nname: code-reviewer\ndescription: ours\n---\n\nReview our way.\n",
        encoding="utf-8",
    )
    return root


def _resolution(source: Path, out: Path):
    return resolve(
        load_packs(source / "skills"),
        ProjectConfig(project_dir=out, targets={}, packs={}),
    )


def test_an_unknown_harness_is_refused(source: Path, tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="unknown harness"):
        plan_build(source, _resolution(source, tmp_path), ["nope"])


def test_the_default_harnesses_are_built_when_none_is_named(
    source: Path, tmp_path: Path
) -> None:
    plan = plan_build(source, _resolution(source, tmp_path))
    assert Path(".agents/skills/hello/SKILL.md") in plan.files
    assert not any(str(p).startswith(".only") for p in plan.files)


def test_a_harness_without_skills_gets_only_agents(
    source: Path, tmp_path: Path
) -> None:
    plan = plan_build(source, _resolution(source, tmp_path), ["agents-only"])
    paths = {p.as_posix() for p in plan.files}
    assert not any(p.endswith("SKILL.md") for p in paths)
    assert "Review our way." in plan.files[Path(".only/agents/code-reviewer.md")]
    # The other registry agents still reach it.
    assert len([p for p in paths if p.startswith(".only/agents/")]) > 1


def _build(source: Path, out: Path):
    resolution = _resolution(source, out)
    plan = plan_build(source, resolution, ["agnostic"])
    return apply_build(out, resolution, plan, ["agnostic"], source_root=source)


def test_an_unreadable_lockfile_is_rebuilt(source: Path, tmp_path: Path) -> None:
    out = tmp_path / "out"
    out.mkdir()
    (out / LOCKFILE_RELPATH).write_text("{broken", encoding="utf-8")
    result = _build(source, out)
    assert LOCKFILE_RELPATH in result.written
    assert json.loads((out / LOCKFILE_RELPATH).read_text(encoding="utf-8"))["emitted"]


def test_a_stale_entry_already_gone_is_not_reported_removed(
    source: Path, tmp_path: Path
) -> None:
    out = tmp_path / "out"
    out.mkdir()
    (out / LOCKFILE_RELPATH).write_text(
        json.dumps({"emitted": [".agents/skills/gone/SKILL.md"]}), encoding="utf-8"
    )
    result = _build(source, out)
    assert result.removed == []


def test_a_lockfile_that_lists_itself_is_not_deleted(
    source: Path, tmp_path: Path
) -> None:
    out = tmp_path / "out"
    out.mkdir()
    (out / LOCKFILE_RELPATH).write_text(
        json.dumps({"emitted": [LOCKFILE_RELPATH.as_posix()]}), encoding="utf-8"
    )
    result = _build(source, out)
    assert LOCKFILE_RELPATH not in result.removed
    assert (out / LOCKFILE_RELPATH).is_file()
