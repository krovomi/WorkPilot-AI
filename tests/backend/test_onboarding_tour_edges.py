"""Edges of the onboarding package: first tasks at their limit, the glossary,
the decisions read from commits and memory, the narration and the record."""

from __future__ import annotations

import importlib
import json
import subprocess
import sys
from pathlib import Path

import pytest

_BACKEND = Path(__file__).resolve().parents[2] / "apps" / "backend"
if str(_BACKEND) not in sys.path:
    sys.path.insert(0, str(_BACKEND))

from onboarding_agent import (  # noqa: E402
    OnboardingEngine,
    OnboardingPackageBuilder,
    tour_builder,  # noqa: E402
)
from onboarding_agent import decisions as decisions_module  # noqa: E402
from onboarding_agent import narrate as narrate_module  # noqa: E402
from onboarding_agent import story as story_module  # noqa: E402
from onboarding_agent.decisions import Decision  # noqa: E402
from onboarding_agent.messages import raw  # noqa: E402
from onboarding_agent.onboarding_engine import scan_project  # noqa: E402


def _write(root: Path, files: dict[str, str]) -> Path:
    for name, content in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
    return root


def _git(root: Path, *args: str) -> None:
    subprocess.run(
        ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", *args],
        cwd=root,
        check=True,
        capture_output=True,
    )


# --------------------------------------------------------------------------
# Tour, first tasks, glossary, markdown
# --------------------------------------------------------------------------


def test_package_of_a_project_with_ci_commands_and_roles(tmp_path: Path) -> None:
    root = _write(
        tmp_path,
        {
            "README.md": "# x\n",
            "package.json": '{"scripts": {"test": "vitest"}}',
            ".github/workflows/ci.yml": "on: push\n",
            ".config/tools/a.ts": "",
            ".config/tools/b.ts": "",
            "src/main.py": "def run():\n    pass\n" * 30,
            "src/empty_module.py": "",
            "widgets/one.ts": "export const a = 1;\n",
            "widgets/two.ts": "export const b = 1;\n",
        },
    )
    package = OnboardingPackageBuilder().build(root)
    assert any(step.file_path == ".github/workflows/ci.yml" for step in package.tour)
    paths = [step.file_path for step in package.tour]
    assert len(paths) == len(set(paths))
    markdown = tour_builder.render_markdown(package)
    assert "## Commands" in markdown
    assert "`npm run test`" in markdown


def test_a_file_that_is_both_an_entry_point_and_a_key_source_is_visited_once(
    tmp_path: Path,
) -> None:
    from onboarding_agent.onboarding_engine import KeyFile

    root = _write(tmp_path, {"src/main.py": "x = 1\n" * 400})
    guide = OnboardingEngine().generate(root)
    assert [e.path for e in guide.entry_points] == ["src/main.py"]
    guide.key_files.append(
        KeyFile(path="src/main.py", reason="Largest module", category="source")
    )
    paths = [step.file_path for step in tour_builder.build_tour(guide, root)]
    assert paths.count("src/main.py") == 1
    assert [s.order for s in tour_builder.build_tour(guide, root)] == list(
        range(1, len(paths) + 1)
    )


def test_first_tasks_stop_at_their_limit(tmp_path: Path) -> None:
    root = _write(
        tmp_path,
        {
            "a.py": "# TODO: first real task here\n# TODO: second real task\n",
            "b.py": "# TODO: third task in b\n",
        },
    )
    assert len(tour_builder.build_first_tasks(root, limit=1)) == 1
    assert len(tour_builder.build_first_tasks(root, limit=2)) == 2


def test_first_tasks_skip_short_notes_and_unreadable_files(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = _write(
        tmp_path,
        {
            "a.py": '# TODO: ab\n# TODO: "\\\\n";\n# FIXME: a long enough note\n',
            "locked.py": "# TODO: never read\n",
        },
    )
    real = Path.read_text

    def read_text(self: Path, *args, **kwargs):
        if self.name == "locked.py":
            raise PermissionError("locked")
        return real(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", read_text)
    tasks = tour_builder.build_first_tasks(root)
    titles = [t.title for t in tasks]
    assert any("a long enough note" in t for t in titles)
    assert not any("never read" in t for t in titles)
    assert not any(t.endswith("ab") for t in titles)


def test_derived_tasks_respect_the_budget(tmp_path: Path) -> None:
    root = _write(
        tmp_path,
        {
            "src/main.py": "# A documented entry point\n" + "x = 1\n" * 100,
            "src/core.py": "x = 1\n" * 100,
            **{f"lib/m{i}.py": "x = 1\n" for i in range(6)},
        },
    )
    scan = scan_project(root)
    guide = OnboardingEngine().generate(root, scan=scan)
    assert guide.entry_points and guide.architecture
    assert tour_builder._derive_first_tasks(guide, scan, budget=0) == []
    derived = tour_builder._derive_first_tasks(guide, scan, budget=20)
    # The entry point starts with a comment: it is documented already.
    assert not any("main.py" in t.title and "doc" in t.title.lower() for t in derived)


def test_glossary_skips_dot_directories_and_empty_files(tmp_path: Path) -> None:
    root = _write(
        tmp_path,
        {
            "payments/invoice_builder.py": "",
            "payments/invoice_sender.py": "class InvoiceSender:\n    pass\n",
        },
    )
    from onboarding_agent.onboarding_engine import ArchitectureNode

    architecture = [
        ArchitectureNode(path=".hidden", role="tooling", file_count=1),
        ArchitectureNode(path="payments", role="Payments", file_count=2),
    ]
    terms = tour_builder.build_glossary(root, architecture=architecture)
    assert ".hidden" not in [t.term for t in terms]
    definition = tour_builder._definition_for("unknown", "directory", {}, {}, [])
    assert definition.key.endswith("glossary.directory")


# --------------------------------------------------------------------------
# Decisions
# --------------------------------------------------------------------------


def test_breaking_commits_stop_at_their_limit(tmp_path: Path) -> None:
    _git(tmp_path, "init", "-q", "-b", "main")
    for i in range(3):
        (tmp_path / f"f{i}").write_text(str(i), encoding="utf-8")
        _git(tmp_path, "add", "-A")
        _git(tmp_path, "commit", "-q", "-m", f"feat!: drop the v{i} API")
    found = decisions_module._breaking_commits(tmp_path, 2)
    assert len(found) == 2


def test_memory_that_is_off_or_broken_gives_no_decision(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    project_memory = importlib.import_module("brain.project_memory")

    class Off:
        def __init__(self, project_dir):
            self.is_enabled = False

    monkeypatch.setattr(project_memory, "ProjectMemory", Off)
    assert decisions_module._memory(tmp_path, 3) == []

    class Broken:
        def __init__(self, project_dir):
            raise OSError("vault unreachable")

    monkeypatch.setattr(project_memory, "ProjectMemory", Broken)
    assert decisions_module._memory(tmp_path, 3) == []


# --------------------------------------------------------------------------
# Story
# --------------------------------------------------------------------------


def test_memory_decisions_become_chapter_lines(tmp_path: Path) -> None:
    root = _write(tmp_path, {"src/a.py": "x = 1\n", "src/b.py": "y = 2\n"})
    guide = OnboardingEngine().generate(root)
    chapters, _ = story_module.build_chapters(
        guide,
        [],
        [
            Decision(
                source="memory", title="Never call the API twice", status="gotcha"
            ),
            Decision(source="memory", title="Odd note", status="lesson"),
        ],
    )
    team = next(c for c in chapters if c.id == "decisions")
    rendered = [line.fallback for line in team.lines]
    assert any("Never call the API twice" in line for line in rendered)
    assert any("lesson" in line for line in rendered)


def test_joined_lists_every_item() -> None:
    joined = story_module._joined([raw("security"), raw("billing"), raw("search")])
    assert "security" in joined.fallback and "search" in joined.fallback


def test_record_write_failure_is_silent(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(self: Path, *args, **kwargs):
        raise PermissionError("read-only")

    monkeypatch.setattr(Path, "write_text", refuse)
    story_module.save_fingerprint(tmp_path, "abc", [], [])
    assert not (tmp_path / story_module._RECORD).exists()


def test_freshness_of_a_broken_record(tmp_path: Path) -> None:
    record = tmp_path / story_module._RECORD
    record.parent.mkdir(parents=True)
    record.write_text("{broken", encoding="utf-8")
    assert story_module.freshness(tmp_path, [], [])["known"] is False


# --------------------------------------------------------------------------
# Narration
# --------------------------------------------------------------------------


def test_narration_without_chapters_asks_nothing() -> None:
    def never(prompt: str, project_dir: str | None) -> str:  # pragma: no cover
        raise AssertionError("nothing to narrate")

    assert narrate_module.narrate([], "en", ask=never) == {
        "paragraphs": {},
        "answered": False,
        "missing": [],
    }


def test_answers_without_an_object_are_empty() -> None:
    assert narrate_module._answer("no json here") == {}
    assert narrate_module._answer("{not: json}") == {}


def test_ask_goes_through_the_oneshot_completion(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    oneshot = importlib.import_module("core.oneshot")
    seen: dict = {}

    async def fake(prompt, **kwargs):
        seen.update(kwargs, prompt=prompt)
        return json.dumps({"structure": "A paragraph."})

    monkeypatch.setattr(oneshot, "oneshot_completion", fake)
    answer = narrate_module._ask("facts", "/repo")
    assert json.loads(answer) == {"structure": "A paragraph."}
    assert seen["project_dir"] == "/repo"
    assert seen["max_turns"] == 1
