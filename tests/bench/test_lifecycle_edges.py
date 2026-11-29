"""The bench run's edges: requests it refuses, cases it sets aside, copies it removes."""

from __future__ import annotations

import json
import os
import stat
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest
from bench import judge as judging
from bench import lifecycle, repo
from bench.layout import BenchError, new_run_id
from bench.lifecycle import (
    Engine,
    calibrate,
    copy_spec,
    discard,
    discover_case,
    judge_build,
    parse_commits,
    parse_engines,
    parse_specs,
    prepare,
    remove_tree,
)

ENGINE_A = {"provider": "anthropic", "model": "claude-sonnet-4-6", "effort": "high"}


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
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
    ).stdout.strip()


def _write(root: Path, rel: str, text: str) -> Path:
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


@pytest.fixture
def project(tmp_path, monkeypatch) -> Path:
    monkeypatch.setenv("WORKPILOT_DATA_DIR", str(tmp_path / "data"))
    root = tmp_path / "proj"
    root.mkdir()
    _git(root, "init", "-q", "-b", "main")
    _write(root, ".gitignore", ".workpilot/\n")
    _write(root, "tests/test_a.py", "def test_a():\n    pass\n")
    _git(root, "add", "-A")
    _git(root, "commit", "-q", "-m", "root")
    _write(root, ".workpilot/specs/001-x/spec.md", "# 001-x\n")
    return root


def _ready_case(project: Path) -> dict:
    sha = _git(project, "rev-parse", "HEAD")
    return {
        "caseId": "001-x",
        "status": "ready",
        "target": sha,
        "base": sha,
        "tests": ["tests/test_a.py"],
        "deletedTests": [],
        "runnable": ["tests/test_a.py"],
        "suites": [],
        "f2p": ["tests/test_a.py::test_a"],
        "p2p": [],
    }


class TestRequests:
    @pytest.mark.parametrize(
        "item, message",
        [
            ("engine", "must be an object"),
            ({**ENGINE_A, "model": "  "}, "no valid model"),
            ({**ENGINE_A, "model": "a\x01b"}, "no valid model"),
            ({**ENGINE_A, "effort": 5}, "no valid effort"),
        ],
    )
    def test_an_engine_that_cannot_be_built_is_refused(self, item, message):
        with pytest.raises(BenchError, match=message):
            parse_engines([item])

    def test_commits_that_do_not_map_cards_are_refused(self):
        with pytest.raises(BenchError, match="must map a card"):
            parse_commits(["abc1234"])
        with pytest.raises(BenchError, match="invalid card id"):
            parse_commits({"../x": "abc1234"})

    def test_a_card_named_twice_is_one_case(self):
        assert parse_specs(["001-x", "001-x", "002-y"]) == ["001-x", "002-y"]


class TestDiscovery:
    def test_a_root_commit_has_no_base(self, project):
        case = discover_case(project, "001-x", _git(project, "rev-parse", "HEAD"))
        assert case["status"] == "refused" and case["reasonCode"] == "no-parent"


class TestPrepare:
    def test_a_judge_that_fails_excludes_the_case(self, project, tmp_path, monkeypatch):
        def refuse(*args, **kwargs):
            raise BenchError("no copy")

        monkeypatch.setattr(repo, "isolated_copy", refuse)
        case = {"caseId": "001-x", "target": "abc1234", "runnable": []}
        calibrate(project, case, tmp_path / "work")
        assert case["status"] == "excluded"
        assert case["reasonCode"] == "judge-error" and case["reason"] == "no copy"

    def test_a_card_without_spec_md_gives_no_copy(self, project, tmp_path):
        (project / ".workpilot" / "specs" / "001-x" / "spec.md").unlink()
        _write(project, ".workpilot/specs/001-x/requirements.json", "{}")
        with pytest.raises(BenchError, match="has no spec.md"):
            copy_spec(
                project,
                {"caseId": "001-x"},
                Engine("anthropic", "m", "high"),
                tmp_path / "copy",
                {},
            )

    def test_a_run_is_prepared_once(self, project):
        run_id = new_run_id()
        engines = parse_engines([ENGINE_A])
        manifest = prepare(project, ["002-none"], engines, {}, run_id)
        assert manifest["cases"][0]["reasonCode"] == "no-card"
        assert manifest["builds"] == [] and manifest["phase"] == "done"
        with pytest.raises(BenchError, match="already exists"):
            prepare(project, ["002-none"], engines, {}, run_id)
        # Discarding a run that is done keeps it done.
        assert discard(project, run_id)["phase"] == "done"

    def test_a_copy_that_holds_the_answer_is_skipped_and_removed(
        self, project, monkeypatch
    ):
        monkeypatch.setattr(lifecycle, "discover", lambda *args: [_ready_case(project)])
        monkeypatch.setattr(
            repo,
            "isolated_copy",
            lambda project_dir, commit, dest, depth: dest.mkdir(parents=True),
        )
        monkeypatch.setattr(repo, "contains", lambda copy_dir, commit: True)
        manifest = prepare(project, ["001-x"], parse_engines([ENGINE_A]), {})
        (build,) = manifest["builds"]
        assert build["state"] == "skipped" and build["reasonCode"] == "copy-failed"
        assert "holds the target commit" in build["reason"]
        assert not Path(build["copy"]).exists()
        assert manifest["phase"] == "done"


class TestJudge:
    def test_requests_the_judge_cannot_place(self, project, monkeypatch):
        with pytest.raises(BenchError, match="invalid outcome"):
            judge_build(project, new_run_id(), "b1", "finished")
        with pytest.raises(BenchError, match="no such run"):
            judge_build(project, new_run_id(), "b1", "ended")
        monkeypatch.setattr(lifecycle, "discover", lambda *args: [_ready_case(project)])
        monkeypatch.setattr(repo, "contains", lambda copy_dir, commit: True)
        run_id = prepare(project, ["001-x"], parse_engines([ENGINE_A]), {})["runId"]
        with pytest.raises(BenchError, match="invalid build id"):
            judge_build(project, run_id, "build-1", "ended")
        with pytest.raises(BenchError, match="no such build"):
            judge_build(project, run_id, "b9", "ended")

    def test_the_cost_sums_the_cards_valid_usages(self, tmp_path):
        assert lifecycle._cost(tmp_path, "001-x") is None
        _write(
            tmp_path,
            ".workpilot/cost_data.json",
            json.dumps(
                {
                    "usages": [
                        "row",
                        {"spec_id": "other", "cost": 9},
                        {"spec_id": "001-x", "cost": -1},
                        {"spec_id": "001-x", "cost": "1"},
                        {"spec_id": "001-x", "cost": 1.5},
                        {"spec_id": "001-x", "cost": 2},
                    ]
                }
            ),
        )
        assert lifecycle._cost(tmp_path, "001-x") == 3.5
        assert lifecycle._cost(tmp_path, "002-y") is None

    def test_a_copy_that_is_gone_is_not_judged(self, project, tmp_path):
        build = {"id": "b1", "state": "pending"}
        lifecycle._judge(
            project, new_run_id(), _ready_case(project), build, tmp_path / "gone"
        )
        assert build["state"] == "skipped" and build["reasonCode"] == "judge-error"
        assert "the copy is gone" in build["reason"]

    def test_runner_errors_are_kept_beside_the_verdict(
        self, project, tmp_path, monkeypatch
    ):
        copy = tmp_path / "copy"
        copy.mkdir()
        monkeypatch.setattr(repo, "contains", lambda copy_dir, commit: False)
        monkeypatch.setattr(repo, "reset_agent_tests", lambda *args: [])
        monkeypatch.setattr(repo, "overlay_tests", lambda *args: None)
        monkeypatch.setattr(
            judging,
            "run_suites",
            lambda *args: SimpleNamespace(
                results={"tests/test_a.py::test_a": "pass"}, errors=["pytest: 1 error"]
            ),
        )
        build = {"id": "b1", "state": "pending"}
        lifecycle._judge(project, new_run_id(), _ready_case(project), build, copy)
        assert build["state"] == "judged" and build["resolved"] is True
        assert build["judgeErrors"] == ["pytest: 1 error"]


class TestRemoval:
    def test_a_read_only_file_is_made_writable_then_removed(self, tmp_path):
        path = _write(tmp_path, "obj", "x")
        os.chmod(path, stat.S_IREAD)
        lifecycle._make_writable(os.remove, str(path), None)
        assert not path.exists()

    def test_a_link_is_removed_without_its_target(self, tmp_path):
        target = tmp_path / "target"
        _write(target, "kept.txt", "x")
        link = tmp_path / "link"
        try:
            link.symlink_to(target, target_is_directory=True)
        except (OSError, NotImplementedError):
            # No links on this system: the folder itself goes.
            remove_tree(target)
            assert not target.exists()
            return
        remove_tree(link)
        assert not link.exists() and (target / "kept.txt").is_file()

    def test_python_without_onexc_uses_onerror(self, tmp_path, monkeypatch):
        folder = tmp_path / "tree"
        _write(folder, "a.txt", "x")
        calls = []

        def rmtree(path, **kwargs):
            if "onexc" in kwargs:
                raise TypeError("unexpected keyword argument 'onexc'")
            calls.append(kwargs)

        monkeypatch.setattr(lifecycle.shutil, "rmtree", rmtree)
        remove_tree(folder)
        assert calls == [{"onerror": lifecycle._make_writable}]
