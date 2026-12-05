"""The domain agent routes on a project's stacks and on a disk that fails."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from domain_agents import api as domain_api
from domain_agents.api import (
    BuildRequest,
    ProjectRequest,
    SetProjectDomainRequest,
    build,
    project_domain,
    set_project_domain,
)
from domain_agents.project_domain import DOMAIN_FILE, read_project_domain


def test_a_bundle_for_a_project_advises_its_own_stacks_only(tmp_path: Path):
    (tmp_path / "pyproject.toml").write_text(
        "[project]\nname = 'shop'\n", encoding="utf-8"
    )

    scoped = build(
        BuildRequest(domain="fintech", role="coder", project_path=str(tmp_path))
    )
    preview = build(BuildRequest(domain="fintech", role="coder"))

    assert scoped["success"] is True
    assert list(scoped["bundle"]["suggested_libraries"]) == ["python"]
    assert len(preview["bundle"]["suggested_libraries"]) > 1


def test_a_disk_failure_is_reported_without_its_detail(tmp_path: Path, monkeypatch):
    def failing(*_args):
        raise PermissionError(13, "denied", "/home/someone/secret")

    monkeypatch.setattr(domain_api, "read_project_domain", failing)
    monkeypatch.setattr(domain_api, "write_project_domain", failing)

    read = project_domain(ProjectRequest(project_path=str(tmp_path)))
    written = set_project_domain(
        SetProjectDomainRequest(project_path=str(tmp_path), domain="fintech")
    )

    for answer in (read, written):
        assert answer["success"] is False
        assert "/home/someone/secret" not in answer["error"]


@pytest.mark.parametrize("saved", [{"domain": 3}, ["fintech"]])
def test_a_saved_domain_that_is_not_text_is_no_domain(tmp_path: Path, saved):
    path = tmp_path / DOMAIN_FILE
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps(saved), encoding="utf-8")

    assert read_project_domain(tmp_path) is None
