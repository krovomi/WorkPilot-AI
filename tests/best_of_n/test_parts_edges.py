"""Best-of-N parts on their own: the arbiter's parsing and history, divergence, ranking, variants."""

from __future__ import annotations

import importlib
import json
import os
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest
from best_of_n import BestOfNError, Variant, arbiter, divergence, parse_variants
from best_of_n.arbiter import (
    HISTORY,
    MAX_PATCH_CHARS,
    MAX_THREAD,
    history,
    parse_verdict,
    record_outcome,
)
from best_of_n.divergence import Changes, changes, pair_divergence, threshold
from best_of_n.rank import VariantScore, diff_size, measure_variant, rank_variants
from best_of_n.variants import STATE_FILENAME, copy_parent_spec, read_state, write_state

# The package exports a ``rank`` function, which hides the module of that name.
rank = importlib.import_module("best_of_n.rank")


def _git(cwd: Path, *args: str) -> str:
    return subprocess.run(
        [
            "git",
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@t.invalid",
            "-c",
            "commit.gpgsign=false",
            *args,
        ],
        cwd=cwd,
        check=True,
        capture_output=True,
        text=True,
        encoding="utf-8",
    ).stdout.strip()


@pytest.fixture
def worktree(tmp_path: Path) -> Path:
    root = tmp_path / "wt"
    root.mkdir()
    _git(root, "init", "-q", "-b", "main")
    (root / "app.py").write_text("X = 1\n", encoding="utf-8")
    _git(root, "add", "-A")
    _git(root, "commit", "-qm", "base")
    return root


def _gone_git(*args, **kwargs):
    raise OSError("git is not installed")


class TestArbiter:
    def test_a_long_patch_is_cut_where_the_arbiter_says(self):
        # Quoted as a diff: the cleaning keeps the whole cut patch and its mark,
        # where the cap of an issue body would drop both without a word.
        long = "+" + "x" * (MAX_PATCH_CHARS + 10)
        prompt = arbiter._prompt("task", {}, {"a-bon1": long, "a-bon2": ""})
        assert "[... patch cut ...]" in prompt and "(no change)" in prompt
        assert long[:MAX_PATCH_CHARS] in prompt

    @pytest.mark.parametrize("text", ["{not json}", "[1]", "no object"])
    def test_an_answer_that_is_not_an_object_is_no_verdict(self, text):
        assert parse_verdict(text, {"a": Changes()}) is None

    def test_a_merge_item_that_is_not_an_object_is_no_verdict(self):
        text = json.dumps({"choice": "merge", "confidence": "high", "merge": ["a.py"]})
        assert parse_verdict(text, {"a": Changes(), "b": Changes()}) is None

    def test_the_question_thread_has_a_limit(self):
        current = {"thread": [{"question": "q", "answer": "a"}] * MAX_THREAD}
        with pytest.raises(ValueError, match="ten questions"):
            arbiter.challenge("task", current, "why?", lambda s, p: "because")

    def test_an_arbiter_that_fails_or_stays_silent_gives_no_answer(self):
        def broken(system, prompt):
            raise RuntimeError("down")

        with pytest.raises(ValueError, match=r"could not answer \(RuntimeError\)"):
            arbiter.challenge("task", {}, "why?", broken)
        with pytest.raises(ValueError, match="gave no answer"):
            arbiter.challenge("task", {}, "why?", lambda s, p: "   ")

    def test_no_history_without_a_workpilot_folder_or_through_links(self, tmp_path):
        done = {"status": "done", "choice": "a"}
        record_outcome(tmp_path, "t", done, "a")
        assert not (tmp_path / ".workpilot").exists()
        (tmp_path / ".workpilot").mkdir()
        elsewhere = tmp_path / "elsewhere"
        elsewhere.mkdir()
        try:
            (tmp_path / ".workpilot" / "arbiter").symlink_to(
                elsewhere, target_is_directory=True
            )
        except (OSError, NotImplementedError):
            (tmp_path / ".workpilot" / "arbiter").mkdir()
            (tmp_path / HISTORY).mkdir()  # a folder where the history goes
            with pytest.raises(OSError):
                record_outcome(tmp_path, "t", done, "a")
            return
        record_outcome(tmp_path, "t", done, "a")
        assert list(elsewhere.iterdir()) == []

    def test_a_history_file_reached_through_a_link_is_not_written(self, tmp_path):
        (tmp_path / ".workpilot" / "arbiter").mkdir(parents=True)
        target = tmp_path / "outside.jsonl"
        target.write_text("", encoding="utf-8")
        try:
            (tmp_path / HISTORY).symlink_to(target)
        except (OSError, NotImplementedError):
            return  # no links here: the folder-in-the-way case above covers this system
        record_outcome(tmp_path, "t", {"status": "done", "choice": "a"}, "a")
        assert target.read_text(encoding="utf-8") == ""

    def test_a_merge_is_followed_when_the_adopted_variant_is_one_of_its_sources(
        self, tmp_path
    ):
        (tmp_path / ".workpilot").mkdir()
        current = {
            "status": "needs_human",
            "choice": "merge",
            "merge": [
                {"file": "a.py", "from": "x-bon1"},
                {"file": "b.py", "from": "x-bon2"},
            ],
            "facts": {"x-bon1": {}, "x-bon2": {}},
        }
        record_outcome(tmp_path, "x", current, "x-bon2")
        record_outcome(tmp_path, "x", {**current, "merge": None}, "x-bon2")
        lines = history(tmp_path)
        assert [line["followed"] for line in lines] == [True, False]
        assert lines[0]["merge"] is True and lines[0]["variants"] == 2

    def test_history_skips_broken_lines_and_refuses_a_huge_file(self, tmp_path):
        assert history(tmp_path) == []
        path = tmp_path / HISTORY
        path.parent.mkdir(parents=True)
        path.write_text(
            'not json\n[1]\n{"at": 3}\n{"at": "2026-11-29"}\n', encoding="utf-8"
        )
        assert history(tmp_path) == [{"at": "2026-11-29"}]
        with path.open("r+b") as handle:
            handle.truncate(4 * 1024 * 1024 + 1)
        assert history(tmp_path) == []


class TestDivergence:
    @pytest.mark.parametrize("raw", ["2", "-0.5"])
    def test_a_threshold_out_of_range_falls_back(self, monkeypatch, raw):
        monkeypatch.setenv("WORKPILOT_ARBITER_DIVERGENCE", raw)
        assert threshold() == divergence.DEFAULT_THRESHOLD

    def test_without_git_the_changes_are_unknown(self, worktree, monkeypatch):
        monkeypatch.setattr(divergence.subprocess, "run", _gone_git)
        assert changes(worktree, ["main"]).readable is False

    def test_files_that_cannot_be_read_as_text_have_no_text(
        self, worktree, monkeypatch, tmp_path
    ):
        (worktree / "tests").mkdir()
        (worktree / "tests" / "test_app.py").write_text(
            "def test_x():\n    pass\n", encoding="utf-8"
        )
        (worktree / "blob.bin").write_bytes(b"a\x00b")
        (worktree / "big.txt").write_text(
            "x" * (divergence.MAX_FILE_BYTES + 1), encoding="utf-8"
        )
        (worktree / "locked.txt").write_text("secret", encoding="utf-8")
        outside = tmp_path / "outside.txt"
        outside.write_text("outside", encoding="utf-8")
        try:
            os.symlink(outside, worktree / "link.txt")
        except (OSError, NotImplementedError):
            pass
        real = Path.read_bytes

        def read_bytes(self):
            if self.name == "locked.txt":
                raise PermissionError("locked")
            return real(self)

        monkeypatch.setattr(Path, "read_bytes", read_bytes)
        found = changes(worktree, ["no-such-ref", "main"])
        assert found.readable and found.tests == ["tests/test_app.py"]
        assert found.files["blob.bin"] is None and found.files["big.txt"] is None
        assert found.files["locked.txt"] is None
        assert found.files.get("link.txt") is None
        assert found.files["tests/test_app.py"].startswith("def test_x")

    def test_text_symlinked_inside_the_worktree_is_not_read(self, worktree):
        (worktree / "real.txt").write_text("real", encoding="utf-8")
        try:
            os.symlink(worktree / "real.txt", worktree / "alias.txt")
        except (OSError, NotImplementedError):
            return  # no links on this system: nothing to refuse
        assert divergence._text(worktree / "alias.txt") is None

    def test_similarity_of_missing_texts(self):
        assert pair_divergence(Changes(), Changes()) == 0.0
        both_gone = pair_divergence(
            Changes(files={"a": None}), Changes(files={"a": None})
        )
        one_gone = pair_divergence(
            Changes(files={"a": None}), Changes(files={"a": "x\n"})
        )
        assert both_gone == 0.0 and one_gone == 1.0


class TestRank:
    def test_without_git_nothing_is_measured(self, worktree, monkeypatch):
        monkeypatch.setattr(rank.subprocess, "run", _gone_git)
        assert diff_size(worktree, ["main"]) is None

    def test_no_fork_point_gives_no_size(self, worktree):
        assert diff_size(worktree, []) is None
        assert diff_size(worktree, ["no-such-ref"]) is None

    @pytest.mark.parametrize("failing", ["diff", "ls-files"])
    def test_a_git_step_that_fails_gives_no_size(self, worktree, monkeypatch, failing):
        real = rank._git

        def git(cwd, *args):
            if args[0] == failing:
                return 1, ""
            return real(cwd, *args)

        monkeypatch.setattr(rank, "_git", git)
        assert diff_size(worktree, ["main"]) is None

    def test_untracked_files_are_counted_line_by_line(
        self, worktree, monkeypatch, tmp_path
    ):
        real = rank._git

        def git(cwd, *args):
            if args[:2] == ("diff", "--numstat"):
                code, out = real(cwd, *args)
                return code, out + "odd row\n-\t-\tbin.dat\n"
            return real(cwd, *args)

        monkeypatch.setattr(rank, "_git", git)
        (worktree / "two.txt").write_text("a\nb", encoding="utf-8")
        (worktree / "blob.dat").write_bytes(b"\x00\x01\n")
        (worktree / "locked.txt").write_text("a\n", encoding="utf-8")
        try:
            os.symlink(tmp_path, worktree / "link")
        except (OSError, NotImplementedError):
            pass
        real_open = open

        def fake_open(path, *args, **kwargs):
            if Path(path).name == "locked.txt":
                raise PermissionError("locked")
            return real_open(path, *args, **kwargs)

        monkeypatch.setattr("builtins.open", fake_open)
        lines, files = diff_size(worktree, ["main"])
        assert lines == 2  # "two.txt"; the binary, locked and linked files add none
        assert files >= 4

    def test_a_plan_with_odd_subtasks_and_a_variant_without_worktree(self, tmp_path):
        variant = tmp_path / "x-bon1"
        variant.mkdir()
        (variant / "implementation_plan.json").write_text(
            json.dumps({"phases": [{"subtasks": ["x", {"status": "completed"}]}]}),
            encoding="utf-8",
        )
        score = measure_variant({"index": 1}, variant, None, tmp_path)
        assert (score.subtasks_done, score.subtasks_total) == (1, 1)
        assert score.worktree is False and score.diff_lines is None

    def test_an_unreadable_plan_and_a_goal_that_cannot_be_read(
        self, worktree, tmp_path, monkeypatch
    ):
        variant = tmp_path / "x-bon1"
        variant.mkdir()
        (variant / "implementation_plan.json").write_text("{broken", encoding="utf-8")
        monkeypatch.setattr(rank, "diff_size", lambda *args: None)
        monkeypatch.setattr(
            rank,
            "read_goal",
            lambda *args: (
                None,
                SimpleNamespace(status="invalid", reason="no goal file"),
            ),
        )
        score = measure_variant({"index": 1}, variant, worktree, tmp_path)
        assert score.subtasks_total == 0 and score.diff_lines is None
        assert (score.goal_status, score.goal_reason) == ("invalid", "no goal file")

    def test_an_unknown_criterion_is_an_error(self):
        with pytest.raises(ValueError, match="speed"):
            rank._criterion_values(
                "speed",
                [
                    VariantScore(
                        spec_id="a", index=1, engine={}, exit_code=0, worktree=False
                    )
                ],
            )
        assert rank_variants([])["recommended"] is None


class TestVariants:
    def test_the_request_is_a_list_of_objects(self):
        with pytest.raises(BestOfNError, match="must be a list"):
            parse_variants({"provider": "x"})
        with pytest.raises(BestOfNError, match="must be an object"):
            parse_variants(["a", "b"])

    def test_a_copy_needs_a_free_name_and_no_link(self, tmp_path):
        parent = tmp_path / "001"
        parent.mkdir()
        (parent / "spec.md").write_text("# x\n", encoding="utf-8")
        (parent / "notes").mkdir()
        (parent / "notes" / "a.md").write_text("a", encoding="utf-8")
        taken = tmp_path / "001-bon1"
        taken.mkdir()
        variant = Variant("anthropic", "m", "high")
        with pytest.raises(BestOfNError, match="already exists"):
            copy_parent_spec(parent, taken, "001", 1, variant)
        copy_parent_spec(parent, tmp_path / "001-bon2", "001", 2, variant)
        assert (tmp_path / "001-bon2" / "notes" / "a.md").is_file()
        try:
            (parent / "link").symlink_to(tmp_path)
        except (OSError, NotImplementedError):
            return  # no links on this system: nothing to refuse
        with pytest.raises(BestOfNError, match="symbolic link"):
            copy_parent_spec(parent, tmp_path / "001-bon3", "001", 3, variant)

    def test_a_state_file_that_is_a_link_is_neither_read_nor_written(self, tmp_path):
        target = tmp_path / "elsewhere.json"
        target.write_text("{}", encoding="utf-8")
        try:
            (tmp_path / STATE_FILENAME).symlink_to(target)
        except (OSError, NotImplementedError):
            return  # no links on this system: nothing to refuse
        assert read_state(tmp_path) is None
        with pytest.raises(BestOfNError, match="symbolic link"):
            write_state(tmp_path, {"phase": "running"})
        assert target.read_text(encoding="utf-8") == "{}"
