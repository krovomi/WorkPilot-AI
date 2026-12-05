"""A follow-up round in the cases `test_loop.py` does not play.

A head with no check yet, a fixer that crashes, a review thread to answer
next to a check red on the base too, a fixer that deletes the plan, a
worktree that is not a checkout or is behind the pull request; then the
follow-up record and the diff guard on damaged input.
"""

from __future__ import annotations

import dataclasses
import json
import os
from pathlib import Path

import pytest
from foundation.platform import is_windows
from pr_followup.guards import check_fix_diff
from pr_followup.loop import FIX_REQUEST, run_round
from pr_followup.model import (
    Check,
    CheckState,
    PRSnapshot,
    ReviewComment,
    ReviewThread,
)
from pr_followup.policy import DecisionKind
from pr_followup.state import (
    STATE_FILENAME,
    FollowupState,
    load_state,
    save_state,
)

from tests.pr_followup.test_loop import (
    URL,
    FakeForge,
    Pusher,
    _commit_fix,
    _failing,
    _git,
    _repo,
)


async def test_a_head_with_no_check_yet_is_counted_while_it_waits(tmp_path):
    repo, spec, head = _repo(tmp_path)
    result = await run_round(
        spec_dir=spec,
        worktree_dir=repo,
        forge=FakeForge(PRSnapshot(url=URL, head_sha=head)),
        fixer=None,
        pusher=Pusher(),
    )
    assert result.decision.kind == DecisionKind.PENDING
    assert load_state(spec).no_checks_polls == 1


async def test_a_fixer_that_crashes_ends_the_loop_with_why(tmp_path) -> None:
    repo, spec, head = _repo(tmp_path)

    async def crashes(worktree, spec_dir, session):
        raise RuntimeError("the provider refused the session")

    result = await run_round(
        spec_dir=spec,
        worktree_dir=repo,
        forge=FakeForge(_failing(head)),
        fixer=crashes,
        pusher=Pusher(),
    )
    assert (result.action, result.finished) == ("fixer_error", True)
    assert result.detail == "the provider refused the session"
    assert not (spec / FIX_REQUEST).exists()


async def test_a_review_thread_is_answered_and_a_base_red_check_left_alone(
    tmp_path,
) -> None:
    repo, spec, head = _repo(tmp_path)
    thread = ReviewThread(
        "T1",
        "app.py",
        2,
        (ReviewComment("C1", "reviewer", "Return the real total.", "https://r/1"),),
    )
    snap = PRSnapshot(
        url=URL,
        head_sha=head,
        base_branch="main",
        checks=(Check("lint", CheckState.FAILED), Check("unit", CheckState.PASSED)),
        threads=(thread,),
    )
    seen: dict[str, str] = {}

    async def fixer(worktree, spec_dir, session):
        seen["request"] = (spec_dir / FIX_REQUEST).read_text(encoding="utf-8")
        # The plan is the build's record: a fixer that removes it gets it back.
        (spec_dir / "implementation_plan.json").unlink()
        _commit_fix(worktree)
        return "fixed", "done"

    result = await run_round(
        spec_dir=spec,
        worktree_dir=repo,
        forge=FakeForge(snap, base=frozenset({"lint"})),
        fixer=fixer,
        pusher=Pusher(),
    )

    assert result.action == "fixed"
    assert "1. [review] Unresolved review thread — `app.py:2`" in seen["request"]
    assert "reviewer wrote:" in seen["request"]
    assert "Return the real total." in seen["request"]
    assert "Not to fix: `lint` fail on the base branch too" in seen["request"]
    assert load_state(spec).handled_threads == {"T1": "C1"}
    plan = json.loads((spec / "implementation_plan.json").read_text("utf-8"))
    assert plan["qa_signoff"]["status"] == "approved"


async def test_a_worktree_that_is_not_a_checkout_is_not_fixed_on(tmp_path):
    _repo_dir, spec, head = _repo(tmp_path)
    plain = tmp_path / "plain"
    plain.mkdir()
    result = await run_round(
        spec_dir=spec,
        worktree_dir=plain,
        forge=FakeForge(_failing(head)),
        fixer=None,
        pusher=Pusher(),
    )
    assert result.action == "diverged"
    assert result.detail == "the task's worktree is not a git checkout"


async def test_a_worktree_behind_the_pull_request_is_brought_up_first(tmp_path):
    repo, spec, old = _repo(tmp_path)
    _commit_fix(repo)  # someone pushed to the PR branch
    pr_head = _git(repo, "rev-parse", "HEAD")
    _git(repo, "reset", "-q", "--hard", old)  # this worktree has not seen it
    snap = _failing(pr_head)
    snap = dataclasses.replace(snap, head_branch="workpilot/7-x")
    heads: list[str] = []

    async def fixer(worktree, spec_dir, session):
        heads.append(_git(worktree, "rev-parse", "HEAD"))
        return "fixed", "nothing to do"

    result = await run_round(
        spec_dir=spec,
        worktree_dir=repo,
        forge=FakeForge(snap),
        fixer=fixer,
        pusher=Pusher(),
    )
    assert heads == [pr_head]
    assert result.action == "no_change"


def test_a_record_that_is_not_an_object_or_holds_odd_counts_starts_over(tmp_path):
    (tmp_path / STATE_FILENAME).write_text("[]", encoding="utf-8")
    assert load_state(tmp_path) == FollowupState()
    (tmp_path / STATE_FILENAME).write_text(
        json.dumps({"rounds": "three", "no_checks_polls": None}), encoding="utf-8"
    )
    state = load_state(tmp_path)
    assert (state.rounds, state.no_checks_polls) == (0, 0)


@pytest.mark.skipif(is_windows(), reason="symlinks need privileges on Windows")
def test_the_record_is_never_written_through_a_link(tmp_path) -> None:
    target = tmp_path / "elsewhere.json"
    target.write_text("{}", encoding="utf-8")
    os.symlink(target, tmp_path / STATE_FILENAME)
    with pytest.raises(OSError, match="refusing to write through a symlink"):
        save_state(tmp_path, FollowupState())
    assert target.read_text(encoding="utf-8") == "{}"


def test_a_line_of_the_diff_list_without_a_path_is_skipped() -> None:
    assert check_fix_diff("garbage\nM\tapp.py\n", "") == []
