"""The stack autopilot merges opted-in pull requests in stack order (scripts/stack_autopilot.py).

Pure rules first (order, checks, labels), then the git part on throw-away
repositories: a child whose parent was squash-merged must merge develop
without replaying the parent's conflicts, and a real conflict must stop the
pull request instead of pushing markers.
"""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location(
    "stack_autopilot", ROOT / "scripts" / "stack_autopilot.py"
)
sa = importlib.util.module_from_spec(_spec)
sys.modules["stack_autopilot"] = sa
_spec.loader.exec_module(sa)

WORKFLOW = ROOT / ".github" / "workflows" / "stack-autopilot.yml"


def _pr(
    number,
    head=None,
    base="develop",
    body="",
    labels=(),
    auto=None,
    draft=False,
    fork=False,
):
    return sa.PullRequest(
        number=number,
        head_ref=head or f"feature/{number}",
        head_sha=f"{number:040d}",
        base_ref=base,
        body=body,
        draft=draft,
        labels=set(labels),
        auto_merge_method=auto,
        from_fork=fork,
    )


# -- opt-in and method -------------------------------------------------------


def test_opt_in_is_auto_merge_or_the_label():
    assert _pr(1, auto="squash").opted_in
    assert _pr(2, labels=["autopilot"]).opted_in
    assert not _pr(3).opted_in


def test_every_pull_request_towards_develop_is_enrolled_by_default():
    assert _pr(1).enrolled("develop", set())
    # A stack: built on another open pull request's branch.
    assert _pr(2, base="feature/1").enrolled("develop", {"feature/1"})


def test_main_and_unknown_bases_are_never_enrolled_by_default():
    assert not _pr(1, base="main").enrolled("develop", set())
    assert not _pr(2, base="release/1.6").enrolled("develop", {"feature/9"})


def test_drafts_forks_and_the_opt_out_label_stay_out():
    assert not _pr(1, draft=True).enrolled("develop", set())
    assert not _pr(2, fork=True).enrolled("develop", set())
    assert not _pr(3, fork=True, labels=["autopilot"]).enrolled("develop", set())
    assert not _pr(4, labels=["autopilot/off"]).enrolled("develop", set())
    assert not _pr(5, labels=["autopilot", "autopilot/off"]).enrolled("develop", set())


def test_method_label_wins_then_auto_merge_then_squash():
    assert _pr(1, labels=["autopilot:merge"], auto="squash").method == "merge"
    assert _pr(2, auto="rebase").method == "rebase"
    assert _pr(3, labels=["autopilot"]).method == "squash"
    assert _pr(4, labels=["autopilot:bogus"]).method == "squash"


def test_from_api_reads_auto_merge_and_labels():
    raw = {
        "number": 7,
        "head": {"ref": "feature/x", "sha": "a" * 40},
        "base": {"ref": "develop"},
        "body": None,
        "labels": [{"name": "autopilot"}],
        "auto_merge": {"merge_method": "merge"},
    }
    pr = sa.from_api(raw)
    assert (pr.number, pr.body, pr.auto_merge_method) == (7, "", "merge")
    assert pr.labels == {"autopilot"}
    assert sa.from_api({**raw, "auto_merge": None}).auto_merge_method is None


def test_from_api_reads_a_fork():
    repo = {"full_name": "krovomi/WorkPilot-AI"}
    raw = {
        "number": 8,
        "head": {"ref": "feature/y", "sha": "b" * 40, "repo": repo},
        "base": {"ref": "develop", "repo": {"full_name": "krovomi/workpilot-ai"}},
    }
    assert not sa.from_api(raw).from_fork
    forked = {**raw, "head": {**raw["head"], "repo": {"full_name": "someone/fork"}}}
    assert sa.from_api(forked).from_fork
    # A deleted fork has no head repository: outside code all the same.
    gone = {**raw, "head": {**raw["head"], "repo": None}}
    assert sa.from_api(gone).from_fork


def test_open_prs_keeps_the_enrolled_ones_only():
    def raw(number, base="develop", head=None, user="krovomi", draft=False):
        repo = {"full_name": "krovomi/WorkPilot-AI"}
        return {
            "number": number,
            "head": {"ref": head or f"feature/{number}", "sha": "c" * 40, "repo": repo},
            "base": {"ref": base, "repo": repo},
            "user": {"login": user},
            "draft": draft,
            "labels": [],
        }

    class FakeGitHub:
        repo = "krovomi/WorkPilot-AI"

        def pages(self, path, key=None):
            return [
                raw(1),
                raw(2, base="feature/1"),
                raw(3, base="main", head="develop"),
                raw(4, user="dependabot[bot]"),
                raw(5, draft=True),
            ]

    pilot = sa.Autopilot(FakeGitHub(), "develop", can_push=False, claude=False)
    assert [pr.number for pr in pilot.open_prs()] == [1, 2, 4]


# -- order -------------------------------------------------------------------


@pytest.mark.parametrize(
    "body, expected",
    [
        ("It is built on #774 (lot 2), itself on #771 (lot 1).", {774, 771}),
        ("Merge order: #771, #774, then this one.", {771, 774}),
        ("Merge order: #771 #774 #775 #776", {771, 774}),
        ("Stacked on #12. Depends on #9.", {12, 9}),
        (
            "Basée sur #40 ; dépend de la PR #41. Ordre de fusion : #39, #40",
            {39, 40, 41},
        ),
        ("Fixes #775 and mentions #3.", set()),
    ],
)
def test_hinted_parents(body, expected):
    assert sa.hinted_parents(775, body) == expected


def test_order_from_base_branch_hint_and_shared_commits():
    a = _pr(10, head="feature/a")
    b = _pr(11, head="feature/b", base="feature/a")  # real GitHub stack
    c = _pr(12, body="built on #11")
    d = _pr(13)
    e = _pr(14)
    deps = sa.dependencies(
        [a, b, c, d, e], {frozenset((13, 14)): 14, frozenset((10, 13)): None}
    )
    assert deps == {10: set(), 11: {10}, 12: {11}, 13: {10, 14}, 14: set()}
    assert [p.number for p in sa.fronts([a, b, c, d, e], deps, "develop")] == [10, 14]


def test_contradicting_hints_fall_back_to_number_order():
    a = _pr(20, body="built on #21")
    b = _pr(21, body="built on #20")
    deps = sa.dependencies([a, b], {})
    assert deps == {20: set(), 21: {20}}


def test_a_closed_parent_does_not_hold_the_child():
    child = _pr(30, body="built on #29")  # #29 is merged: not in the open list
    assert sa.dependencies([child], {}) == {30: set()}


# -- checks ------------------------------------------------------------------


def _run(name, status="completed", conclusion="success"):
    return {"name": name, "status": status, "conclusion": conclusion}


def test_green_needs_every_check_completed_and_passing():
    runs = [_run("CI Complete"), _run("Analyze (python)", conclusion="skipped")]
    assert sa.checks_verdict(runs, [], 600) == "green"
    assert (
        sa.checks_verdict(runs + [_run("e2e", "in_progress", None)], [], 600)
        == "pending"
    )
    assert (
        sa.checks_verdict(runs + [_run("e2e", conclusion="failure")], [], 600) == "red"
    )
    assert (
        sa.checks_verdict(runs + [_run("e2e", conclusion="cancelled")], [], 600)
        == "red"
    )


def test_only_the_newest_run_of_a_check_counts():
    old = {**_run("e2e", conclusion="failure"), "id": 1}
    new = {**_run("e2e"), "id": 2}
    assert sa.checks_verdict([new, old], [], 600) == "green"
    assert sa.checks_verdict([{**old, "id": 3}, new], [], 600) == "red"


def test_own_check_is_never_waited_for():
    assert (
        sa.checks_verdict(
            [_run("Stack autopilot", "in_progress", None), _run("CI")], [], 9
        )
        == "green"
    )


def test_statuses_count_by_their_latest_state():
    statuses = [
        {"context": "ext", "state": "failure", "updated_at": "2026-11-08T09:00:00Z"},
        {"context": "ext", "state": "success", "updated_at": "2026-11-08T09:05:00Z"},
    ]
    assert sa.checks_verdict([], statuses, 9) == "green"
    assert sa.checks_verdict([], statuses[:1], 9) == "red"


def test_a_commit_without_checks_is_waited_for_then_trusted():
    assert sa.checks_verdict([], [], 60) == "pending"
    assert sa.checks_verdict([], [], sa.NO_CHECK_GRACE_SECONDS) == "green"


_QUOTA_LOG = (
    "Error creating PR review request: SessionModelError: You have exceeded your "
    "monthly quota (Request ID: 1)\n  errorCode: 'quota_exceeded',\n"
)


def _ai_review(run_id, conclusion="failure"):
    return {**_run("github-advanced-security", conclusion=conclusion), "id": run_id}


def test_only_an_ai_review_the_quota_stopped_is_left_out():
    logs = {7: _QUOTA_LOG, 8: "found 2 alerts", 9: ""}
    runs = [
        _ai_review(7),
        _ai_review(8),  # a real finding stays red
        _ai_review(9),  # an unreadable log stays red
        {**_run("CodeQL", conclusion="failure"), "id": 10},  # not an AI review
        _ai_review(11, conclusion="success"),
    ]
    logs[10] = _QUOTA_LOG
    assert sa.unreviewed_ai_runs(runs, logs.get) == {7}


class _VerdictGitHub:
    repo = "krovomi/WorkPilot-AI"

    def __init__(self, runs, logs):
        self.runs, self.logs, self.read = runs, logs, []

    def pages(self, path, key=None):
        return self.runs if "check-runs" in path else []

    def get(self, path):
        return {"commit": {"committer": {"date": "2026-12-05T00:00:00Z"}}}

    def text(self, path):
        self.read.append(path)
        return self.logs.get(path, "")


def test_the_verdict_does_not_count_a_quota_stopped_ai_review(capsys):
    runs = [_ai_review(7), {**_run("CI Complete"), "id": 1}]
    gh = _VerdictGitHub(
        runs, {"repos/krovomi/WorkPilot-AI/actions/jobs/7/logs": _QUOTA_LOG}
    )
    pilot = sa.Autopilot(gh, "develop", can_push=False, claude=False)
    assert pilot.verdict(_pr(1557)) == "green"
    assert gh.read == ["repos/krovomi/WorkPilot-AI/actions/jobs/7/logs"]
    assert "quota Copilot" in capsys.readouterr().out

    gh.logs = {}  # the same failure with any other log stays red
    assert pilot.verdict(_pr(1557)) == "red"


# -- conflicts and labels ----------------------------------------------------


def test_generated_audit_cards_are_rebuilt_not_resolved():
    generated, others = sa.split_conflicts(
        ["docs/audit/findings/F161.js", "docs/audit/findings/F161.md", "a.ts"]
    )
    assert generated == ["docs/audit/findings/F161.js"]
    assert others == ["docs/audit/findings/F161.md", "a.ts"]


def test_markers_are_line_starts_only():
    assert sa.has_markers("a\n<<<<<<< HEAD\nb\n=======\nc\n>>>>>>> develop\n")
    assert not sa.has_markers("a = '<<<<<<<'  # not a marker\n")


def test_squash_subject_names_its_pull_request():
    assert sa.squash_number("feat(ui): charter on Settings (lot 9) (#782)") == 782
    assert sa.squash_number("Merge pull request #772 from krovomi/fix") is None


def test_conflict_label_clears_after_a_new_commit():
    events = [
        {
            "event": "labeled",
            "label": {"name": "autopilot/conflit"},
            "created_at": "2026-11-08T09:00:00Z",
        }
    ]
    assert sa.label_is_stale(events, "autopilot/conflit", "2026-11-08T09:30:00Z")
    assert not sa.label_is_stale(events, "autopilot/conflit", "2026-11-08T08:00:00Z")
    assert not sa.label_is_stale([], "autopilot/conflit", "2026-11-08T09:30:00Z")


# -- git: squash-merged parent, real conflict ---------------------------------


def _git(cwd: Path, *args: str) -> str:
    return subprocess.run(
        ["git", *args],
        cwd=cwd,
        check=True,
        capture_output=True,
        text=True,
        encoding="utf-8",
    ).stdout.strip()


def _commit(cwd: Path, path: str, text: str, message: str) -> str:
    (cwd / path).write_text(text, encoding="utf-8")
    _git(cwd, "add", path)
    _git(cwd, "commit", "-q", "-m", message)
    return _git(cwd, "rev-parse", "HEAD")


class _OfflineGitHub(sa.GitHub):
    def __init__(self):
        super().__init__("o/r", "", None, dry_run=True)
        self.calls: list[str] = []

    def add_labels(self, number, labels):
        self.calls.append(f"label #{number} {labels}")

    def comment(self, number, body):
        self.calls.append(f"comment #{number}")


@pytest.fixture
def stack(tmp_path, monkeypatch):
    """develop, parent #1 squash-merged into it, child #2 built on the parent."""
    origin = tmp_path / "origin.git"
    work = tmp_path / "work"
    _git(tmp_path, "init", "-q", "--bare", "-b", "develop", str(origin))
    _git(tmp_path, "clone", "-q", str(origin), str(work))
    for key, value in (
        ("user.name", "t"),
        ("user.email", "t@t"),
        ("commit.gpgsign", "false"),
    ):
        _git(work, "config", key, value)
    _commit(work, "list.md", "one\ntwo\nthree\n", "base")
    _git(work, "push", "-q", "origin", "HEAD:develop")
    parent = _commit(work, "list.md", "one\ntwo (parent)\nthree\n", "parent")
    child = _commit(work, "list.md", "one\ntwo (parent, child)\nthree\n", "child")
    _git(
        work,
        "push",
        "-q",
        "origin",
        f"{parent}:refs/pull/1/head",
        f"{child}:refs/pull/2/head",
    )
    _git(work, "push", "-q", "origin", f"{child}:refs/heads/feature/child")
    # develop: an unrelated commit, then the parent squashed by GitHub.
    _git(work, "checkout", "-q", "-B", "develop", "origin/develop")
    _commit(work, "other.md", "x\n", "unrelated (#5)")
    _commit(work, "list.md", "one\ntwo (parent)\nthree\n", "parent (#1)")
    _git(work, "push", "-q", "origin", "develop")
    monkeypatch.setattr(sa, "ROOT", work)
    gh = _OfflineGitHub()
    pilot = sa.Autopilot(gh, "develop", can_push=True, claude=False)
    pr = _pr(2, head="feature/child", body="built on #1")
    pr.head_sha = child
    pilot.fetch([pr])
    return work, pilot, pr, gh


def test_child_of_a_squashed_parent_merges_develop_without_conflict(stack):
    work, pilot, pr, gh = stack
    found = pilot.squashed_parents(pr.head_sha)
    assert [n for n, *_ in found] == [1]
    assert pilot.sync(pr)
    assert (work / "list.md").read_text(
        encoding="utf-8"
    ) == "one\ntwo (parent, child)\nthree\n"
    assert (work / "other.md").is_file()
    assert _git(work, "merge-base", "--is-ancestor", "origin/develop", "HEAD") == ""
    assert gh.calls == []


def test_a_real_conflict_blocks_and_leaves_no_marker(stack):
    work, pilot, pr, gh = stack
    _git(work, "checkout", "-q", "develop")
    _commit(work, "list.md", "one\ntwo (someone else)\nthree\n", "rewrite (#6)")
    _git(work, "push", "-q", "origin", "develop")
    pilot.fetch([pr])
    assert not pilot.sync(pr)
    assert gh.calls == ["label #2 ['autopilot/conflit']", "comment #2"]
    assert _git(work, "status", "--porcelain") == ""
    assert not sa.has_markers((work / "list.md").read_text(encoding="utf-8"))


def test_without_a_pat_nothing_is_pushed(stack):
    _, pilot, pr, _ = stack
    pilot.can_push = False
    assert not pilot.sync(pr)


# -- workflow ----------------------------------------------------------------


def test_workflow_runs_develops_script_with_the_pat_and_one_run_at_a_time():
    yaml = pytest.importorskip("yaml")
    data = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))
    triggers = data.get("on", data.get(True))
    assert {
        "push",
        "workflow_run",
        "schedule",
        "workflow_dispatch",
        "pull_request",
    } <= set(triggers)
    assert "pull_request_target" not in triggers
    assert data["concurrency"]["cancel-in-progress"] is False
    job = data["jobs"]["stack-autopilot"]
    assert job["name"] in sa.OWN_CHECKS
    checkout = job["steps"][0]
    assert checkout["with"]["ref"] == "develop"
    assert "secrets.PAT_TOKEN" in checkout["with"]["token"]
    run_env = job["steps"][-1]["env"]
    assert {"PAT_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "GITHUB_TOKEN"} <= set(run_env)


def test_workflow_waits_for_the_workflows_that_exist():
    yaml = pytest.importorskip("yaml")
    names = set()
    for path in (ROOT / ".github" / "workflows").glob("*.yml"):
        names.add(yaml.safe_load(path.read_text(encoding="utf-8")).get("name"))
    data = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))
    waited = data.get("on", data.get(True))["workflow_run"]["workflows"]
    assert set(waited) <= names, set(waited) - names


# -- approval tiers ----------------------------------------------------------


@pytest.mark.parametrize(
    ("value", "mode"),
    [("", "observe"), ("enforce", "enforce"), (" OFF ", "off"), ("yes", "observe")],
)
def test_tiers_mode_never_enforces_by_mistake(value, mode):
    assert sa.tiers_mode({"WORKPILOT_APPROVALS": value}) == mode
    assert sa.tiers_mode({}) == "observe"


def test_tier_labels_and_the_labels_the_tier_reads():
    labels = {"niveau:N1", "niveau:N3", "autopilot", "autopilot:squash", "semver:major"}
    assert sa.stale_tier_labels(labels, "N3") == ["niveau:N1"]
    own = labels | {"approuvé", "autopilot/à-valider", "autopilot/rouge"}
    assert sa.runner_labels(own) == ["semver:major"]


def test_read_decision_keeps_a_decision_only():
    good = json.dumps({"decision": {"tier": "N2", "action": "human"}})
    assert sa.read_decision("noise\n" + good)["tier"] == "N2"
    for bad in ("", "not json", '{"error": "x"}', '{"decision": {"tier": "N9"}}'):
        assert sa.read_decision(bad) is None


def _approved(login="krovomi", at="2026-11-27T10:00:00Z", kind="User"):
    return {
        "event": "labeled",
        "label": {"name": "approuvé"},
        "created_at": at,
        "actor": {"login": login, "type": kind},
    }


def _commit_by(name, date):
    return {"commit": {"author": {"name": name}, "committer": {"date": date}}}


def test_an_approval_needs_a_person_with_write_access():
    writer = {"krovomi": "admin", "guest": "read"}.get
    assert sa.approval_holds([_approved()], [], writer) == (True, "krovomi")
    assert not sa.approval_holds([], [], writer)[0]
    assert not sa.approval_holds([_approved("guest")], [], writer)[0]
    assert not sa.approval_holds([_approved("github-actions[bot]")], [], writer)[0]
    assert not sa.approval_holds([_approved(kind="Bot")], [], writer)[0]


def test_a_new_commit_asks_again_but_the_autopilots_own_do_not():
    writer = {"krovomi": "write"}.get
    before = _commit_by("Leub", "2026-11-27T09:00:00Z")
    sync = _commit_by(sa.AUTOPILOT_NAME, "2026-11-27T11:00:00Z")
    after = _commit_by("Leub", "2026-11-27T11:00:00Z")
    assert sa.approval_holds([_approved()], [before, sync], writer)[0]
    holds, why = sa.approval_holds([_approved()], [before, after], writer)
    assert not holds and "commit" in why
    # The last putting of the label is the one that counts.
    again = _approved(at="2026-11-27T12:00:00Z")
    assert sa.approval_holds([_approved(), again], [after], writer)[0]


class _RecordingGitHub(sa.GitHub):
    def __init__(self, events=(), commits=(), permission="admin"):
        super().__init__("o/r", "", None, dry_run=True)
        self.calls: list[str] = []
        self.events, self.commits, self.permission = (
            list(events),
            list(commits),
            permission,
        )

    def add_labels(self, number, labels):
        self.calls.append(f"label #{number} {labels}")

    def remove_label(self, number, label):
        self.calls.append(f"unlabel #{number} {label}")

    def comment(self, number, body):
        self.calls.append(f"comment #{number}")

    def pages(self, path, key=None):
        return self.events if "/events" in path else self.commits

    def get(self, path):
        return {"permission": self.permission}


def _pilot(monkeypatch, mode, decision, gh=None):
    monkeypatch.setenv("WORKPILOT_APPROVALS", mode)
    gh = gh or _RecordingGitHub()
    pilot = sa.Autopilot(gh, "develop", can_push=True, claude=False)
    asked = []

    def fake(pr):
        asked.append(pr.number)
        return decision

    monkeypatch.setattr(pilot, "tier_decision", fake)
    return pilot, gh, asked


def _decision(tier, action, mode):
    return {
        "tier": tier,
        "action": action,
        "mode": mode,
        "reasons": [{"code": "sensitive_paths", "tier": tier, "detail": "auth"}],
    }


def test_off_merges_as_before_without_reading_a_tier(monkeypatch):
    pilot, gh, asked = _pilot(monkeypatch, "off", None)
    assert pilot.tier_allows(_pr(1))
    assert asked == [] and gh.calls == []


def test_observe_labels_the_tier_and_merges_as_before(monkeypatch):
    decision = _decision("N3", "human", "observe")
    pilot, gh, _ = _pilot(monkeypatch, "observe", decision)
    pr = _pr(1, labels=["niveau:N1"])
    assert pilot.tier_allows(pr)
    assert gh.calls == ["unlabel #1 niveau:N1", "label #1 ['niveau:N3']"]
    # An unreadable tier never stops a merge in observe.
    pilot, gh, _ = _pilot(monkeypatch, "observe", None)
    assert pilot.tier_allows(_pr(2))


def test_the_policy_file_can_keep_enforce_in_observe(monkeypatch):
    pilot, _, _ = _pilot(monkeypatch, "enforce", _decision("N3", "human", "observe"))
    assert pilot.tier_allows(_pr(1))


def test_enforce_merges_n0_and_n1_and_fails_closed(monkeypatch):
    pilot, _, _ = _pilot(monkeypatch, "enforce", _decision("N1", "merge", "enforce"))
    assert pilot.tier_allows(_pr(1, labels=["autopilot/à-valider"]))
    pilot, gh, _ = _pilot(monkeypatch, "enforce", None)
    assert not pilot.tier_allows(_pr(2))
    assert gh.calls == []


def test_enforce_holds_n2_and_n3_until_a_person_approves(monkeypatch):
    decision = _decision("N3", "human", "enforce")
    pilot, gh, _ = _pilot(monkeypatch, "enforce", decision)
    pr = _pr(1)
    assert not pilot.tier_allows(pr)
    assert not pilot.tier_allows(pr)  # the second run does not comment again
    assert gh.calls == [
        "label #1 ['niveau:N3']",
        "label #1 ['autopilot/à-valider']",
        "comment #1",
    ]
    approved = _RecordingGitHub(events=[_approved()])
    pilot, gh, _ = _pilot(monkeypatch, "enforce", decision, approved)
    pr = _pr(1, labels=["niveau:N3", "autopilot/à-valider", "approuvé"])
    assert pilot.tier_allows(pr)
    assert gh.calls == ["unlabel #1 autopilot/à-valider"]


def test_a_stale_approval_is_taken_off_and_asked_again(monkeypatch):
    late = _commit_by("Leub", "2026-11-27T11:00:00Z")
    stale = _RecordingGitHub(events=[_approved()], commits=[late])
    decision = _decision("N2", "human", "enforce")
    pilot, gh, _ = _pilot(monkeypatch, "enforce", decision, stale)
    pr = _pr(1, labels=["niveau:N2", "autopilot/à-valider", "approuvé"])
    assert not pilot.tier_allows(pr)
    assert gh.calls == [
        "unlabel #1 approuvé",
        "unlabel #1 autopilot/à-valider",
        "label #1 ['autopilot/à-valider']",
        "comment #1",
    ]


def test_a_label_with_a_slash_or_an_accent_is_removed_by_its_encoded_name():
    gh = sa.GitHub("o/r", "", None, dry_run=True)
    seen = []
    gh.write = lambda method, path, fields=None: seen.append(path)
    gh.remove_label(3, "autopilot/à-valider")
    assert seen == ["repos/o/r/issues/3/labels/autopilot%2F%C3%A0-valider"]


def test_the_tier_is_read_by_the_real_engine(stack, monkeypatch):
    _, pilot, pr, _ = stack
    monkeypatch.setattr(
        sa,
        "APPROVALS_RUNNER",
        ROOT / "apps" / "backend" / "runners" / "approvals_runner.py",
    )
    monkeypatch.setenv("WORKPILOT_APPROVALS", "enforce")
    decision = pilot.tier_decision(pr)
    assert decision is not None
    assert (decision["tier"], decision["action"], decision["mode"]) == (
        "N0",
        "merge",
        "enforce",
    )
    assert decision["facts"]["base"] == "develop"


def test_workflow_lets_an_approval_start_a_run_and_passes_the_setting():
    yaml = pytest.importorskip("yaml")
    data = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))
    job = data["jobs"]["stack-autopilot"]
    assert "github.event.label.name == 'approuvé'" in job["if"]
    assert "'autopilot/à-valider'" not in job["if"]
    run_env = job["steps"][-1]["env"]
    assert run_env["WORKPILOT_APPROVALS"] == "${{ vars.APPROVAL_TIERS || 'observe' }}"
    installs = [s.get("run", "") for s in job["steps"]]
    assert any("PyYAML==" in run for run in installs)


def test_this_repository_has_no_cross_review_step():
    yaml = pytest.importorskip("yaml")
    data = yaml.safe_load((ROOT / "workpilot.policy.yaml").read_text(encoding="utf-8"))
    assert data["approvals"] == {"require_review": False}


# -- the conflict resolver's environment --------------------------------------


def test_the_resolver_gets_the_models_credential_and_no_github_token(
    monkeypatch, tmp_path
):
    seen: list[dict] = []

    def fake_run(cmd, **kwargs):
        seen.append(kwargs.get("env"))
        return subprocess.CompletedProcess(cmd, 0)

    for name in ("PAT_TOKEN", "GITHUB_TOKEN", "GH_TOKEN", "WIKI_PUSH_TOKEN"):
        monkeypatch.setenv(name, "sk-test-0000")  # pragma: allowlist secret
    monkeypatch.setenv(
        "CLAUDE_CODE_OAUTH_TOKEN", "sk-test-0000"
    )  # pragma: allowlist secret
    monkeypatch.setenv("STACK_AUTOPILOT_MODEL", "")
    monkeypatch.setenv("WORKPILOT_PROBE", "kept")
    monkeypatch.setattr(sa.subprocess, "run", fake_run)
    monkeypatch.setattr(sa, "ROOT", tmp_path)
    pilot = sa.Autopilot(object(), "develop", can_push=True, claude=True)

    assert pilot.resolve_with_claude(_pr(7), "develop", ["a.txt"])

    env = seen[0]
    assert env is not None
    assert {"PAT_TOKEN", "GITHUB_TOKEN", "GH_TOKEN", "WIKI_PUSH_TOKEN"}.isdisjoint(env)
    assert env["CLAUDE_CODE_OAUTH_TOKEN"] and env["WORKPILOT_PROBE"] == "kept"


def test_resolver_env_keeps_the_job_but_its_credentials():
    env = sa.resolver_env(
        {
            "PATH": "/usr/bin",
            "ANTHROPIC_API_KEY": "x",
            "DB_PASSWORD": "x",
            "GITHUB_REPOSITORY": "o/r",
        }
    )
    assert env == {
        "PATH": "/usr/bin",
        "ANTHROPIC_API_KEY": "x",
        "GITHUB_REPOSITORY": "o/r",
    }


def test_a_job_log_that_cannot_be_read_is_empty(monkeypatch):
    calls = []

    def fake_run(cmd, *, check=True, env=None):
        calls.append(cmd)
        if cmd[-1].endswith("/2/logs"):
            raise RuntimeError("gh api… failed: HTTP 410")
        return "log text"

    monkeypatch.setattr(sa, "_run", fake_run)
    gh = sa.GitHub("krovomi/WorkPilot-AI", "read", "write", dry_run=True)
    assert gh.text("repos/x/actions/jobs/1/logs") == "log text"
    assert gh.text("repos/x/actions/jobs/2/logs") == ""
    assert calls[0] == ["gh", "api", "repos/x/actions/jobs/1/logs"]
