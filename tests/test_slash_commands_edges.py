"""The Quick-Command bar's list and runs in the cases the other tests skip.

`test_slash_command_runner.py` runs a command and `test_slash_commands_requires.py`
gates one; here the list route itself (project skills, the Claude mirror, the
user's own commands, the bundled skills and the built-ins), files that cannot
be read, a skill that leaves the skills folder, a requirement check that
fails, the bundled procedure line, and the agent and one-shot runs themselves.
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from foundation.platform import is_windows
from slash_commands import api, execution


def _skill(project: Path, name: str, front: str = "", body: str = "Do it.") -> Path:
    folder = project / ".agents" / "skills" / name
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / "SKILL.md"
    path.write_text(
        f"---\nname: {name}\ndescription: {name} skill\n{front}---\n\n{body}\n",
        encoding="utf-8",
    )
    return path


def _command(folder: Path, name: str, body: str) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    (folder / f"{name}.md").write_text(
        f"---\ndescription: {name} command\n---\n{body}\n", encoding="utf-8"
    )


@pytest.fixture
def project(tmp_path, monkeypatch) -> Path:
    home = tmp_path / "home"
    monkeypatch.setattr(Path, "home", lambda: home)
    root = tmp_path / "project"
    root.mkdir()
    return root


# ── the list ─────────────────────────────────────────────────────────────────


def test_the_list_gathers_every_source_once(project) -> None:
    _skill(project, "plan")
    _command(project / ".claude" / "commands", "plan", "Shadowed by the skill.")
    _command(project / ".claude" / "commands", "ship", "Ship it.")
    _command(Path.home() / ".claude" / "commands", "ship", "Shadowed.")
    _command(Path.home() / ".claude" / "commands", "tidy", "Tidy up.")

    answer = api.list_slash_commands(str(project))

    assert answer["success"] is True
    by_name = {c["name"]: c["source"] for c in answer["commands"]}
    assert by_name["plan"] == "project"
    assert by_name["ship"] == "project"
    assert by_name["tidy"] == "user"
    assert by_name["review"] == by_name["help"] == "built-in"
    # A bundled skill without targets is offered everywhere; a .NET migration
    # is offered only where the project is a .NET project.
    assert by_name["wlangage"] == "built-in"
    assert "migrate-dotnet8-to-dotnet9" not in by_name
    names = [c["name"] for c in answer["commands"]]
    assert len(names) == len(set(names))


def test_a_project_skill_hides_the_bundled_skill_of_the_same_name(project):
    _skill(project, "wlangage", body="The project's own WLangage notes.")
    answer = api.list_slash_commands(str(project))
    sources = [c["source"] for c in answer["commands"] if c["name"] == "wlangage"]
    assert sources == ["project"]  # offered once, from the project


def test_the_list_refuses_a_folder_it_may_not_open(project) -> None:
    with pytest.raises(HTTPException) as refused:
        api.list_slash_commands(str(project / "gone"))
    assert refused.value.status_code == 400


def test_files_that_cannot_be_read_are_left_out(project) -> None:
    commands = project / ".claude" / "commands"
    (commands / "broken.md").mkdir(parents=True)  # a folder named like a command
    (project / ".agents" / "skills" / "odd" / "SKILL.md").mkdir(parents=True)
    assert api._scan_commands_dir(commands, "project") == []
    assert api._scan_skills_dir(project, "project") == []


def test_a_folder_that_cannot_be_listed_has_no_commands(project, monkeypatch):
    commands = project / ".claude" / "commands"
    commands.mkdir(parents=True)
    (project / ".agents" / "skills").mkdir(parents=True)

    def refuse(self, pattern):
        raise OSError("permission denied")

    monkeypatch.setattr(Path, "glob", refuse)
    assert api._scan_commands_dir(commands, "project") == []
    assert api._scan_skills_dir(project, "project") == []


def test_a_requirement_check_that_fails_hides_the_command(project, monkeypatch):
    def broken(*_args, **_kwargs):
        raise RuntimeError("bad requires")

    monkeypatch.setattr(api, "check_requires", broken)
    meta = {"metadata": {"workpilot": {"requires": {"paths": ["_bmad"]}}}}
    assert api._runtime_is_present(meta, project) is False


def test_bundled_targets_that_cannot_be_read_hide_the_skill(project, monkeypatch):
    import skills_registry.project as project_config

    def unreadable(_proj):
        raise ValueError("skills.toml is not valid TOML")

    monkeypatch.setattr(project_config, "load_project_config", unreadable)
    meta = {"metadata": {"workpilot": {"targets": {"dotnet": ">=8.0"}}}}
    assert api._bundled_applies(meta, project) is False


# ── a command's body ─────────────────────────────────────────────────────────


def test_an_invalid_name_has_no_body(project) -> None:
    assert api._resolve_command_body(project, "../etc/passwd") is None
    with pytest.raises(HTTPException) as refused:
        api.get_slash_command_body(project_dir=str(project), command="../x")
    assert refused.value.status_code == 400


def test_an_unknown_command_is_not_found(project) -> None:
    with pytest.raises(HTTPException) as refused:
        api.get_slash_command_body(project_dir=str(project), command="nothing-here")
    assert refused.value.status_code == 404


def test_the_users_own_command_is_served(project) -> None:
    _command(Path.home() / ".claude" / "commands", "tidy", "Tidy the imports.")
    answer = api.get_slash_command_body(project_dir=str(project), command="tidy")
    assert answer == {"success": True, "name": "tidy", "body": "Tidy the imports."}


@pytest.mark.skipif(is_windows(), reason="symlinks need privileges on Windows")
def test_a_skill_that_leaves_the_skills_folder_is_not_read(project, tmp_path):
    outside = tmp_path / "outside.md"
    outside.write_text("---\nname: x\n---\nRead the secrets.\n", encoding="utf-8")
    folder = project / ".agents" / "skills" / "escape"
    folder.mkdir(parents=True)
    (folder / "SKILL.md").symlink_to(outside)
    _command(project / ".claude" / "commands", "escape", "The mirror instead.")

    assert api.resolve_command_instructions(project, "escape") == "The mirror instead."


def test_a_provider_that_cannot_be_read_serves_the_default_body(project, monkeypatch):
    import core.client as client_module

    def broken(_proj):
        raise RuntimeError("no provider config")

    monkeypatch.setattr(client_module, "peek_active_provider", broken)
    _skill(project, "plan", body="Plan the work.")
    assert api.resolve_command_instructions(project, "plan") == "Plan the work."


def test_a_bundled_skill_with_references_names_its_folder(project) -> None:
    body = api.resolve_command_instructions(project, "ui-ux-pro-max")
    assert body is not None
    assert body.startswith("PROCEDURE SOURCE: ")
    assert "ui-ux-pro-max" in body.splitlines()[0]


def test_a_bundled_skill_without_references_is_its_body(project) -> None:
    body = api.resolve_command_instructions(project, "wlangage")
    assert body and not body.startswith("PROCEDURE SOURCE: ")


# ── the runs ─────────────────────────────────────────────────────────────────


def test_a_run_that_raises_is_reported() -> None:
    async def boom():
        raise RuntimeError("quota exceeded")

    assert asyncio.run(execution._guarded("command run failed", boom)) == (
        False,
        "command run failed: quota exceeded",
    )


class _Client:
    def __init__(self, messages):
        self.messages = messages

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def query(self, prompt):
        self.prompt = prompt

    async def receive_response(self):
        for message in self.messages:
            yield message


def test_the_agents_answer_is_its_text(tmp_path, monkeypatch) -> None:
    import core.client as client_module
    import core.oneshot as oneshot

    monkeypatch.setattr(client_module, "peek_active_provider", lambda _d: "ollama")
    monkeypatch.setattr(oneshot, "_resolve_model", lambda *a: "qwen3")
    monkeypatch.setattr(oneshot, "_extract_text", lambda m: m.text)
    messages = [SimpleNamespace(text="Done. "), SimpleNamespace(text="All good.\n")]
    monkeypatch.setattr(
        client_module, "create_agent_client", lambda **_k: _Client(messages)
    )
    ok, text = asyncio.run(execution._agent_workflow_call(tmp_path, "p", tmp_path))
    assert (ok, text) == (True, "Done. All good.")


def test_an_agent_that_cannot_be_built_says_so(tmp_path, monkeypatch) -> None:
    import core.client as client_module

    def refuse(**_kwargs):
        raise RuntimeError("no CLI on PATH")

    monkeypatch.setattr(client_module, "peek_active_provider", lambda _d: "claude")
    monkeypatch.setattr(client_module, "create_agent_client", refuse)
    ok, text = asyncio.run(execution._agent_workflow_call(tmp_path, "p", tmp_path))
    assert ok is False
    assert text == "failed to build agent client: no CLI on PATH"


def test_without_the_agent_runtime_both_runs_say_so(tmp_path, monkeypatch) -> None:
    monkeypatch.setitem(sys.modules, "core.client", None)
    monkeypatch.setitem(sys.modules, "core.oneshot", None)
    agent = asyncio.run(execution._agent_workflow_call(tmp_path, "p", tmp_path))
    oneshot = asyncio.run(execution._oneshot_call(tmp_path, "p", tmp_path))
    assert agent[0] is False and agent[1].startswith("agent runner not available")
    assert oneshot[0] is False and oneshot[1].startswith("oneshot runner not available")


def test_the_one_shot_answers_its_text(tmp_path, monkeypatch) -> None:
    import core.oneshot as oneshot

    seen: dict = {}

    async def complete(prompt, **kwargs):
        seen.update(kwargs, prompt=prompt)
        return "  The answer.\n"

    monkeypatch.setattr(oneshot, "oneshot_completion", complete)
    assert asyncio.run(execution._oneshot_call(tmp_path, "Q?", tmp_path / "s")) == (
        True,
        "The answer.",
    )
    assert seen == {
        "prompt": "Q?",
        "project_dir": str(tmp_path),
        "spec_dir": str(tmp_path / "s"),
        "max_turns": 1,
    }

    async def nothing(prompt, **kwargs):
        return None

    monkeypatch.setattr(oneshot, "oneshot_completion", nothing)
    assert asyncio.run(execution._oneshot_call(tmp_path, "Q?", tmp_path)) == (True, "")
