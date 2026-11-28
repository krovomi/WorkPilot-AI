"""The context optimizer on the paths, files and contents it has to pass over."""

from __future__ import annotations

from pathlib import Path

import pytest
from cognitive_context import api as context_api
from cognitive_context import project_files
from cognitive_context.optimizer import CognitiveContextOptimizer
from cognitive_context.project_files import discover_candidates, resolve_candidates
from fastapi import FastAPI
from fastapi.testclient import TestClient


def _write(path: Path, content: str = "x = 1\n") -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")
    return path


@pytest.fixture
def project(tmp_path: Path) -> Path:
    root = tmp_path / "project"
    root.mkdir()
    return root


def test_blank_paths_are_ignored(project: Path):
    _write(project / "a.py")

    assert resolve_candidates(project, ["", "   ", "a.py"]) == (["a.py"], [])


def test_a_file_that_fails_while_it_is_checked_reads_as_missing(project, monkeypatch):
    _write(project / "locked.cs", "class A {}\n")

    def denied(path):
        raise PermissionError(13, "denied")

    monkeypatch.setattr(project_files, "_is_binary", denied)

    accepted, refused = resolve_candidates(project, ["locked.cs"])

    assert accepted == []
    assert [r.to_dict() for r in refused] == [
        {"path": "locked.cs", "reason": "missing"}
    ]


def test_discovery_keeps_sources_and_named_manifests_only(project: Path):
    _write(project / "Dockerfile", "FROM alpine\n")
    _write(project / "logo.png", "not really an image\n")
    _write(project / "empty.go", "")
    _write(project / "src/Program.cs", "class Program {}\n")

    assert sorted(discover_candidates(project, "")) == ["Dockerfile", "src/Program.cs"]


def test_a_source_that_cannot_be_stat_is_passed_over(project: Path):
    (project / "gone.py").symlink_to(project / "nowhere.py")
    _write(project / "kept.py")

    assert discover_candidates(project, "") == ["kept.py"]


def test_the_walk_stops_after_its_bound(project: Path, monkeypatch):
    monkeypatch.setattr(project_files, "MAX_WALKED", 1)
    _write(project / "a.py")
    _write(project / "b.py")
    _write(project / "sub/c.py")

    assert discover_candidates(project, "") == ["a.py"]


def test_annotations_are_kept_as_signatures_when_a_file_is_cut():
    content = "\n".join(
        [
            "@Service",
            "[ApiController]",
            "public class Orders {",
            *["    // filler" for _ in range(50)],
            "}",
        ]
    )

    cut = CognitiveContextOptimizer()._truncate_smart(content, 40, set())

    assert "@Service" in cut and "[ApiController]" in cut
    assert "// filler" not in cut


def test_a_cut_that_is_still_too_long_is_truncated():
    content = "\n".join(f"def handler_{n}(request): ..." for n in range(200))

    cut = CognitiveContextOptimizer()._truncate_smart(content, 10, set())

    assert cut.endswith("\n[truncated]") and len(cut) <= 10 * 4 - 20 + 12


def test_the_route_reports_a_disk_failure_without_its_text(project, monkeypatch):
    def failing(project_dir, prompt):
        raise OSError("/secret/path is busy")

    monkeypatch.setattr(context_api, "discover_candidates", failing)
    app = FastAPI()
    app.include_router(context_api.router)

    body = (
        TestClient(app)
        .post(
            "/api/cognitive-context/optimize",
            json={"prompt": "orders", "project_dir": str(project)},
        )
        .json()
    )

    assert body["success"] is False
    assert "/secret/path" not in body["error"]
