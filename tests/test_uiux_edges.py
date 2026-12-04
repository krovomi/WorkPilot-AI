"""ui-ux-pro-max at its edges: a preflight that meets links, unwritable files
and a failing engine, the prompt for every kind of record, the MCP server's
refusals, and the settings, runtime and brain paths a normal task never takes."""

from __future__ import annotations

import io
import json
import shutil
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
from uiux import engine, integration, knowledge, mcp_server, preflight, prompt, runtime
from uiux.engine import EngineError, EngineResult
from uiux.preflight import find_master, read_result, run_preflight
from uiux.relevance import assess, read_override, task_description, write_override
from uiux.settings import is_enabled, max_guidelines
from uiux.surface import is_ui_path


@pytest.fixture(autouse=True)
def _isolated(monkeypatch):
    for key in (
        "UIUX_ENABLED",
        "UIUX_PERSIST_MASTER",
        "UIUX_MAX_GUIDELINES",
        runtime.HOME_ENV,
    ):
        monkeypatch.delenv(key, raising=False)


@pytest.fixture
def project(tmp_path: Path) -> Path:
    root = tmp_path / "shop"
    root.mkdir()
    (root / "package.json").write_text(
        json.dumps({"dependencies": {"react": "19", "next": "15"}}), encoding="utf-8"
    )
    return root


def _spec(project: Path, description: str = "settings page") -> Path:
    spec = project / ".workpilot" / "specs" / "001-task"
    spec.mkdir(parents=True)
    (spec / "requirements.json").write_text(
        json.dumps({"task_description": description}), encoding="utf-8"
    )
    return spec


def _record(spec: Path, **fields) -> Path:
    out = spec / "uiux"
    out.mkdir(parents=True, exist_ok=True)
    record = {"status": "ready", "relevance": {"verdict": "ui"}, **fields}
    (out / "result.json").write_text(json.dumps(record), encoding="utf-8")
    return out


# --- preflight -------------------------------------------------------------------------


def test_a_linked_spec_folder_is_not_written_into(
    project: Path, tmp_path: Path
) -> None:
    real = _spec(project)
    link = tmp_path / "linked-spec"
    link.symlink_to(real, target_is_directory=True)
    result = run_preflight(project, link, planned_files=["App.tsx"])
    assert result.status == "failed"
    assert result.reasons == ["spec directory is a symlink"]
    assert not (real / "uiux").exists()


def test_a_spec_folder_that_cannot_hold_the_results_fails_the_preflight_only(
    project: Path,
) -> None:
    spec = _spec(project)
    (spec / "uiux").write_text("a file, not a folder", encoding="utf-8")
    result = run_preflight(project, spec, planned_files=["App.tsx"])
    assert result.status == "failed"
    assert result.reasons[0].startswith("spec directory not writable:")


def test_a_preflight_that_breaks_is_recorded_and_the_build_goes_on(
    project: Path, monkeypatch
) -> None:
    def broken():
        raise RuntimeError("doctor crashed")

    monkeypatch.setattr(preflight, "doctor", broken)
    spec = _spec(project)
    result = run_preflight(project, spec, planned_files=["App.tsx"])
    assert (result.status, result.reasons) == ("failed", ["doctor crashed"])
    assert read_result(spec)["status"] == "failed"


def test_a_result_that_cannot_be_written_is_still_returned(project: Path) -> None:
    spec = _spec(project)
    (spec / "uiux" / "result.json").mkdir(parents=True)
    result = run_preflight(project, spec, planned_files=["src/api.ts"])
    assert result.status == "skipped"
    assert read_result(spec) is None


def test_a_linked_result_file_is_left_alone(project: Path, tmp_path: Path) -> None:
    spec = _spec(project)
    elsewhere = tmp_path / "elsewhere.json"
    elsewhere.write_text("untouched", encoding="utf-8")
    (spec / "uiux").mkdir()
    (spec / "uiux" / "result.json").symlink_to(elsewhere)
    run_preflight(project, spec, planned_files=["src/api.ts"])
    assert elsewhere.read_text(encoding="utf-8") == "untouched"


def test_an_engine_that_fails_leaves_no_design_system(
    project: Path, monkeypatch
) -> None:
    def fail(*args, **kwargs):
        raise EngineError("engine timed out after 30s")

    monkeypatch.setattr(engine, "design_system", fail)
    spec = _spec(project)
    result = run_preflight(project, spec, planned_files=["App.tsx"])
    assert (result.status, result.source) == ("failed", None)
    assert result.reasons == ["engine timed out after 30s"]


def test_stack_guidelines_that_fail_are_noted_and_old_ones_removed(
    project: Path, monkeypatch
) -> None:
    monkeypatch.setenv("UIUX_PERSIST_MASTER", "false")
    monkeypatch.setattr(
        engine,
        "design_system",
        lambda *a, **k: EngineResult("# Design System\n\n✅ saved", ()),
    )

    def fail(*args, **kwargs):
        raise EngineError("engine failed: boom")

    monkeypatch.setattr(engine, "stack_guidelines", fail)
    spec = _spec(project)
    (spec / "uiux").mkdir()
    (spec / "uiux" / "guidelines.md").write_text("stale", encoding="utf-8")
    result = run_preflight(project, spec, planned_files=["App.tsx"])
    assert result.status == "ready"
    assert result.reasons == ["stack guidelines: engine failed: boom"]
    assert not (spec / "uiux" / "guidelines.md").exists()
    # A second pass has nothing left to remove.
    assert run_preflight(project, spec, planned_files=["App.tsx"]).status == "ready"
    design = (spec / "uiux" / "design-system.md").read_text(encoding="utf-8")
    assert design == "# Design System\n"


def test_the_masters_folder_is_searched_without_following_links(
    project: Path, tmp_path: Path
) -> None:
    assert find_master(None) is None
    (project / "design-system" / "empty").mkdir(parents=True)
    assert find_master(project) is None
    outside = tmp_path / "MASTER.md"
    outside.write_text("# Theirs\n", encoding="utf-8")
    (project / "design-system" / "linked").mkdir()
    (project / "design-system" / "linked" / "MASTER.md").symlink_to(outside)
    assert find_master(project) is None
    assert read_result(None) is None


def test_a_linked_design_system_folder_is_never_a_persist_target(
    project: Path, tmp_path: Path
) -> None:
    (tmp_path / "elsewhere").mkdir()
    (project / "design-system").symlink_to(tmp_path / "elsewhere")
    assert preflight._persist_target(project) is None


def test_the_query_falls_back_to_the_project_then_the_label(monkeypatch) -> None:
    assert preflight._query("---", "shop") == "shop"
    monkeypatch.setitem(sys.modules, "brain.tasks", None)
    assert preflight._project_label(Path("/x/billing")) == "billing"


# --- the engine --------------------------------------------------------------------------


@pytest.fixture
def installed(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(engine, "skill_dir", lambda: tmp_path)

    def answer(outcome):
        def run(*args, **kwargs):
            if isinstance(outcome, BaseException):
                raise outcome
            return outcome

        monkeypatch.setattr(engine.subprocess, "run", run)

    return answer


@pytest.mark.parametrize(
    ("outcome", "message"),
    [
        (subprocess.TimeoutExpired("search.py", 1), "engine timed out"),
        (OSError("no python"), "engine could not start: no python"),
        (
            subprocess.CompletedProcess([], 2, stdout="", stderr="a\nbad domain\n"),
            "engine failed: bad domain",
        ),
        (
            subprocess.CompletedProcess([], 3, stdout="", stderr=""),
            "engine failed: exit 3",
        ),
    ],
)
def test_an_engine_that_cannot_answer_is_an_engine_error(
    installed, outcome, message: str
) -> None:
    installed(outcome)
    with pytest.raises(EngineError, match=message):
        engine.search("dashboard")


def test_a_count_that_is_not_a_number_is_the_default(installed) -> None:
    installed(subprocess.CompletedProcess([], 0, stdout=" rows \n", stderr=""))
    result = engine.search("dashboard", "color", n="many")
    assert result.text == "rows"
    assert result.args == ("dashboard", "-n", "3", "--domain", "color")


# --- the MCP server ------------------------------------------------------------------


def _call(root: Path, name: str, arguments) -> dict:
    return mcp_server.handle(
        root,
        {
            "jsonrpc": "2.0",
            "id": 7,
            "method": "tools/call",
            "params": {"name": name, "arguments": arguments},
        },
    )


def test_the_server_refuses_what_is_not_a_call(tmp_path: Path) -> None:
    def ask(**message):
        return mcp_server.handle(tmp_path, {"jsonrpc": "2.0", **message})

    assert ask(method="tools/list") is None  # a notification has no answer
    assert ask(id=1, method="ping") == {"jsonrpc": "2.0", "id": 1, "result": {}}
    assert ask(id=2, method="tools/list", params=[1])["error"]["code"] == -32602
    assert ask(id=3, method="resources/list")["error"]["code"] == -32601
    unknown = ask(id=4, method="tools/call", params={"name": "nope"})
    assert unknown["error"]["message"] == "unknown tool nope"
    assert _call(tmp_path, "uiux_search", [1])["error"]["code"] == -32602
    with pytest.raises(ValueError, match="unknown tool"):
        mcp_server.call(tmp_path, "nope", {})


def test_an_empty_engine_answer_says_so(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(engine, "search", lambda *a: EngineResult("✅ done", ()))
    reply = _call(tmp_path, "uiux_search", {"query": "x"})
    assert reply["result"]["content"][0]["text"] == "No result."


def test_a_master_reached_through_a_linked_project_is_refused(tmp_path: Path) -> None:
    real = tmp_path / "real"
    (real / "design-system" / "shop").mkdir(parents=True)
    (real / "design-system" / "shop" / "MASTER.md").write_text(
        "# Ours\n", encoding="utf-8"
    )
    link = tmp_path / "link"
    link.symlink_to(real, target_is_directory=True)
    reply = _call(link, "uiux_project_design_system", {})
    assert reply["result"]["isError"]
    assert "outside the project" in reply["result"]["content"][0]["text"]


def test_the_server_answers_every_line_and_survives_a_bad_one(
    tmp_path: Path, monkeypatch
) -> None:
    real = mcp_server.handle

    def handle(root, message):
        if message.get("method") == "explode":
            raise RuntimeError("handler bug")
        return real(root, message)

    monkeypatch.setattr(mcp_server, "handle", handle)
    stdin = io.StringIO(
        "\n"
        "{not json\n"
        "[1]\n"
        '{"jsonrpc": "2.0", "id": 5, "method": "explode"}\n'
        '{"jsonrpc": "2.0", "id": 6, "method": "ping"}\n'
    )
    stdout = io.StringIO()
    mcp_server.serve(tmp_path, stdin=stdin, stdout=stdout)
    replies = [json.loads(line) for line in stdout.getvalue().splitlines()]
    assert [r.get("error", {}).get("code") for r in replies] == [
        -32700,
        -32600,
        -32603,
        None,
    ]
    assert replies[2]["id"] == 5 and replies[3]["id"] == 6


def test_a_stream_that_cannot_be_reconfigured_is_kept() -> None:
    stream = io.StringIO()
    assert mcp_server._utf8(stream) is stream


# --- the prompt section --------------------------------------------------------------


def test_the_section_names_the_projects_binding_master(tmp_path: Path) -> None:
    out = _record(tmp_path, source="project", masterPath="design-system/s/MASTER.md")
    (out / "design-system.md").write_text("x\n" * 4000, encoding="utf-8")
    text = prompt.uiux_section(tmp_path, role="nobody")
    assert "the project's own `design-system/s/MASTER.md`. It is binding" in text
    assert "(truncated — the full file is on disk)" in text


def test_the_section_says_a_generated_system_was_not_kept(tmp_path: Path) -> None:
    out = _record(tmp_path, source="generated")
    (out / "design-system.md").mkdir()  # unreadable: the section goes on without it
    text = prompt.uiux_section(tmp_path)
    assert "generated for this task (not persisted in the project)" in text


def test_the_section_warns_about_a_withheld_master(tmp_path: Path) -> None:
    _record(
        tmp_path,
        status="withheld",
        source="project",
        masterPath="design-system/s/MASTER.md",
    )
    assert "was **withheld**" in prompt.uiux_section(tmp_path)


def test_no_section_without_a_ui_verdict(tmp_path: Path) -> None:
    _record(tmp_path, relevance={"verdict": "not-ui"})
    assert prompt.uiux_section(tmp_path) == ""


def test_a_subtask_without_files_or_forecast_still_gets_the_section(
    tmp_path: Path, monkeypatch
) -> None:
    _record(tmp_path, source="generated")
    assert prompt.uiux_section(tmp_path, {"description": "no files named"})
    monkeypatch.setitem(sys.modules, "foundation.plan_forecast", None)
    assert prompt._subtask_touches_ui({"files_to_modify": ["App.tsx"]}) is None


def test_the_checklist_needs_the_skill_and_its_section(
    tmp_path: Path, monkeypatch
) -> None:
    monkeypatch.setattr(prompt, "skill_dir", lambda: None)
    assert prompt.qa_checklist() == ""
    monkeypatch.setattr(prompt, "skill_dir", lambda: tmp_path)
    assert prompt.qa_checklist() == ""
    (tmp_path / "references").mkdir()
    (tmp_path / "references" / "pro-rules.md").write_text("# Rules\n", encoding="utf-8")
    assert prompt.qa_checklist() == ""


# --- relevance ---------------------------------------------------------------------------


def test_the_override_without_a_spec_or_a_file(tmp_path: Path) -> None:
    assert read_override(None) == "auto"
    with pytest.raises(ValueError, match="mode must be one of"):
        write_override(tmp_path, "always")
    assert write_override(tmp_path, "auto") == "auto"


def test_the_task_words_fall_back_to_the_spec(tmp_path: Path) -> None:
    assert task_description(None) == ""
    (tmp_path / "requirements.json").write_text("{broken", encoding="utf-8")
    assert task_description(tmp_path) == ""
    (tmp_path / "spec.md").write_text("# Checkout page\n", encoding="utf-8")
    assert task_description(tmp_path) == "# Checkout page\n"


def test_a_ui_project_with_no_word_and_no_forecast_is_unknown(
    project: Path, monkeypatch
) -> None:
    monkeypatch.setitem(sys.modules, "foundation.plan_forecast", None)
    verdict = assess(project, None, description="")
    assert (verdict.verdict, verdict.reason) == ("unknown", "no-signal")


# --- runtime, integration, settings, surface ---------------------------------------


def test_the_skill_is_looked_for_where_the_person_says_first(
    tmp_path: Path, monkeypatch
) -> None:
    monkeypatch.setenv(runtime.HOME_ENV, str(tmp_path / "mine"))
    monkeypatch.setitem(sys.modules, "skills_registry.bundled", None)
    found = runtime._candidates()
    assert found[0] == tmp_path / "mine"
    assert any(p.parts[-2:] == ("bundled", runtime.SKILL_NAME) for p in found)


def test_without_the_skill_the_doctor_says_how_to_vendor_it(monkeypatch) -> None:
    monkeypatch.setattr(runtime, "_candidates", lambda: [])
    assert runtime.skill_dir() is None
    report = runtime.doctor().to_dict()
    assert report["installed"] is False
    assert "vendor_ui_ux_pro_max.py" in report["reason"]


def test_the_tools_are_offered_only_on_a_ui_verdict(
    tmp_path: Path, monkeypatch
) -> None:
    _record(tmp_path, relevance={"verdict": "not-ui"})
    assert integration.active_for(tmp_path) is False

    def broken(spec_dir):
        raise RuntimeError("bad record")

    monkeypatch.setattr(preflight, "read_result", broken)
    assert integration.active_for(tmp_path) is False


def test_the_server_is_started_on_the_project(tmp_path: Path) -> None:
    config = integration.mcp_server_config(tmp_path)
    assert config["command"] == sys.executable
    assert config["args"][0].endswith("uiux_mcp.py")
    assert config["args"][-2:] == ["--project-dir", str(tmp_path.resolve())]


def test_settings_read_from_the_project_ignore_noise(tmp_path: Path) -> None:
    (tmp_path / ".workpilot").mkdir()
    (tmp_path / ".workpilot" / ".env").write_text(
        "# comment\n\nUIUX_ENABLED=maybe\nUIUX_MAX_GUIDELINES=50\n", encoding="utf-8"
    )
    assert is_enabled(tmp_path) is True
    assert max_guidelines(tmp_path) == 5


def test_an_empty_path_is_not_an_interface_file() -> None:
    assert is_ui_path("./") is False


# --- the brain --------------------------------------------------------------------------


@pytest.fixture
def active_brain(monkeypatch):
    import brain.runtime

    monkeypatch.setattr(brain.runtime, "active", lambda: True)


def test_only_a_merged_ui_task_with_a_master_is_filed(
    project: Path, active_brain
) -> None:
    spec = _spec(project)
    _record(spec, relevance={"verdict": "not-ui"})
    assert knowledge.record_merged_design_system(project, spec.name) is None
    _record(spec)
    assert knowledge.record_merged_design_system(project, spec.name) is None


def test_a_brain_that_fails_never_costs_the_merge(
    project: Path, active_brain, monkeypatch, capsys
) -> None:
    spec = _spec(project)
    _record(spec)
    (project / "design-system" / "shop").mkdir(parents=True)
    (project / "design-system" / "shop" / "MASTER.md").write_text(
        "# Ours\n", encoding="utf-8"
    )
    monkeypatch.setitem(sys.modules, "brain.vault", None)
    assert knowledge.record_merged_design_system(project, spec.name) is None

    monkeypatch.setattr(
        knowledge, "record_merged_design_system", lambda *a: "knowledge/x.md"
    )
    knowledge.on_merge(SimpleNamespace(project_dir=project, spec_name=spec.name))
    assert "design system filed in knowledge/x.md" in capsys.readouterr().out


@pytest.fixture
def brain_root(tmp_path: Path, monkeypatch) -> Path:
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("WORKPILOT_BRAIN_HOME", str(home))
    monkeypatch.setenv("WORKPILOT_BRAIN_CONFIG", str(home / "brain.json"))
    monkeypatch.setenv("HERMES_HOME", str(home / ".hermes"))
    monkeypatch.setenv("BRAIN_PULL_INTERVAL", "0")
    monkeypatch.setenv("BRAIN_AUTO_PUSH", "false")
    monkeypatch.setenv("BRAIN_AUTO_PULL", "false")
    monkeypatch.delenv("BRAIN_ENABLED", raising=False)
    monkeypatch.setenv("WORKPILOT_BRAIN_DIR", str(tmp_path / "brain"))
    real_which = shutil.which
    monkeypatch.setattr(
        shutil,
        "which",
        lambda name, *a, **k: None if name == "claude" else real_which(name, *a, **k),
    )
    from brain import Brain

    brain = Brain(tmp_path / "brain")
    brain.init()
    return brain.root


def test_an_unchanged_design_system_is_not_filed_again(
    project: Path, brain_root: Path, monkeypatch
) -> None:
    spec = _spec(project)
    _record(spec)
    (project / "design-system" / "shop").mkdir(parents=True)
    (project / "design-system" / "shop" / "MASTER.md").write_text(
        "# Ours\n\n| Primary | `#123456` |\n", encoding="utf-8"
    )
    rel = knowledge.record_merged_design_system(project, spec.name)
    assert rel and (brain_root / rel).is_file()

    import brain.learn

    writes: list[str] = []
    monkeypatch.setattr(brain.learn, "record", lambda *a, **k: writes.append(a[1]))
    # The note now ends with the links the brain added: still the same content.
    assert knowledge.record_merged_design_system(project, spec.name) == rel
    assert writes == []
