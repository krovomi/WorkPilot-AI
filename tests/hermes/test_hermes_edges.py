"""hermes at its edges: a Windows home, trust entries that do not read, a brain that is off or fails, a persona that cannot be written, a refresh that cannot run."""

from __future__ import annotations

import subprocess
from pathlib import Path
from types import SimpleNamespace

import brain.agents as brain_agents
import brain.runtime as brain_runtime
import brain.vault as brain_vault
import hermes.home as home_module
import hermes.soul as soul
import learning_loop.hermes_ingest as hermes_ingest
import pytest
from hermes.brain_link import brain_link, share_skill
from hermes.loop import CycleReport, run_cycle
from hermes.readiness import Check, HermesReport
from hermes.version import satisfies

# -- the home ---------------------------------------------------------------------------


def test_on_windows_the_home_is_under_local_app_data(tmp_path: Path, monkeypatch):
    monkeypatch.delenv("HERMES_HOME", raising=False)
    monkeypatch.setattr(home_module, "is_windows", lambda: True)
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    assert home_module.hermes_home() == tmp_path / "hermes"
    monkeypatch.delenv("LOCALAPPDATA")
    assert home_module.hermes_home() == Path.home() / "AppData" / "Local" / "hermes"


def test_trust_entries_are_read_one_or_many_and_blanks_skipped(tmp_path: Path):
    (tmp_path / "config.yaml").write_text(
        f"skills:\n  trusted_project_dirs: {tmp_path}\n", encoding="utf-8"
    )
    assert home_module.trusted_project_dirs(tmp_path) == [tmp_path.resolve()]
    (tmp_path / "config.yaml").write_text(
        f"skills:\n  trusted_project_dirs: ['', '{tmp_path}']\n", encoding="utf-8"
    )
    assert home_module.is_trusted(tmp_path, tmp_path) is True


def test_a_project_path_that_cannot_be_resolved_is_not_trusted(tmp_path: Path):
    assert home_module.is_trusted(Path("~no-such-user-here/repo"), tmp_path) is False


# -- the brain --------------------------------------------------------------------------------


class _Brain:
    def __init__(self, root: Path, write_error: Exception | None = None):
        self.root = root
        self._write_error = write_error
        self.written = []

    def write(self, title, body, **kwargs):
        if self._write_error is not None:
            raise self._write_error
        self.written.append((title, body, kwargs))
        return SimpleNamespace(rel=kwargs["path"])


@pytest.fixture
def brain_on(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(brain_runtime, "active", lambda _root: True)
    brain = _Brain(tmp_path / "brain")
    monkeypatch.setattr(brain_vault, "Brain", lambda: brain)
    return brain


def test_the_link_reads_hermes_mcp_config(tmp_path: Path, monkeypatch, brain_on):
    from brain.connect import SERVER_NAME

    config = tmp_path / "mcp.json"
    config.write_text(f'{{"{SERVER_NAME}": {{}}}}', encoding="utf-8")
    monkeypatch.setattr(
        brain_agents, "agent", lambda _name: SimpleNamespace(mcp_path=lambda: config)
    )
    assert brain_link().hermes_connected is True

    def broken(_name):
        raise KeyError("hermes")

    monkeypatch.setattr(brain_agents, "agent", broken)
    link = brain_link()
    assert link.active is True and link.hermes_connected is False


def test_a_brain_that_cannot_open_is_no_link(monkeypatch):
    def broken():
        raise OSError("vault locked")

    monkeypatch.setattr(brain_vault, "Brain", broken)
    assert brain_link().active is False


def test_a_shared_skill_carries_its_category(brain_on):
    rel = share_skill(
        "Deploy",
        description="Ship it.",
        procedure="1. build",
        category="Ops Tasks",
        brain=brain_on,
    )
    assert rel == "knowledge/hermes/deploy.md"
    _title, body, kwargs = brain_on.written[0]
    assert "Catégorie hermes : `Ops Tasks`." in body
    assert kwargs["tags"] == ["hermes", "skill", "ops-tasks"]


def test_a_skill_the_brain_refuses_is_not_filed(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(brain_runtime, "active", lambda _root: True)
    refusing = _Brain(tmp_path, write_error=PermissionError("read-only"))
    assert share_skill("x", description="", procedure="p", brain=refusing) is None


# -- the loop and the report ----------------------------------------------------------------


def test_a_report_lists_what_is_missing_and_how_to_fix_it(tmp_path: Path):
    report = HermesReport(
        installed=True,
        home=tmp_path,
        checks=(
            Check("soul", False, remedy="install the persona"),
            Check("version", False, "0.1.0"),
        ),
    )
    assert report.describe() == (
        "hermes: degraded\n"
        "  soul: missing\n"
        "    -> install the persona\n"
        "  version: 0.1.0"
    )
    cycle = CycleReport(surface="build", readiness=report)
    assert cycle.describe() == report.describe()


def test_a_cycle_whose_ingest_fails_reports_readiness_only(tmp_path: Path, monkeypatch):
    home = tmp_path / "hermes-home"
    home.mkdir()

    def broken(*_args, **_kwargs):
        raise RuntimeError("skills unreadable")

    monkeypatch.setattr(hermes_ingest, "ingest_hermes_skills", broken)
    cycle = run_cycle(tmp_path, home=home)
    assert cycle.ran is False and cycle.readiness.installed is True


def test_a_cycle_that_ran_counts_and_describes_what_it_kept(tmp_path: Path):
    ingest = SimpleNamespace(adopted=["a", "b"], describe=lambda: "2 kept")
    healthy = HermesReport(installed=True, home=tmp_path, checks=())
    cycle = CycleReport(surface="build", readiness=healthy, ingest=ingest)
    assert cycle.adopted == 2 and cycle.describe() == "2 kept"
    degraded = HermesReport(
        installed=True, home=tmp_path, checks=(Check("soul", False),)
    )
    cycle = CycleReport(surface="build", readiness=degraded, ingest=ingest)
    assert cycle.describe().endswith("\n2 kept")


def test_a_version_that_is_not_three_numbers_is_unknown():
    assert satisfies("1.x.0") is None


# -- the persona ---------------------------------------------------------------------------------


def test_no_persona_offered_is_not_installed(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(soul, "_BUNDLED_SOUL", tmp_path / "missing.md")
    assert soul.soul_status(None, tmp_path).state == "unavailable"
    assert soul.install_soul(None, tmp_path) == (
        False,
        "this repository ships no SOUL.md",
    )


def test_a_home_that_cannot_hold_the_persona_is_reported(tmp_path: Path):
    blocked = tmp_path / "home-is-a-file"
    blocked.write_text("x", encoding="utf-8")
    ok, message = soul.install_soul(None, blocked / "nested")
    assert ok is False and message == "could not write SOUL.md into the hermes home"


def test_a_refresh_that_cannot_run_is_unavailable(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(soul.shutil, "which", lambda _name: "/usr/bin/hermes")
    monkeypatch.setattr(soul, "installed_version", lambda _binary: None)

    def broken(*_args, **_kwargs):
        raise subprocess.TimeoutExpired("hermes", 5)

    monkeypatch.setattr(soul.subprocess, "run", broken)
    assert soul.refresh_prompts(tmp_path) == "unavailable"
