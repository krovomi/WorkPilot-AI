"""The doc drift CLI and the staleness history from a subfolder, or when git refuses."""

from __future__ import annotations

import json
import runpy
import subprocess
import sys

import pytest
from doc_drift_detector import __main__ as cli_module
from doc_drift_detector import staleness
from doc_drift_detector.staleness import GitHistory, stale_docs


def _git_answers(
    monkeypatch, module, answers: dict[str, subprocess.CompletedProcess]
) -> None:
    def run_git(args, cwd=None, timeout=60):
        key = next(
            word for word in args if not word.startswith("-") and "=" not in word
        )
        return answers[key]

    monkeypatch.setattr(module, "run_git", run_git)


def _done(stdout: str = "", code: int = 0) -> subprocess.CompletedProcess:
    return subprocess.CompletedProcess([], code, stdout, "")


def test_a_diff_git_refuses_is_no_change_set(tmp_path, monkeypatch):
    _git_answers(
        monkeypatch,
        cli_module,
        {"merge-base": _done("abc\n"), "rev-parse": _done(""), "diff": _done("", 128)},
    )
    assert cli_module._changed(tmp_path, "develop") is None


def test_a_project_in_a_subfolder_reads_its_paths_from_there_in_json(
    tmp_path, monkeypatch, capsys
):
    _git_answers(
        monkeypatch,
        cli_module,
        {
            "merge-base": _done("abc\n"),
            "rev-parse": _done("app/\n"),
            "diff": _done("app/README.md\nother/x.py\n\n"),
        },
    )
    seen = {}

    def scan(root, changed, use_git):
        seen["changed"] = changed
        return {"issues": []}

    monkeypatch.setattr(cli_module, "scan_project", scan)
    assert (
        cli_module.main(
            ["check", "--project", str(tmp_path), "--target", "develop", "--json"]
        )
        == 0
    )
    assert seen["changed"] == {"README.md", "other/x.py"}
    assert json.loads(capsys.readouterr().out) == {"issues": []}


def test_the_module_runs_as_a_command(tmp_path, monkeypatch):
    monkeypatch.setattr(
        sys,
        "argv",
        ["doc_drift_detector", "check", "--project", str(tmp_path), "--target", "-x"],
    )
    monkeypatch.delitem(sys.modules, "doc_drift_detector.__main__")
    with pytest.raises(SystemExit) as stopped:
        runpy.run_module("doc_drift_detector", run_name="__main__")
    assert stopped.value.code == 2


def test_the_history_of_a_subfolder_drops_its_prefix_and_a_refused_log_is_none(
    tmp_path, monkeypatch
):
    _git_answers(
        monkeypatch,
        staleness,
        {
            "rev-parse": _done("app/\n"),
            "log": _done("\x1e200\n\napp/README.md\napp/src/a.py\n\x1enot-a-time\nx\n"),
        },
    )
    history = staleness.git_history(tmp_path, now=300)
    assert history.times == {"README.md": [200], "src/a.py": [200]}
    _git_answers(
        monkeypatch, staleness, {"rev-parse": _done(""), "log": _done("", 128)}
    )
    assert staleness.git_history(tmp_path, now=300) is None


def test_a_document_git_never_saw_is_not_stale():
    history = GitHistory(times={"src/a.py": [100]}, now=200)
    assert stale_docs({"docs/new.md": {"src/a.py"}}, history) == {}
