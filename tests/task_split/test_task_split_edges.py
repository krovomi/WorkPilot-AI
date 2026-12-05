"""The split of a big task in the cases `test_task_split.py` does not play.

A title read from the spec heading or the folder name, a spec holding a link
or a sub-folder or no spec.md, parts that cannot all be written, the worktree
copy of the card's metadata, a build step that meets an odd plan; plans whose
files, names and phases have unusual shapes; a diff check over cards it cannot
read or write; and a part group whose records are damaged.
"""

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest
from core.task_event import TaskEventEmitter
from foundation.platform import is_windows
from task_split import SplitError, SplitPolicy, diff_check, plan_slices, split_spec
from task_split import children as split_children
from task_split import step as split_step
from task_split.group import part_group
from task_split.slices import Slice, subtask_lines

from tests.task_split.test_task_split import (  # noqa: F401 - the fixture
    _json,
    _phase,
    _plan,
    _subtask,
    specs,
)

PARENT = "012-add-oauth"

# ── the title ────────────────────────────────────────────────────────────────


def test_the_title_falls_back_to_the_spec_heading_then_the_folder(tmp_path):
    spec = tmp_path / "007-cart"
    spec.mkdir()
    assert split_children._title(spec, {}) == "007-cart"  # no spec.md
    (spec / "spec.md").write_text("# Quick Spec: Cart totals\n", encoding="utf-8")
    assert split_children._title(spec, {}) == "Cart totals"
    (spec / "spec.md").write_text("No heading here.\n", encoding="utf-8")
    assert split_children._title(spec, {}) == "007-cart"


# ── writing the parts ────────────────────────────────────────────────────────


@pytest.mark.skipif(is_windows(), reason="symlinks need privileges on Windows")
def test_a_spec_holding_a_link_is_not_split(specs, tmp_path) -> None:
    (specs / PARENT / "notes.md").symlink_to(tmp_path)
    with pytest.raises(SplitError, match="the parts could not be written"):
        split_spec(specs / PARENT, env={})
    assert sorted(p.name for p in specs.iterdir()) == [PARENT]


def test_a_sub_folder_is_copied_and_a_missing_spec_is_only_the_note(specs):
    parent = specs / PARENT
    (parent / "attachments").mkdir()
    (parent / "attachments" / "mockup.png").write_bytes(b"png")
    (parent / "spec.md").unlink()

    result = split_spec(parent, env={})

    child = specs / result.children[0].spec_id
    assert (child / "attachments" / "mockup.png").read_bytes() == b"png"
    assert (child / "spec.md").read_text(encoding="utf-8").strip()


def test_parts_that_cannot_all_be_written_are_removed(specs, monkeypatch) -> None:
    written: list[str] = []

    def approve(self, child_dir, approved_by):
        written.append(child_dir.name)
        if len(written) == 2:
            raise OSError("disk full")

    monkeypatch.setattr(split_children.ReviewState, "approve", approve)
    with pytest.raises(SplitError, match="disk full"):
        split_spec(specs / PARENT, env={})
    assert sorted(p.name for p in specs.iterdir()) == [PARENT]


def test_the_worktree_copy_of_the_metadata_is_settled_too(specs, tmp_path) -> None:
    parent = specs / PARENT
    copy = tmp_path / "worktree" / PARENT
    copy.mkdir(parents=True)
    for name in ("implementation_plan.json", "task_metadata.json"):
        (copy / name).write_text(
            (parent / name).read_text(encoding="utf-8"), encoding="utf-8"
        )
    split_spec(parent, plan_dir=copy, env={})
    assert _json(copy / "task_metadata.json")["splitGroup"]["total"] == 2


def test_a_step_that_meets_an_odd_plan_builds_the_task_whole(specs, monkeypatch):
    def odd(*_args, **_kwargs):
        raise ValueError("phases is not a list")

    monkeypatch.setattr(split_step, "split_spec", odd)
    assert split_step.split_before_build(specs / PARENT, TaskEventEmitter) == []


# ── the cut ──────────────────────────────────────────────────────────────────


def test_files_named_alone_or_as_objects_are_weighed() -> None:
    assert subtask_lines({"files_to_modify": "src/a.py"}) == subtask_lines(
        {"files_to_modify": ["src/a.py"]}
    )
    assert subtask_lines({"files_to_create": [{"path": "a.ts"}, {"file": "b.ts"}]}) == (
        subtask_lines({"files_to_create": ["a.ts", "b.ts"]})
    )


def test_a_part_without_phase_names_is_numbered() -> None:
    assert Slice(index=3, phases=[{"name": " "}], lines=10, files=[]).name == "Part 3"


def test_phases_without_an_id_are_keyed_by_their_position() -> None:
    phase = {"name": "", "subtasks": [_subtask("1", 300, "a.py")]}
    other = {"name": "", "subtasks": [_subtask("2", 300, "b.py")]}
    slices = plan_slices({"phases": [phase, other]}, SplitPolicy(True, 400, 25))
    assert [s.name for s in slices] == ["Part 1", "Part 2"]
    assert slices[1].after == 1  # no depends_on: waits for the one before


@pytest.mark.parametrize("phases", ["many", ["not a phase", 3]])
def test_a_plan_without_usable_phases_is_not_cut(phases) -> None:
    assert plan_slices({"phases": phases}, SplitPolicy(True, 400, 25)) is None


# ── the diff check ───────────────────────────────────────────────────────────


def _measured(monkeypatch):
    seen: list[dict] = []

    def check(metadata, worktree, base):
        seen.append(metadata)
        return SimpleNamespace(to_metadata=lambda: {"lines": 900})

    monkeypatch.setattr(diff_check, "check_diff", check)
    return seen


def test_a_card_that_cannot_be_read_is_checked_from_nothing(tmp_path, monkeypatch):
    seen = _measured(monkeypatch)
    card = tmp_path / "001-x"
    card.mkdir()
    (card / diff_check.METADATA_FILE).write_text("{ broken", encoding="utf-8")
    gone = tmp_path / "gone" / "001-x"

    result = diff_check.record_diff_check([card, gone, None], tmp_path, "main")

    assert result is not None and seen == [{}]
    assert _json(card / diff_check.METADATA_FILE) == {"splitCheck": {"lines": 900}}
    assert not gone.parent.exists()


def test_a_check_that_cannot_write_leaves_the_card_alone(tmp_path, monkeypatch):
    _measured(monkeypatch)

    def refuse(path, data):
        raise OSError("read-only file system")

    monkeypatch.setattr(diff_check, "_write", refuse)
    card = tmp_path / "001-x"
    card.mkdir()
    assert diff_check.record_diff_check([card], tmp_path, "main") is None


# ── the part group ───────────────────────────────────────────────────────────


def test_a_part_group_skips_damaged_or_foreign_sibling_records(tmp_path) -> None:
    def write(name: str, data) -> None:
        folder = tmp_path / name
        folder.mkdir()
        text = data if isinstance(data, str) else json.dumps(data)
        (folder / "task_metadata.json").write_text(text, encoding="utf-8")

    write("012-x", {"splitGroup": {"children": ["012-x-part1", "012-x-part2"]}})
    write("012-x-part1", {"splitGroup": {"parent": "012-x", "index": 1, "total": 2}})
    write("012-x-part2", "{ broken")

    group = part_group(tmp_path / "012-x-part1")

    assert group is not None
    assert [s.index for s in group.siblings] == [1]
