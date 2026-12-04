"""The provenance dossier when its sources fail or say more.

`test_provenance.py` builds dossiers on real tasks; here the project is not a
git checkout or git cannot start, the attribution or the package list cannot
be read, the human-readable dossier lists checked packages and gates, and a
task with no spec copy writes nothing.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "apps" / "backend"))

import agent_trace  # noqa: E402
import dependency_guard  # noqa: E402
from provenance import build_dossier, write_dossier  # noqa: E402
from provenance import dossier as dossier_module  # noqa: E402
from provenance.dossier import dossier_markdown  # noqa: E402


def _spec(tmp_path: Path) -> Path:
    spec = tmp_path / "001-cart"
    spec.mkdir()
    return spec


def test_a_project_outside_git_has_no_base_and_no_bill_of_materials(tmp_path):
    project = tmp_path / "plain"
    project.mkdir()
    dossier = build_dossier(project, [_spec(tmp_path)])
    assert (dossier["base"], dossier["head"], dossier["sbom"]) == ("", "", None)


def test_a_git_that_cannot_start_is_no_answer(tmp_path, monkeypatch) -> None:
    def no_git(*_args, **_kwargs):
        raise OSError("git is not installed")

    monkeypatch.setattr(dossier_module, "run_git", no_git)
    assert dossier_module._git(tmp_path, "rev-parse", "HEAD") is None


def test_sources_that_cannot_be_read_leave_their_part_empty(tmp_path, monkeypatch):
    spec = _spec(tmp_path)
    (spec / dependency_guard.RECORD_FILE).write_text(
        json.dumps({"base": "abc123", "status": "pass"}), encoding="utf-8"
    )

    def unreadable(*_args):
        raise OSError("disk gone")

    def broken_manifest(*_args):
        raise ValueError("package.json is not JSON")

    monkeypatch.setattr(agent_trace, "summarize", unreadable)
    monkeypatch.setattr(dependency_guard, "added_packages", broken_manifest)
    dossier = build_dossier(tmp_path, [spec])
    assert dossier["attribution"] is None
    assert dossier["base"] == "abc123"
    assert dossier["sbom"] is None


def test_the_readable_dossier_lists_the_packages_and_the_gates() -> None:
    text = dossier_markdown(
        {
            "task": "001-cart",
            "dependencies": {
                "status": "warn",
                "findings": [
                    {
                        "ecosystem": "npm",
                        "name": "left-pad",
                        "verdict": "unknown",
                        "reason": "registry | offline",
                    }
                ],
            },
            "gates": {
                "results": [
                    {"phase": "qa", "gate": "tests-pass", "held": True, "detail": ""},
                    {
                        "phase": "verify",
                        "gate": "deps-exist",
                        "held": None,
                        "detail": "offline",
                    },
                ]
            },
        }
    )
    assert "| npm | `left-pad` | unknown | registry \\| offline |" in text
    assert "- ✓ `tests-pass` (qa)" in text
    assert "- ? `deps-exist` (verify): offline" in text


def test_a_task_with_no_spec_copy_writes_no_dossier(tmp_path) -> None:
    assert write_dossier(tmp_path, [None, ""]) is None
