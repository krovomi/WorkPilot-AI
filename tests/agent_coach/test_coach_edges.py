"""Edges of the coach: git answers it cannot use, files it must not follow, rare styles."""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest
from agent_coach import profile_injector, profile_store, style_lint, style_observer
from agent_coach.coach_engine import AgentRunRecord, CoachEngine
from agent_coach.profile_builder import tally
from agent_coach.profile_injector import deviations, profile_block
from agent_coach.profile_store import (
    PREFERENCES,
    PROFILE,
    coaching_active,
    load_profile,
    save_preferences,
    save_profile,
)
from agent_coach.style_dimensions import measure
from agent_coach.style_lint import lint_rules
from agent_coach.style_observer import (
    MERGED,
    Observation,
    observe,
    on_merge,
    record_merge,
    recorded_merges,
)
from agent_coach.usage_ingest import _as_float, load_agent_runs_from_usage


def _git(root: Path, *args: str) -> str:
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    env.update(
        GIT_AUTHOR_NAME="Ana",
        GIT_AUTHOR_EMAIL="ana@example.test",
        GIT_COMMITTER_NAME="Ana",
        GIT_COMMITTER_EMAIL="ana@example.test",
    )
    out = subprocess.run(
        ["git", *args], cwd=root, check=True, capture_output=True, text=True, env=env
    )
    return out.stdout.strip()


def _commit(root: Path, message: str, files: dict[str, str | None]) -> None:
    for rel, text in files.items():
        path = root / rel
        if text is None:
            path.unlink()
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
    _git(root, "add", "-A")
    _git(root, "commit", "-q", "-m", message)


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    root = tmp_path / "repo"
    root.mkdir()
    _git(root, "init", "-q", "-b", "main")
    _git(root, "config", "user.name", "Ana")
    _git(root, "config", "user.email", "ana@example.test")
    _git(root, "config", "commit.gpgsign", "false")
    (root / ".workpilot").mkdir()
    (root / ".gitignore").write_text(".workpilot/\n", encoding="utf-8")
    return root


def _link(link: Path, target: Path) -> None:
    try:
        link.symlink_to(target, target_is_directory=target.is_dir())
    except (OSError, NotImplementedError):
        pytest.skip("symlinks need privileges on this platform")


class TestObserver:
    def test_merges_that_are_not_builds_and_unreadable_diffs_are_skipped(
        self, monkeypatch, tmp_path
    ):
        def fake_git(args, cwd, timeout):
            if args[0] == "log" and "--merges" in args:
                stdout = (
                    "a\x1fp1 p2\x1fMerge branch 'feature/x'\n"  # not a build
                    "b\x1fp1\x1fMerge branch 'workpilot/1-x'\n"  # one parent
                    "broken line\n"
                )
                return SimpleNamespace(returncode=0, stdout=stdout)
            if args[0] == "log":
                return SimpleNamespace(
                    returncode=0, stdout="c1\x1fana@x\x1f1\x1fmsg\x1e"
                )
            if args[0] == "show":
                return SimpleNamespace(returncode=128, stdout="")
            return SimpleNamespace(returncode=0, stdout="")

        monkeypatch.setattr(style_observer, "run_git", fake_git)
        observations, info = observe(tmp_path)
        assert observations == [] and "gold" not in info and info["team"] == 1

    def test_recorded_merges_keep_only_well_formed_lines(self, repo):
        path = repo / MERGED
        path.parent.mkdir(parents=True)
        path.write_text(
            'not json\n{"hashes": ["a"]}\n{"hashes": "a"}\n[1]\n', encoding="utf-8"
        )
        assert recorded_merges(repo) == [{"hashes": ["a"]}]

    def test_an_agent_commit_that_adds_nothing_is_only_counted(self, repo):
        _commit(repo, "init", {"a.py": "value_name = compute_value()\n"})
        _commit(
            repo,
            "remove\n\nCo-Authored-By: Claude <noreply@anthropic.com>",
            {"a.py": None},
        )
        observations, info = observe(repo)
        assert info["agent"] == 1
        assert all(o.kind != "accepted" for o in observations)

    def test_a_merge_with_nothing_staged_reads_the_build_branch(self, repo):
        _commit(repo, "init", {"README.md": "x\n"})
        assert record_merge(repo, "missing", coached=False) == 0
        _git(repo, "checkout", "-q", "-b", "workpilot/005-task")
        _commit(repo, "agent", {"app.py": "def build_the_thing():\n    return 42\n"})
        _git(repo, "checkout", "-q", "main")
        _commit(repo, "second", {"README.md": "y\n"})
        assert record_merge(repo, "005-task", coached=True) == 2

    def test_linked_coach_folders_and_files_record_nothing(self, repo, tmp_path):
        outside = tmp_path / "outside"
        outside.mkdir()
        _link(repo / ".workpilot" / "coach", outside)
        assert record_merge(repo, "x", coached=False) == 0

    def test_a_linked_merged_file_records_nothing(self, repo, tmp_path):
        (repo / ".workpilot" / "coach").mkdir()
        outside = tmp_path / "merged.jsonl"
        outside.write_text("", encoding="utf-8")
        _link(repo / MERGED, outside)
        assert record_merge(repo, "x", coached=False) == 0
        assert outside.read_text(encoding="utf-8") == ""

    def test_on_merge_records_whether_the_coach_was_on(self, repo):
        _commit(repo, "init", {"README.md": "x\n"})
        (repo / "app.py").write_text("def build_the_thing():\n", encoding="utf-8")
        _git(repo, "add", "app.py")
        on_merge(SimpleNamespace(project_dir=str(repo), spec_name="006"))
        entry = json.loads((repo / MERGED).read_text(encoding="utf-8"))
        assert entry["spec"] == "006" and entry["coached"] is False


class TestLint:
    def test_dotnet_and_dart_naming_rules(self, tmp_path):
        (tmp_path / ".editorconfig").write_text(
            "dotnet_naming_style.pascal.capitalization = pascal_case\n"
            "dotnet_naming_style.camel.capitalization = camel_case\n",
            encoding="utf-8",
        )
        app = tmp_path / "app"
        app.mkdir()
        (app / "analysis_options.yaml").write_text(
            "linter:\n  rules:\n    - non_constant_identifier_names\n", encoding="utf-8"
        )
        rules = lint_rules(tmp_path)
        assert ("csharp", "naming_functions", "PascalCase", ".editorconfig") in rules
        assert ("csharp", "naming_variables", "camelCase", ".editorconfig") in rules
        assert (
            "dart",
            "naming_variables",
            "camelCase",
            "app/analysis_options.yaml",
        ) in rules

    def test_an_unreadable_config_or_folder_gives_no_rule(self, tmp_path, monkeypatch):
        (tmp_path / ".editorconfig").write_text("x", encoding="utf-8")

        def refuse(self, *args, **kwargs):
            raise PermissionError("denied")

        monkeypatch.setattr(Path, "read_text", refuse)
        monkeypatch.setattr(Path, "iterdir", refuse)
        assert style_lint._folders(tmp_path) == [tmp_path]
        assert lint_rules(tmp_path) == []


class TestDimensions:
    def test_a_ruby_method_ends_with_its_end(self):
        lines = ["def total_amount", "  sum = 1", "  sum", "end", "x = 1"]
        _, votes = measure("a.rb", lines)
        assert votes["naming_functions", "snake_case"] == 1

    def test_a_declaration_without_a_body_is_not_a_function(self):
        lines = ["int compute(int a)", "", "", "", "int other(int b) {", "  return b;"]
        _, votes = measure("a.c", lines)
        assert votes["naming_functions", "camelCase"] == 0

    def test_python_self_is_not_a_variable_and_short_names_count(self):
        _, votes = measure("a.py", ["self = 1", "ab = 2", "import os"])
        assert votes["name_length", "short"] == 1
        assert votes["imports", "module_import"] == 1

    def test_comments_in_english_and_short_ones(self):
        lines = ["# ok", "# this is the value for the test", "x = 1"]
        _, votes = measure("a.py", lines)
        assert votes["comment_language", "en"] == 1

    def test_deep_conditions_vote_for_nested(self):
        lines = [
            "if a:",
            "    if b:",
            "        if c:",
            "            if d:",
            "                x()",
        ]
        _, votes = measure("a.py", lines)
        assert votes["guard_style", "nested"] >= 1

    def test_a_default_import(self):
        _, votes = measure("a.js", ["import React from 'react';"])
        assert votes["imports", "default"] == 1


class TestStore:
    def test_a_linked_coach_folder_is_not_used(self, tmp_path):
        (tmp_path / ".workpilot").mkdir()
        outside = tmp_path / "outside"
        outside.mkdir()
        _link(tmp_path / ".workpilot" / "coach", outside)
        assert save_profile(tmp_path, {"languages": {}}) is False

    def test_a_broken_profile_is_no_profile(self, tmp_path):
        (tmp_path / PROFILE).parent.mkdir(parents=True)
        (tmp_path / PROFILE).write_text("{broken", encoding="utf-8")
        assert load_profile(tmp_path) is None

    def test_a_linked_target_is_not_written(self, tmp_path):
        (tmp_path / PROFILE).parent.mkdir(parents=True)
        outside = tmp_path / "x.json"
        outside.write_text("{}", encoding="utf-8")
        _link(tmp_path / PROFILE, outside)
        assert save_profile(tmp_path, {"languages": {}}) is False

    def test_a_failed_replace_leaves_no_temporary_file(self, tmp_path, monkeypatch):
        (tmp_path / ".workpilot").mkdir()

        def fail(src, dst):
            raise OSError("disk full")

        monkeypatch.setattr(profile_store.os, "replace", fail)
        with pytest.raises(OSError):
            save_profile(tmp_path, {"languages": {}})
        assert list((tmp_path / ".workpilot" / "coach").iterdir()) == []

    def test_preferences_need_a_workpilot_folder(self, tmp_path):
        with pytest.raises(ValueError):
            save_preferences(tmp_path, True, {})

    def test_coaching_is_active_only_with_a_style(self, tmp_path):
        (tmp_path / ".workpilot").mkdir()
        assert coaching_active(tmp_path) is False
        save_profile(
            tmp_path,
            {
                "languages": {
                    "python": {
                        "naming_variables": {
                            "state": "preferred",
                            "value": "snake_case",
                        }
                    }
                }
            },
        )
        assert coaching_active(tmp_path) is True
        save_preferences(tmp_path, False, {})
        assert (tmp_path / PREFERENCES).is_file()
        assert coaching_active(tmp_path) is False


class TestInjectorAndUsage:
    def test_an_unreadable_profile_gives_no_block(self, tmp_path, monkeypatch):
        def boom(root):
            raise ValueError("bad")

        monkeypatch.setattr(profile_injector, "load_preferences", boom)
        assert profile_block(tmp_path) == ""

    def test_a_dimension_the_task_did_not_touch_is_no_deviation(self):
        styles = {
            "python": {"comment_language": "fr", "naming_variables": "snake_case"}
        }
        found = deviations(styles, {"a.py": ["someValue = 1", "otherValue = 2"]})
        assert [d["dimension"] for d in found] == ["naming_variables"]

    def test_broken_cost_files_give_no_runs(self, tmp_path):
        folder = tmp_path / ".workpilot"
        folder.mkdir()
        (folder / "cost_data.json").write_text("{broken", encoding="utf-8")
        nested = folder / "worktrees" / "a"
        nested.mkdir(parents=True)
        (nested / "cost_data.json").write_text('{"usages": 3}', encoding="utf-8")
        assert load_agent_runs_from_usage(tmp_path) == []

    def test_a_cost_that_is_not_a_number_is_zero(self):
        assert _as_float("abc") == 0.0
        assert _as_float(None) == 0.0

    def test_the_engine_records_one_run(self):
        engine = CoachEngine()
        engine.record(AgentRunRecord(agent_name="coder", success=False))
        assert engine.generate_report().total_runs == 1

    def test_unknown_dimensions_are_not_tallied(self):
        obs = Observation("gold", "python", 1.0)
        obs.votes["made_up", "x"] = 5
        obs.votes["naming_variables", "made_up"] = 5
        assert tally([obs], [], now=1.0) == {}
