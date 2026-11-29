"""Reading the forge, and the Azure DevOps names, from a repository's remote URL."""

from __future__ import annotations

import subprocess

import pytest
from foundation import git_provider


@pytest.fixture
def remote(monkeypatch: pytest.MonkeyPatch):
    """The remote URL git answers; None makes git fail, an exception makes it raise."""
    state: dict[str, object] = {"url": None}

    def run_git(args, **_kwargs):
        answer = state["url"]
        if isinstance(answer, BaseException):
            raise answer
        if answer is None:
            return subprocess.CompletedProcess(args, 2, stdout="", stderr="no remote")
        return subprocess.CompletedProcess(args, 0, stdout=f"{answer}\n", stderr="")

    monkeypatch.setattr(git_provider, "run_git", run_git)
    return state


@pytest.mark.parametrize(
    ("url", "provider"),
    [
        ("ssh://git@github.com/acme/app.git", "github"),
        ("ssh://git@gitlab.example.org:2222/acme/app.git", "gitlab"),
        ("https://org@dev.azure.com/org/p/_git/r", "azure_devops"),
        ("git@altssh.bitbucket.org:acme/app.git", "bitbucket"),
        ("C:/repos/app", "unknown"),
    ],
)
def test_an_ssh_url_names_its_host(remote, tmp_path, url, provider):
    remote["url"] = url
    assert git_provider.detect_git_provider(tmp_path) == provider


SSH = "ssh://git@ssh.dev.azure.com/v3/My%20Org/M%C3%A9Ca/MeCa%20Web"
SCP = "git@ssh.dev.azure.com:v3/My%20Org/M%C3%A9Ca/MeCa%20Web"
HTTPS = "https://me@dev.azure.com/My%20Org/M%C3%A9Ca/_git/MeCa%20Web"
OLD = "https://myorg.visualstudio.com/M%C3%A9Ca/_git/MeCa%20Web"


@pytest.mark.parametrize(
    ("url", "project", "org", "repository"),
    [
        (SSH, "MéCa", "My Org", "MeCa Web"),
        (SCP, "MéCa", "My Org", "MeCa Web"),
        (HTTPS, "MéCa", "My Org", "MeCa Web"),
        (OLD, "MéCa", "myorg", "MeCa Web"),
        ("https://github.com/acme/app.git", None, None, None),
    ],
)
def test_azure_devops_names_in_every_url_form(
    remote, tmp_path, url, project, org, repository
):
    remote["url"] = url
    assert git_provider.extract_azure_devops_project(tmp_path) == project
    assert git_provider.extract_azure_devops_org(tmp_path, "upstream") == org
    assert git_provider.extract_azure_devops_repository(tmp_path) == repository


EXTRACTORS = [
    git_provider.extract_azure_devops_project,
    git_provider.extract_azure_devops_org,
    git_provider.extract_azure_devops_repository,
]


@pytest.mark.parametrize("extract", EXTRACTORS)
@pytest.mark.parametrize("answer", [None, "", OSError("git vanished")])
def test_no_remote_or_a_failing_git_gives_no_name(remote, tmp_path, extract, answer):
    remote["url"] = answer
    assert extract(tmp_path) is None
