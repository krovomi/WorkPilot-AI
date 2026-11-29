"""Bounty board edges: worktrees that fail, signals that cannot be read, judges that cannot run."""

from __future__ import annotations

import asyncio
import subprocess
import sys
import types
from pathlib import Path
from types import SimpleNamespace

import pytest
from bounty_board import BountyBoard, Contestant, ContestantSpec, signals
from bounty_board import board as board_module
from bounty_board import judge as judge_module
from bounty_board import runner as runner_module
from bounty_board.judge import (
    SpecFitRating,
    _format_candidates,
    _parse_ratings,
    evidence_judge,
    rate_spec_fit,
)
from bounty_board.models import BountyResult
from bounty_board.signals import (
    DiffEvidence,
    Evidence,
    collect_diff,
    collect_runtime,
    discover_test_command,
    run_tests,
)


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
def repo(tmp_path: Path) -> Path:
    root = tmp_path / "repo"
    root.mkdir()
    _git(root, "init", "-q", "-b", "main")
    (root / "README.md").write_text("base\n", encoding="utf-8")
    _git(root, "add", "-A")
    _git(root, "commit", "-qm", "base")
    return root


def _contestant(
    label: str, *, status: str = "completed", provider: str = "anthropic"
) -> Contestant:
    return Contestant(
        id=f"c-{label}", label=label, provider=provider, model="m", status=status
    )


def _patch(text: str) -> Evidence:
    return Evidence(
        diff=DiffEvidence(available=True, files_changed=1, insertions=1, patch=text)
    )


class TestBoard:
    def test_a_worktree_that_cannot_be_made_errors_only_its_contestant(
        self, repo, tmp_path, monkeypatch
    ):
        import core.worktree

        class Manager:
            def __init__(self, project):
                self.project = project

            def create_worktree(self, name):
                if name.endswith("-B"):
                    raise RuntimeError("branch taken")
                path = tmp_path / "wt" / name
                path.mkdir(parents=True)
                return SimpleNamespace(
                    path=path, branch=f"workpilot/{name}", base_branch="main"
                )

        monkeypatch.setattr(core.worktree, "WorktreeManager", Manager)
        spec = tmp_path / "spec"
        spec.mkdir()

        async def runner(contestant, prompt, worktree):
            assert prompt == "Spec spec"  # no spec.md: the folder names it
            if contestant.label == "A":
                contestant.status = "completed"

        board = BountyBoard(
            spec,
            repo,
            [
                ContestantSpec(provider="p", model="m"),
                ContestantSpec(provider="q", model="n"),
            ],
            runner=runner,
            run_tests=False,
            use_model_judge=False,
        )
        result = asyncio.run(board.run())
        a, b = result.contestants
        assert a.branch.endswith("-A") and a.base_ref == "main"
        assert b.status == "error" and "branch taken" in b.error
        assert b.worktree_path is None
        assert any(
            "Contestant B: worktree creation failed" in w for w in result.warnings
        )

    def test_without_the_worktree_manager_the_project_tree_is_shared(
        self, repo, tmp_path, monkeypatch
    ):
        monkeypatch.setitem(sys.modules, "core.worktree", None)
        contestants = [_contestant("A")]
        warnings: list[str] = []
        board_module._prepare_worktrees(repo, "bounty-1", contestants, warnings)
        assert contestants[0].worktree_path == str(repo)
        assert any("WorktreeManager unavailable" in w for w in warnings)

    def test_a_spec_that_cannot_be_read_is_an_empty_prompt(self, tmp_path):
        (tmp_path / "spec.md").mkdir()
        assert board_module._load_spec_prompt(tmp_path) == ""

    def test_the_report_names_the_winner_without_a_warning_section(self):
        winner, other = _contestant("A"), _contestant("B")
        winner.score, other.score = 80.0, None
        report = board_module._format_judge_report(
            [other, winner], winner.id, {winner.id: "tests pass"}, []
        )
        assert "**A** (anthropic:m) — score: 80.0 🏆" in report
        assert (
            "score: —" in report
            and "Warnings" not in report
            and "No winner" not in report
        )

    def test_a_result_that_cannot_be_saved_is_only_logged(self, tmp_path, caplog):
        (tmp_path / "bounty").write_text("a file", encoding="utf-8")
        result = BountyResult(
            id="b-1", spec_id="s", project_path=str(tmp_path), contestants=[]
        )
        board_module._persist_result(tmp_path, result)
        assert "Could not persist bounty result" in caplog.text


class TestJudge:
    def test_efficiency_counts_the_cost(self):
        contestant = _contestant("A")
        contestant.duration_ms, contestant.cost_usd = 0, 0.02
        criterion = judge_module._efficiency_criterion(contestant, 0, 0.01)
        assert 0 < criterion.value < 1 and criterion.detail == "$0.0200"

    def test_candidates_are_shown_empty_or_cut(self):
        text = _format_candidates([(1, "  "), (2, "x" * 80)], max_chars_each=60)
        assert "this candidate changed nothing" in text
        assert "x" * 60 + "\n… (diff truncated)" in text

    @pytest.mark.parametrize(
        "text",
        [
            "no braces at all",
            "```json\n{broken\n```",
            '```\n["list"]\n```',
            '{"ratings": "none"}',
            '{"ratings": ["x", {"candidate": "one", "score": 1}, {"candidate": 9, "score": 1}]}',
        ],
    )
    def test_answers_without_a_usable_rating(self, text):
        assert _parse_ratings(text, expected=2) == {}

    def test_no_diff_to_rate_asks_no_model(self, tmp_path):
        idle = _contestant("A")
        errored = _contestant("B", status="error")
        evidences = {idle.id: Evidence(), errored.id: _patch("+x")}
        assert (
            asyncio.run(
                rate_spec_fit([idle, errored], evidences, "spec", tmp_path, tmp_path)
            )
            == {}
        )

    def _fake_backend(self, monkeypatch, *, answer: str = "", explode: bool = False):
        class Client:
            async def __aenter__(self):
                return self

            async def __aexit__(self, *exc):
                return False

        def create_agent_client(**kwargs):
            if explode:
                raise RuntimeError("no credentials")
            assert (
                kwargs["agent_type"] == "qa_reviewer"
                and kwargs["use_subagents"] is False
            )
            return Client()

        async def run_agent_session(client, prompt, spec_dir):
            assert "Candidate 1" in prompt and "anthropic" not in prompt
            return "complete", answer, {}

        client_module = types.ModuleType("core.client")
        client_module.create_agent_client = create_agent_client
        session_module = types.ModuleType("agents.session")
        session_module.run_agent_session = run_agent_session
        phase_module = types.ModuleType("phase_config")
        phase_module.get_phase_model = lambda spec_dir, phase, cli_model=None: (
            "judge-model"
        )
        monkeypatch.setitem(sys.modules, "core.client", client_module)
        monkeypatch.setitem(sys.modules, "agents.session", session_module)
        monkeypatch.setitem(sys.modules, "phase_config", phase_module)

    def test_the_judge_rates_each_diff_anonymously(self, tmp_path, monkeypatch):
        self._fake_backend(
            monkeypatch,
            answer='{"ratings": [{"candidate": 1, "score": 1.4, "reason": ""}]}',
        )
        a = _contestant("A")
        ratings = asyncio.run(
            rate_spec_fit([a], {a.id: _patch("+x")}, "spec", tmp_path, tmp_path)
        )
        assert ratings == {a.id: SpecFitRating(value=1.0, detail="rated by judge")}

    @pytest.mark.parametrize(
        ("answer", "explode"), [("not a rating", False), ("", True)]
    )
    def test_a_judge_that_fails_or_answers_nothing_drops_the_criterion(
        self, tmp_path, monkeypatch, answer, explode
    ):
        self._fake_backend(monkeypatch, answer=answer, explode=explode)
        a = _contestant("A")
        assert (
            asyncio.run(
                rate_spec_fit([a], {a.id: _patch("+x")}, "spec", tmp_path, tmp_path)
            )
            == {}
        )

    def test_without_an_agent_client_the_criterion_is_dropped(
        self, tmp_path, monkeypatch
    ):
        monkeypatch.setitem(sys.modules, "core.client", None)
        a = _contestant("A")
        assert (
            asyncio.run(
                rate_spec_fit([a], {a.id: _patch("+x")}, "spec", tmp_path, tmp_path)
            )
            == {}
        )

    def test_the_model_judge_is_asked_when_enabled(self, tmp_path, monkeypatch):
        a = _contestant("A")
        calls = []

        async def rate(*args):
            calls.append(args)
            return {a.id: SpecFitRating(0.9, "fits")}

        monkeypatch.setattr(judge_module, "rate_spec_fit", rate)
        evidences = {a.id: _patch("+x")}
        winner, rationale = asyncio.run(
            evidence_judge([a], evidences, "spec", tmp_path, tmp_path)
        )
        assert calls and winner == a.id and "fits" in rationale[a.id]


class TestSignals:
    def test_a_missing_git_is_an_unavailable_signal(self, tmp_path, monkeypatch):
        def gone(*args, **kwargs):
            raise FileNotFoundError("git")

        monkeypatch.setattr(signals.subprocess, "run", gone)
        result = signals._run_git(["status"], tmp_path)
        assert result.returncode == 127 and "git" in result.stderr

    def test_a_diff_that_cannot_be_measured_says_why(self, repo, tmp_path):
        assert (
            "worktree missing"
            in collect_diff(tmp_path / "gone", "HEAD").unavailable_reason
        )
        evidence = collect_diff(repo, "no-such-ref")
        assert (
            not evidence.available
            and "git diff against no-such-ref failed" in evidence.unavailable_reason
        )

    def test_odd_numstat_rows_are_skipped_and_a_failed_patch_left_empty(
        self, repo, monkeypatch
    ):
        real = signals._run_git

        def git(args, cwd, timeout=60):
            if args[:2] == ["diff", "--numstat"]:
                return subprocess.CompletedProcess(
                    args, 0, "odd\n3\t1\tapp.py\n-\t-\tlogo.png\n", ""
                )
            if args[0] == "diff":
                return subprocess.CompletedProcess(args, 1, "", "too big")
            return real(args, cwd, timeout)

        monkeypatch.setattr(signals, "_run_git", git)
        evidence = collect_diff(repo, "HEAD")
        assert (evidence.files_changed, evidence.insertions, evidence.deletions) == (
            2,
            3,
            1,
        )
        assert evidence.patch == ""

    def test_the_unit_suite_comes_first_then_any_declared_one(
        self, tmp_path, monkeypatch
    ):
        import analysis.ci_discovery as discovery

        answers = iter(
            [
                {"e2e": "  ", "unit": " pytest -q "},
                {"e2e": "", "lint": " ruff check "},
                {"e2e": ""},
            ]
        )
        monkeypatch.setattr(
            discovery, "get_ci_test_commands", lambda project: next(answers)
        )
        assert discover_test_command(tmp_path) == "pytest -q"
        assert discover_test_command(tmp_path) == "ruff check"
        assert discover_test_command(tmp_path) is None

    def test_a_discovery_that_fails_gives_no_command(self, tmp_path, monkeypatch):
        import analysis.ci_discovery as discovery

        def broken(project):
            raise ValueError("bad yaml")

        monkeypatch.setattr(discovery, "get_ci_test_commands", broken)
        assert discover_test_command(tmp_path) is None

    def test_a_suite_that_cannot_start(self, tmp_path, monkeypatch):
        missing = asyncio.run(run_tests(tmp_path / "gone", "pytest"))
        assert missing.status == "error" and missing.output_tail == "worktree missing"

        async def refuse(*args, **kwargs):
            raise OSError("no shell")

        monkeypatch.setattr(signals.asyncio, "create_subprocess_shell", refuse)
        evidence = asyncio.run(run_tests(tmp_path, "pytest"))
        assert evidence.status == "error" and evidence.output_tail == "no shell"

    def test_on_windows_the_suite_process_itself_is_killed(self, monkeypatch):
        killed = []
        monkeypatch.setattr(signals.os, "name", "nt")
        signals._terminate_process_tree(
            SimpleNamespace(pid=1, kill=lambda: killed.append(True))
        )
        assert killed == [True]

    def test_runtime_skipped_without_verify_or_when_turned_off(
        self, tmp_path, monkeypatch
    ):
        import verify.settings

        monkeypatch.setattr(
            verify.settings,
            "load_settings",
            lambda worktree: SimpleNamespace(enabled=False),
        )
        assert (
            asyncio.run(collect_runtime(tmp_path)).reason == "verification turned off"
        )
        monkeypatch.setitem(sys.modules, "verify.loop", None)
        runtime = asyncio.run(collect_runtime(tmp_path))
        assert runtime.status == "skipped" and runtime.reason.startswith("unavailable")

    def test_a_verify_loop_that_fails_is_unknown(self, tmp_path, monkeypatch):
        import verify.git
        import verify.loop
        import verify.settings

        async def broken(*args):
            raise RuntimeError("port in use")

        monkeypatch.setattr(
            verify.settings,
            "load_settings",
            lambda worktree: SimpleNamespace(enabled=True),
        )
        monkeypatch.setattr(verify.git, "changed_files", lambda worktree: [])
        monkeypatch.setattr(verify.loop, "run_verify_loop", broken)
        runtime = asyncio.run(collect_runtime(tmp_path))
        assert (runtime.status, runtime.reason) == ("unknown", "port in use")


class TestRunner:
    def _backend(self, monkeypatch):
        class Client:
            last_usage = {}

            async def __aenter__(self):
                return self

            async def __aexit__(self, *exc):
                return False

        async def session(client, prompt, spec_dir):
            return "complete", "done", {}

        client_module = types.ModuleType("core.client")
        client_module.create_agent_client = lambda **kwargs: Client()
        session_module = types.ModuleType("agents.session")
        session_module.run_agent_session = session
        monkeypatch.setitem(sys.modules, "core.client", client_module)
        monkeypatch.setitem(sys.modules, "agents.session", session_module)

    def test_without_an_agent_client_the_contestant_errors(self, tmp_path, monkeypatch):
        monkeypatch.setitem(sys.modules, "core.client", None)
        contestant = _contestant("A", status="queued")
        asyncio.run(
            runner_module.default_contestant_runner(contestant, "spec", tmp_path)
        )
        assert (
            contestant.status == "error"
            and "Agent client unavailable" in contestant.error
        )
        assert contestant.completed_at is not None

    def test_unreadable_matrix_and_offline_policy_do_not_block_a_round(
        self, tmp_path, monkeypatch
    ):
        import offline_policy
        import skills_registry.providers

        def broken(*args):
            raise ValueError("unreadable")

        monkeypatch.setattr(
            skills_registry.providers, "get_provider_capabilities", broken
        )
        monkeypatch.setattr(offline_policy, "is_local_provider", broken)
        self._backend(monkeypatch)
        contestant = _contestant("A", status="queued")
        asyncio.run(
            runner_module.default_contestant_runner(contestant, "spec", tmp_path)
        )
        assert contestant.status == "completed" and contestant.output == "done"
