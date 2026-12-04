"""Build outputs taken out of a branch, when git answers badly."""

from __future__ import annotations

import subprocess

import pytest
from core import build_artifacts
from core.build_artifacts import ensure_artifact_excludes, strip_committed_artifacts


def _done(code: int = 0, out: str = "", err: str = "") -> subprocess.CompletedProcess:
    return subprocess.CompletedProcess([], code, out, err)


class _Git:
    def __init__(self, answers: dict[str, subprocess.CompletedProcess]) -> None:
        self.answers, self.calls = answers, []

    def __call__(self, args, cwd=None, input_data=None, **_k):
        self.calls.append(args)
        key = " ".join(args)
        for words, answer in sorted(self.answers.items(), key=lambda kv: -len(kv[0])):
            if key.startswith(words):
                return answer
        return _done()


def test_no_common_dir_means_no_excludes(tmp_path):
    assert (
        ensure_artifact_excludes(tmp_path, "develop", _Git({"rev-parse": _done(1)}))
        == []
    )


def test_a_relative_common_dir_is_the_worktree_s(tmp_path):
    git = _Git({"rev-parse": _done(out=".git\n")})
    assert (
        build_artifacts._exclude_file(tmp_path, git)
        == tmp_path / ".git" / "info" / "exclude"
    )


def test_an_exclude_file_that_cannot_be_written(tmp_path, monkeypatch):
    git = _Git(
        {
            "rev-parse": _done(out=str(tmp_path / "common")),
            "ls-files -z --cached": _done(out="App/App.csproj\0"),
        }
    )

    def refuse(self, *_a, **_k):
        raise PermissionError("read-only")

    monkeypatch.setattr(build_artifacts.Path, "write_text", refuse)
    assert ensure_artifact_excludes(tmp_path, "develop", git) == []


def _strip(tmp_path, answers) -> tuple[list[str], _Git]:
    git = _Git({"rev-parse": _done(1), **answers})
    return strip_committed_artifacts(tmp_path, "develop", git), git


def test_an_index_that_cannot_be_listed_strips_nothing(tmp_path):
    assert _strip(tmp_path, {"ls-files": _done(1)})[0] == []


def test_a_failed_untrack_strips_nothing(tmp_path):
    stripped, git = _strip(
        tmp_path,
        {
            "ls-files -z -c -i --exclude-standard": _done(out="dist/a.js\0"),
            "diff -z --name-only --diff-filter=A": _done(out="dist/a.js\0"),
            "rm": _done(1, err="locked index"),
        },
    )
    assert stripped == []
    assert not any(c[:1] == ["commit"] for c in git.calls)


@pytest.mark.parametrize(
    "answers",
    [
        {"merge-base": _done(1, err="no merge base")},
        {"merge-base": _done(out="abc\n"), "restore": _done(1, err="bad source")},
    ],
)
def test_outputs_that_cannot_be_restored_are_kept(tmp_path, answers):
    stripped, git = _strip(
        tmp_path,
        {
            "diff -z --name-only --diff-filter=MT": _done(out="bin/app.dll\0"),
            "ls-files -z -c -i -x": _done(out="bin/app.dll\0"),
            **answers,
        },
    )
    assert stripped == []
    assert any(c[:1] == ["restore"] for c in git.calls) is ("restore" in answers)


def test_a_failed_commit_puts_the_index_back(tmp_path):
    stripped, git = _strip(
        tmp_path,
        {
            "ls-files -z -c -i --exclude-standard": _done(out="dist/a.js\0"),
            "diff -z --name-only --diff-filter=A": _done(out="dist/a.js\0"),
            "commit": _done(1, err="hook refused"),
        },
    )
    assert stripped == []
    assert git.calls[-1][:2] == ["reset", "-q"]


def test_a_branch_that_cannot_be_diffed_strips_nothing(tmp_path):
    assert _strip(tmp_path, {"diff": _done(1, err="unknown revision")})[0] == []


def test_a_removed_worktree_strips_nothing(tmp_path):
    assert strip_committed_artifacts(tmp_path / "gone", "develop", _Git({})) == []
