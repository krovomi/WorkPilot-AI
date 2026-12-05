"""Small per-spec tools in the cases their own tests skip.

QA promotion, the restart planner and the timeline routes refusing a folder
or failing inside; their readers on unreadable files; the timeline without the
audit trail or with a trail it cannot open; the card kind the person chose, a
metadata file that cannot be written, the review state on unreadable files,
and the lazy `self_healing` export.
"""

from __future__ import annotations

import sys

import pytest
from qa_promotion import api as qa_api
from qa_promotion import promoter
from restart_planner import api as restart_api
from restart_planner.planner import RestartMode, prepare_restart
from review.state import ReviewState, _compute_file_hash
from tasks.classify import Classification, TaskKind
from tasks.metadata import read_task_metadata, record_kind
from timeline import api as timeline_api
from timeline import build_timeline


def _broken(*_args, **_kwargs):
    raise RuntimeError("/secret/path")


def _safe(answer: dict) -> None:
    assert answer["success"] is False and "/secret/path" not in answer["error"]


# ── qa promotion ─────────────────────────────────────────────────────────────


def test_the_qa_routes_refuse_a_folder_and_survive_a_failure(tmp_path, monkeypatch):
    refused = qa_api.decide(qa_api.DecideRequest(spec_dir=str(tmp_path / "gone")))
    assert refused["success"] is False

    monkeypatch.setattr(qa_api, "compute_qa_score", _broken)
    monkeypatch.setattr(qa_api, "decide_promotion", _broken)
    _safe(qa_api.score(spec_dir=str(tmp_path)))
    _safe(qa_api.decide(qa_api.DecideRequest(spec_dir=str(tmp_path))))


def test_unreadable_qa_files_read_as_nothing(tmp_path) -> None:
    (tmp_path / "signoff.json").mkdir()
    (tmp_path / "qa_report.md").mkdir()
    assert promoter._read_json(tmp_path / "signoff.json") is None
    assert promoter._read_text(tmp_path / "qa_report.md") == ""


# ── restart planner ──────────────────────────────────────────────────────────


def test_the_restart_routes_refuse_a_folder_and_survive_a_failure(
    tmp_path, monkeypatch
) -> None:
    request = restart_api.PrepareRequest(spec_dir=str(tmp_path / "gone"), mode="qa")
    assert restart_api.prepare(request)["success"] is False

    monkeypatch.setattr(restart_api, "plan_restart", _broken)
    monkeypatch.setattr(restart_api, "prepare_restart", _broken)
    _safe(restart_api.plan(spec_dir=str(tmp_path)))
    _safe(
        restart_api.prepare(
            restart_api.PrepareRequest(spec_dir=str(tmp_path), mode="qa")
        )
    )


def test_a_file_that_cannot_be_deleted_is_a_warning(tmp_path) -> None:
    (tmp_path / "qa_report.md").mkdir()  # a folder: unlink() refuses it
    (tmp_path / "qa_signoff.json").write_text("{}", encoding="utf-8")
    result = prepare_restart(tmp_path, RestartMode.QA)
    assert result["deleted"] == ["qa_signoff.json"]
    assert result["warnings"][0].startswith("could not delete qa_report.md")


# ── timeline ─────────────────────────────────────────────────────────────────


def test_the_timeline_route_survives_a_failure(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(timeline_api, "build_timeline", _broken)
    _safe(timeline_api.timeline("001-x", project_dir=str(tmp_path)))


def test_the_timeline_without_the_audit_trail_is_empty(tmp_path, monkeypatch):
    monkeypatch.setitem(sys.modules, "audit_trail", None)
    snapshot = build_timeline(tmp_path, "001-x")
    assert snapshot.correlation_id == "001-x"
    assert snapshot.to_dict()["entries"] == []


def test_a_trail_that_cannot_be_opened_is_an_empty_timeline(tmp_path, monkeypatch):
    import audit_trail

    (tmp_path / ".workpilot" / "audit-trail").mkdir(parents=True)
    monkeypatch.setattr(audit_trail, "AuditTrail", _broken)
    assert build_timeline(tmp_path, "001-x").to_dict()["entries"] == []


# ── task kind ────────────────────────────────────────────────────────────────


def test_the_kind_the_person_chose_is_kept(tmp_path) -> None:
    (tmp_path / "task_metadata.json").write_text(
        '{"kind": "hotfix", "kindSource": "user"}', encoding="utf-8"
    )
    guessed = Classification(TaskKind.FEATURE, 0.4, "keywords")
    assert record_kind(tmp_path, guessed)["kind"] == "hotfix"


def test_a_kind_that_cannot_be_written_is_still_answered(tmp_path) -> None:
    (tmp_path / "task_metadata.json").mkdir()
    answer = record_kind(tmp_path, Classification(TaskKind.BUG_FIX, 0.9, "keywords"))
    assert answer["kind"] == "bug_fix"
    assert read_task_metadata(tmp_path) == {}


# ── review state ─────────────────────────────────────────────────────────────


def test_unreadable_review_files_read_as_nothing(tmp_path) -> None:
    (tmp_path / "spec.md").mkdir()
    assert _compute_file_hash(tmp_path / "spec.md") == ""
    (tmp_path / "review_state.json").write_text("{ broken", encoding="utf-8")
    assert ReviewState.load(tmp_path) == ReviewState()


# ── self healing ─────────────────────────────────────────────────────────────


def test_self_healing_exports_its_orchestrator_lazily() -> None:
    import self_healing
    from self_healing.incident_responder import IncidentResponderOrchestrator

    assert self_healing.IncidentResponderOrchestrator is IncidentResponderOrchestrator
    with pytest.raises(AttributeError, match="no attribute 'Nothing'"):
        _ = self_healing.Nothing
