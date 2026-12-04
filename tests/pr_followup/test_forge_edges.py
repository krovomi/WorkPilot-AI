"""The GitHub adapter when `gh` is missing, slow or answers nonsense.

`test_forge.py` replays good answers; here the real subprocess runner meets a
missing, a failing and a hung `gh`, and the adapter reads a refused or
garbled view, garbled checks or threads, an unreadable base branch, and a
failed job whose log cannot be read or that is not a GitHub Actions job.
"""

from __future__ import annotations

import asyncio
import json
import sys

import pytest
from pr_followup import forge as forge_module
from pr_followup.forge import GitHubForge, parse_github_pr_url, subprocess_gh
from pr_followup.model import Check, CheckState

VIEW = json.dumps({"number": 7, "state": "OPEN", "headRefOid": "abc"})


def _forge(answers: dict[str, tuple[int, str, str]]) -> GitHubForge:
    async def gh(args: list[str]) -> tuple[int, str, str]:
        return answers.get(" ".join(args[:2]), (1, "", ""))

    return GitHubForge(parse_github_pr_url("https://github.com/acme/app/pull/7"), gh)


# -- the real runner ----------------------------------------------------------


def test_a_missing_gh_is_an_error_return(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr("core.gh_executable.get_gh_executable", lambda: None)
    run = subprocess_gh(tmp_path)
    assert asyncio.run(run(["pr", "view"])) == (127, "", "GitHub CLI (gh) not found")


def test_the_runner_returns_what_gh_said(tmp_path, monkeypatch) -> None:
    # Python stands in for gh: the runner only passes the argument list on.
    monkeypatch.setattr("core.gh_executable.get_gh_executable", lambda: sys.executable)
    run = subprocess_gh(tmp_path)
    code, out, err = asyncio.run(
        run(
            [
                "-c",
                "import sys; print('out'); sys.stderr.write('err'); sys.exit(3)",
            ]
        )
    )
    assert (code, out.strip(), err) == (3, "out", "err")


def test_a_gh_that_hangs_is_stopped(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr("core.gh_executable.get_gh_executable", lambda: sys.executable)
    monkeypatch.setattr(forge_module, "_GH_TIMEOUT_SECONDS", 0.5)
    run = subprocess_gh(tmp_path)
    code, out, err = asyncio.run(run(["-c", "import time; time.sleep(30)"]))
    assert (code, out) == (124, "")
    assert err == "gh -c timed out after 0.5s"


# -- odd answers --------------------------------------------------------------


@pytest.mark.parametrize(
    ("view", "error"),
    [
        ((4, "", "\n  HTTP 404: Not Found\nmore"), "HTTP 404: Not Found"),
        ((4, "", ""), "gh pr view failed"),
        ((0, "<html>", ""), "gh pr view returned no JSON"),
    ],
)
async def test_a_view_refused_or_garbled_is_the_snapshot_error(view, error) -> None:
    snap = await _forge({"pr view": view}).snapshot()
    assert (snap.number, snap.error) == (7, error)


async def test_garbled_checks_are_an_error_not_an_empty_green() -> None:
    snap = await _forge(
        {"pr view": (0, VIEW, ""), "pr checks": (0, "not json", "")}
    ).snapshot()
    assert snap.error == "gh pr checks returned no JSON"


async def test_garbled_review_threads_are_an_error() -> None:
    snap = await _forge(
        {
            "pr view": (0, VIEW, ""),
            "pr checks": (0, "[]", ""),
            "api graphql": (0, json.dumps({"data": None}), ""),
        }
    ).snapshot()
    assert snap.error == "review threads: unexpected answer"


@pytest.mark.parametrize(
    "answer",
    [(1, "", "HTTP 404"), (0, "not json", ""), (0, "[]", "")],
)
async def test_a_base_branch_whose_checks_cannot_be_read_is_unknown(answer):
    forge = _forge({"api repos/acme/app/commits/main/check-runs?per_page=100": answer})
    assert await forge.base_failing_names("main") is None


async def test_a_failed_job_log_is_its_tail_or_why_there_is_none(monkeypatch):
    monkeypatch.setattr(forge_module, "LOG_TAIL_CHARS", 5)
    unit = Check("unit", CheckState.FAILED, "https://x/runs/11/job/22", "11", "22")
    tail = await _forge({"run view": (0, "....FAILED", "")}).failed_log(unit)
    assert tail == "AILED"
    refused = await _forge({"run view": (1, "", "")}).failed_log(unit)
    assert refused == "(no log: gh run view failed)"
    external = Check("buildkite", CheckState.FAILED, "https://buildkite.example/b/1")
    assert await _forge({}).failed_log(external) == (
        "(no log: buildkite is not a GitHub Actions job; "
        "see https://buildkite.example/b/1)"
    )
