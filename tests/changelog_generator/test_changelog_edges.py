"""Changelog generator edges: unreadable cards, git's odd lines, each source's prompt."""

from __future__ import annotations

from pathlib import Path

import pytest
from changelog_generator import cards, git_history, prompts
from changelog_generator.options import BranchDiff, ChangelogOptions, GitHistory
from changelog_generator.prompts import CardSpec, Commit


def _answers(monkeypatch, outputs: dict[str, str]) -> list[list[str]]:
    """``git_history._git`` answering by the git command, recording each call."""
    calls: list[list[str]] = []

    def git(clone, args):
        calls.append(args)
        return outputs.get(" ".join(args[:3]), outputs.get(args[0], ""))

    monkeypatch.setattr(git_history, "_git", git)
    return calls


class TestCards:
    def test_a_file_that_cannot_be_opened_reads_as_nothing(self, tmp_path, monkeypatch):
        spec = tmp_path / "spec.md"
        spec.write_text("# Spec", encoding="utf-8")
        real_open = Path.open

        def open_(self, *args, **kwargs):
            if self.name == "spec.md":
                raise PermissionError("denied")
            return real_open(self, *args, **kwargs)

        monkeypatch.setattr(Path, "open", open_)
        assert cards._read(spec, 100) == ""

    def test_broken_or_listed_json_is_an_empty_object(self, tmp_path):
        (tmp_path / "broken.json").write_text("{broken", encoding="utf-8")
        (tmp_path / "list.json").write_text("[1]", encoding="utf-8")
        assert cards._json(tmp_path / "broken.json", 100) == {}
        assert cards._json(tmp_path / "list.json", 100) == {}


class TestGitHistory:
    def test_the_default_branch_is_the_one_origin_points_at(self, monkeypatch):
        _answers(monkeypatch, {"rev-parse --abbrev-ref origin/HEAD": "origin/trunk\n"})
        assert git_history.default_branch(Path(".")) == "trunk"

    def test_branches_skip_heads_and_remote_twins_and_stop_at_the_cap(
        self, monkeypatch
    ):
        listing = "origin/HEAD|\nmain|*\norigin/main|\norigin/feature|\n|\n"
        _answers(
            monkeypatch, {"rev-parse --abbrev-ref HEAD": "main\n", "branch": listing}
        )
        found = git_history.branches(Path("."))
        assert [(b["name"], b["isRemote"], b["isCurrent"]) for b in found] == [
            ("main", False, True),
            ("feature", True, False),
        ]
        monkeypatch.setattr(git_history, "MAX_REFS", 1)
        assert [b["name"] for b in git_history.branches(Path("."))] == ["main"]

    def test_tags_skip_blank_lines_and_stop_at_the_cap(self, monkeypatch):
        _answers(monkeypatch, {"tag": "\nv2|2026-11-02T10:00:00Z|abc\nv1\n"})
        assert git_history.tags(Path(".")) == [
            {"name": "v2", "date": "2026-11-02T10:00:00Z", "commit": "abc"},
            {"name": "v1", "date": None, "commit": None},
        ]
        monkeypatch.setattr(git_history, "MAX_REFS", 1)
        assert [t["name"] for t in git_history.tags(Path("."))] == ["v2"]

    def test_a_short_log_line_is_no_commit_and_a_subject_keeps_its_bar(self):
        (commit,) = git_history._parse_log(
            "abc|only three|parts\na|abc|feat: a | b|Ada|ada@x|2026"
        )
        assert commit.subject == "feat: a | b" and commit.date == "2026"

    @pytest.mark.parametrize(
        ("history", "tail"),
        [
            (
                GitHistory(type="since-date", since_date="2026-11-01"),
                ["--no-merges", "--since=2026-11-01"],
            ),
            (
                GitHistory(type="tag-range", from_tag="v1"),
                ["--end-of-options", "v1..HEAD"],
            ),
            (
                GitHistory(type="tag-range", from_tag="v1", to_tag="v2"),
                ["--end-of-options", "v1..v2"],
            ),
            (
                GitHistory(type="since-version", from_tag="v1"),
                ["--end-of-options", "v1..HEAD"],
            ),
            (
                GitHistory(type="since-version", include_merge_commits=True),
                ["--max-count=1000"],
            ),
        ],
    )
    def test_each_history_asks_git_for_its_commits(self, monkeypatch, history, tail):
        calls = _answers(monkeypatch, {})
        assert git_history.history_commits(Path("."), history) == []
        assert calls[0][-len(tail) :] == tail

    def test_a_changelog_that_resolves_out_of_the_clone_is_not_read(
        self, tmp_path, monkeypatch
    ):
        (tmp_path / "CHANGELOG.md").write_text("## [1.0.0]", encoding="utf-8")
        real_resolve = Path.resolve

        def resolve(self, *args, **kwargs):
            if self.name == "CHANGELOG.md":
                return Path("/elsewhere/CHANGELOG.md")
            return real_resolve(self, *args, **kwargs)

        monkeypatch.setattr(Path, "resolve", resolve)
        assert git_history.existing_changelog(tmp_path) == {"exists": False}


def test_a_branch_diff_without_branches_is_refused():
    with pytest.raises(ValueError, match="Say which branches"):
        ChangelogOptions(source_mode="branch-diff")


class TestPrompts:
    def test_a_spec_without_an_overview_gives_its_first_long_paragraph(self):
        spec = "# Title\n\nshort\n\nThe cart now keeps its items between visits."
        assert (
            prompts.extract_spec_overview(spec)
            == "The cart now keeps its items between visits."
        )
        assert prompts.extract_spec_overview("# Title\n\nshort") == ""

    def test_a_github_release_of_cards_asks_for_a_thematic_title(self):
        options = ChangelogOptions(
            task_ids=["001-cart"], format="github-release", version="2.0.0"
        )
        text = prompts.build_tasks_prompt(
            options, [CardSpec("001-cart", spec="# Only a title")]
        )
        assert 'The version header MUST be: "## 2.0.0 - [Your Thematic Title]"' in text
        assert "- **001-cart**" in text and "- **001-cart**:" not in text

    def test_a_simple_list_names_the_release(self):
        options = ChangelogOptions(
            task_ids=["001-cart"],
            format="simple-list",
            version="2.0.0",
            date="2026-11-29",
        )
        assert "# Release v2.0.0 (2026-11-29)" in prompts.build_tasks_prompt(
            options, [CardSpec("001-cart")]
        )

    @pytest.mark.parametrize(
        ("history", "context"),
        [
            (
                GitHistory(type="since-date", since_date="2026-11-01"),
                "These are commits since 2026-11-01.",
            ),
            (
                GitHistory(type="tag-range", from_tag="v1"),
                'These are commits between tag "v1" and "HEAD".',
            ),
            (
                GitHistory(type="tag-range", from_tag="v1", to_tag="v2"),
                'between tag "v1" and "v2".',
            ),
            (GitHistory(type="since-version", from_tag="v1"), None),
        ],
    )
    def test_each_history_tells_where_its_commits_come_from(self, history, context):
        options = ChangelogOptions(source_mode="git-history", git_history=history)
        text = prompts._source_context(options, 3)
        assert (context in text) if context else text == ""

    def test_cards_have_no_source_context(self):
        assert prompts._source_context(ChangelogOptions(task_ids=["001-cart"]), 1) == ""

    def test_a_subject_that_is_not_conventional_is_quoted_whole(self):
        options = ChangelogOptions(
            source_mode="branch-diff",
            branch_diff=BranchDiff(base_branch="main", compare_branch="pay"),
        )
        text = prompts.build_git_prompt(
            options, [Commit("abc", "abcdef", "Tidy the cart", "Ada", "a@x", "2026")]
        )
        assert "- abc | Tidy the cart | by Ada" in text
