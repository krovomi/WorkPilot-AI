"""The surgeon's rules at their edges: a plan the page sent that does not hold, messages, conventions, parts and history lines."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from git_surgeon import history as surgeon_history
from git_surgeon import messages
from git_surgeon.apply import validate
from git_surgeon.commits import Commit, FileChange, SurgeonError
from git_surgeon.conventions import (
    Convention,
    conforms,
    describe_files,
    detect_convention,
    suggest_message,
)
from git_surgeon.domains import domain_of
from git_surgeon.planner import Planned, _body, build_plan, first_rewritten

CONVENTIONAL = Convention("conventional", "default")
A, B, C = "a" * 40, "b" * 40, "c" * 40


def _commit(sha: str, message: str, files=("src/app.py",), parents=None) -> Commit:
    return Commit(
        sha=sha,
        parents=parents if parents is not None else ["0" * 40],
        author_name="Ana",
        author_email="ana@example.test",
        author_date="2026-01-01T00:00:00+00:00",
        message=message,
        files=[FileChange(path=p, added=1) for p in files],
    )


# -- a plan as the page sent it -------------------------------------------------


@pytest.mark.parametrize(
    ("raw", "commits", "words"),
    [
        ([], [_commit(A, "feat: a")], "empty or too long"),
        ("not a list", [_commit(A, "feat: a")], "empty or too long"),
        (
            [{"kind": "keep", "sources": [A], "message": "feat: a"}],
            [_commit(A, "feat: a", parents=[B, C])],
            "merge commits",
        ),
        (["a step"], [_commit(A, "feat: a")], "is not a step"),
        ([{"kind": "drop", "sources": [A]}], [_commit(A, "feat: a")], "is not a step"),
        ([{"kind": "keep", "sources": []}], [_commit(A, "feat: a")], "has no commit"),
        (
            [{"kind": "keep", "sources": [B], "message": "feat: a"}],
            [_commit(A, "feat: a")],
            "outside the range",
        ),
        (
            [{"kind": "squash", "sources": [A], "message": "feat: a"}],
            [_commit(A, "feat: a")],
            "only a squash",
        ),
        (
            [{"kind": "keep", "sources": [A], "message": 3}],
            [_commit(A, "feat: a")],
            "not text",
        ),
        (
            [{"kind": "keep", "sources": [A], "message": "a\x00b"}],
            [_commit(A, "feat: a")],
            "not text",
        ),
        (
            [{"kind": "keep", "sources": [A], "message": "   "}],
            [_commit(A, "feat: a")],
            "no subject",
        ),
        (
            [
                {
                    "kind": "split",
                    "sources": [A],
                    "message": "feat: a",
                    "paths": ["elsewhere.py"],
                }
            ],
            [_commit(A, "feat: a")],
            "does not touch",
        ),
        (
            [{"kind": "split", "sources": [A], "message": "feat: a", "paths": "x"}],
            [_commit(A, "feat: a")],
            "does not touch",
        ),
        (
            [
                {"kind": "keep", "sources": [A], "message": "feat: a"},
                {"kind": "keep", "sources": [A], "message": "feat: a"},
            ],
            [_commit(A, "feat: a"), _commit(B, "feat: b")],
            "exactly once",
        ),
    ],
)
def test_a_plan_that_does_not_hold_is_refused(raw, commits, words):
    with pytest.raises(SurgeonError, match=words):
        validate(raw, commits)


def test_a_split_in_parts_counts_its_commit_once():
    commit = _commit(A, "feat: a", files=("src/app.py", "tests/test_app.py"))
    steps = validate(
        [
            {
                "kind": "split",
                "sources": [A],
                "message": "feat: app",
                "paths": ["src/app.py"],
            },
            {"kind": "split", "sources": [A], "message": "test: app", "paths": []},
        ],
        [commit],
    )
    assert [s.paths for s in steps] == [["src/app.py"], []]


# -- messages written by a model -------------------------------------------------


def _reword_step() -> tuple[list[Planned], list[Commit]]:
    commit = _commit(A, "stuff\n\nthe body")
    return [Planned("p1", "reword", [A], "stuff\n\nthe body")], [commit]


@pytest.mark.parametrize(
    "answer",
    ["no json here", "{not: json}", '["a", "list"]', '{"p1": 3}'],
)
def test_an_answer_without_a_usable_object_keeps_nothing(answer):
    steps, commits = _reword_step()
    assert messages.reword(steps, commits, CONVENTIONAL, ask=lambda *_: answer) == 0
    assert steps[0].message.startswith("stuff")


def test_only_rewritten_steps_are_asked_about():
    asked: list[str] = []
    steps = [Planned("p1", "keep", [A], "feat: a")]
    kept = messages.reword(
        steps, [_commit(A, "feat: a")], CONVENTIONAL, ask=lambda p, _d: asked.append(p)
    )
    assert kept == 0 and asked == []


@pytest.mark.parametrize(
    ("convention", "words"),
    [
        (Convention("gitmoji", "project"), "gitmoji"),
        (Convention("custom", "project", r"^\[\w+\] "), "regular expression"),
    ],
)
def test_the_prompt_names_the_convention(convention, words):
    prompts: list[str] = []
    steps, commits = _reword_step()

    def ask(prompt: str, _dir: str | None) -> str:
        prompts.append(prompt)
        return "{}"

    messages.reword(steps, commits, convention, ask=ask)
    assert words in prompts[0]


def test_the_model_is_asked_once_through_the_one_shot_path(monkeypatch):
    import core.oneshot as oneshot

    seen: dict[str, object] = {}

    async def fake(prompt, **kwargs):
        seen.update(kwargs)
        return '{"p1": "feat(app): add the cart total"}'

    monkeypatch.setattr(oneshot, "oneshot_completion", fake)
    steps, commits = _reword_step()
    assert messages.reword(steps, commits, CONVENTIONAL, project_dir="/p") == 1
    assert steps[0].message == "feat(app): add the cart total\n\nthe body"
    assert seen["max_turns"] == 1 and seen["project_dir"] == "/p"


# -- conventions -----------------------------------------------------------------


def _project_file(root: Path, text: str) -> None:
    path = root / ".workpilot" / "git-surgeon.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


@pytest.mark.parametrize(
    ("config", "files", "subjects", "expected"),
    [
        ("{broken", [], [], ("conventional", "default")),
        ('["a list"]', [], [], ("conventional", "default")),
        ('{"convention": "custom", "pattern": 3}', [], [], ("conventional", "default")),
        (
            '{"convention": "custom", "pattern": "(["}',
            [],
            [],
            ("conventional", "default"),
        ),
        ('{"convention": "gitmoji"}', [], [], ("gitmoji", "project")),
        (None, ["commitlint.config.js"], [], ("conventional", "commitlint")),
        (None, [".gitmojirc.json"], [], ("gitmoji", "gitmoji")),
        (None, [], [":bug: Fix it", ":sparkles: Add it"], ("gitmoji", "history")),
        (None, [], ["did a thing", "and another"], ("conventional", "default")),
    ],
)
def test_the_convention_is_read_from_what_holds(
    tmp_path: Path, config, files, subjects, expected
):
    if config is not None:
        _project_file(tmp_path, config)
    for name in files:
        (tmp_path / name).write_text("", encoding="utf-8")
    found = detect_convention(tmp_path, subjects)
    assert (found.kind, found.source) == expected


def test_a_custom_pattern_that_does_not_compile_conforms_nothing():
    assert conforms("[app] add it", Convention("custom", "project", "([")) is False


@pytest.mark.parametrize(
    ("subjects", "paths", "convention", "expected"),
    [
        (
            [":bug: Repair the cart"],
            ["src/cart.py"],
            Convention("gitmoji", "x"),
            ":bug: Repair the cart",
        ),
        (
            ["Add the cart"],
            ["src/cart.py"],
            Convention("custom", "x", "^Add"),
            "Add the cart",
        ),
        (["wip"], [], CONVENTIONAL, "chore: update files"),
        (
            ["feat: add the cart"],
            [],
            Convention("gitmoji", "x"),
            ":sparkles: Add the cart",
        ),
    ],
)
def test_a_message_by_rules(subjects, paths, convention, expected):
    assert suggest_message(subjects, paths, [], convention) == expected


def test_files_are_described_by_their_names():
    assert describe_files(["", ""]) == "update files"
    assert (
        describe_files(["a.py", "b.py", "c.py", "d.py"]) == "update a, b, c and 1 more"
    )


@pytest.mark.parametrize(
    ("path", "domain"),
    [
        ("docs/diagram.png", "docs"),
        ("src/main.py", "root"),
        ("Billing/pay.py", "Billing"),
    ],
)
def test_the_part_of_the_project_a_file_belongs_to(path, domain):
    assert domain_of(path) == domain


# -- the plan --------------------------------------------------------------------


def test_an_empty_message_has_no_body():
    assert _body("") == ""


def test_a_fixup_of_an_older_commit_joins_it_and_one_of_nothing_stays_alone():
    commits = [
        _commit(A, "feat(app): add the cart (#12)", files=("src/app.py",)),
        _commit(B, "docs: explain the cart", files=("docs/cart.md",)),
        _commit(C, "fixup! feat(app): add the cart (#12)", files=("src/app.py",)),
        _commit("d" * 40, "fixup! never made", files=("src/other.py",)),
    ]
    plan = build_plan(commits, CONVENTIONAL)
    assert [(s.kind, s.sources) for s in plan] == [
        ("squash", [A, C]),
        ("keep", [B]),
        ("reword", ["d" * 40]),
    ]
    assert plan[0].message.startswith("feat(app): add the cart (#12)")


def test_a_squash_keeps_the_pull_request_number_of_its_commits():
    commits = [
        _commit(A, "wip (#7)", files=("src/app.py",)),
        _commit(B, "wip", files=("src/app.py",)),
    ]
    [step] = build_plan(commits, CONVENTIONAL)
    assert step.kind == "squash"
    assert step.message.split("\n", 1)[0].endswith("(#7)")


def test_a_squash_takes_the_pull_request_number_of_a_joined_commit():
    commits = [
        _commit(A, "Add the cart", files=("src/app.py",)),
        _commit(B, "fix typo (#7)", files=("src/app.py",)),
    ]
    [step] = build_plan(commits, CONVENTIONAL)
    assert step.kind == "squash"
    assert step.message.split("\n", 1)[0] == "feat: add the cart (#7)"


def test_a_plan_of_kept_commits_keeps_every_sha():
    commits = [_commit(A, "feat: add a"), _commit(B, "feat: add b")]
    plan = build_plan(commits, CONVENTIONAL)
    assert first_rewritten(commits, plan) == 2


# -- the surgeon's own history -----------------------------------------------------


def _link(link: Path, target: Path) -> None:
    try:
        link.symlink_to(target, target_is_directory=target.is_dir())
    except (OSError, NotImplementedError):
        pytest.skip("symbolic links cannot be created here")


def test_a_linked_folder_or_file_is_never_written_through(tmp_path: Path):
    outside = tmp_path / "outside"
    outside.mkdir()
    repo = tmp_path / "repo"
    (repo / ".workpilot").mkdir(parents=True)
    _link(repo / ".workpilot" / "git-surgeon", outside)
    surgeon_history.record(repo, {"at": "2026-01-01"})
    assert list(outside.iterdir()) == []
    assert surgeon_history.read(repo) == []

    other = tmp_path / "other"
    (other / ".workpilot" / "git-surgeon").mkdir(parents=True)
    target = tmp_path / "target.jsonl"
    target.write_text("", encoding="utf-8")
    _link(other / ".workpilot" / "git-surgeon" / "history.jsonl", target)
    surgeon_history.record(other, {"at": "2026-01-01"})
    assert target.read_text(encoding="utf-8") == ""
    assert surgeon_history.read(other) == []


def test_a_history_never_written_is_empty(tmp_path: Path):
    assert surgeon_history.read(tmp_path) == []
    assert not (tmp_path / ".workpilot").exists()


def test_lines_that_do_not_hold_are_passed_over_month_by_month(tmp_path: Path):
    rows = [
        {"at": "2026-01-03", "counts": {"squash": 2, "reword": "x"}, "after": 80},
        {"at": "2026-01-09", "counts": "none", "after": "high"},
        {"at": "bad"},
    ]
    for row in rows:
        surgeon_history.record(tmp_path, row)
    path = tmp_path / ".workpilot" / "git-surgeon" / "history.jsonl"
    with path.open("a", encoding="utf-8") as handle:
        handle.write("{broken\n" + json.dumps(["a list"]) + "\n")
    assert surgeon_history.monthly(tmp_path) == [
        {
            "month": "2026-01",
            "runs": 2,
            "squash": 2,
            "reword": 0,
            "split": 0,
            "readability": 80,
        }
    ]
