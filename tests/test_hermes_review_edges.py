"""The hermes review panel and its adoption ledger at their edges: a queued
file whose procedure is gone, a long procedure, an adoption or a refusal that
cannot be written, a name a person already deleted, and ledgers that are not
tables. The main paths are in ``test_hermes_review.py``.
"""

from __future__ import annotations

import json
from pathlib import Path

import learning_loop.hermes_adopt as hermes_adopt
import learning_loop.hermes_review as hermes_review
from learning_loop.hermes_adopt import (
    adopt,
    adopted_names,
    decline,
    declined_names,
    pack_dir,
)
from learning_loop.hermes_ingest import HermesCandidate
from learning_loop.hermes_review import candidate_details, decide
from learning_loop.skill_proposer import proposal_dir

from tests.test_hermes_review import (  # noqa: F401 - fixtures
    _learned,
    _queued,
    home,
    no_brain,
    repo,
)

FILE = "hermes--diagnose-the-flake.md"


# -- what the panel reads ----------------------------------------------------------------


def test_a_long_procedure_is_cut_for_the_card() -> None:
    many_lines = "\n".join(f"step {n}" for n in range(40))
    one_long_line = "x" * 2000

    assert hermes_review._excerpt(many_lines).endswith("\n…")
    cut = hermes_review._excerpt(one_long_line)
    assert cut.endswith("…") and len(cut) == hermes_review._EXCERPT_CHARS


def test_a_queued_file_without_its_procedure_is_not_shown(repo, home) -> None:
    _queued(repo, home, "diagnose-the-flake")
    path = proposal_dir(repo) / FILE
    text = path.read_text(encoding="utf-8")
    path.write_text(text.split("## Proposed skill")[0], encoding="utf-8")

    assert hermes_review._procedure(path.read_text(encoding="utf-8")) == ""
    assert candidate_details(repo) == []


def test_a_queued_file_that_cannot_be_read_is_not_a_candidate(
    repo, home, monkeypatch
) -> None:
    _queued(repo, home, "diagnose-the-flake")
    path = proposal_dir(repo) / FILE
    monkeypatch.setattr(hermes_review, "recorded_facts", lambda p: ("x", "", False))
    path.unlink()

    assert hermes_review._candidate_from_file(path) is None


# -- deciding ----------------------------------------------------------------------------


def test_a_refusal_that_cannot_be_recorded_keeps_the_file(
    repo, home, monkeypatch
) -> None:
    _queued(repo, home, "diagnose-the-flake")
    monkeypatch.setattr(hermes_adopt, "decline", lambda *a, **k: False)

    outcome = decide(repo, [FILE], "decline")

    assert outcome.skipped == [{"file": FILE, "reason": "write-failed"}]
    assert (proposal_dir(repo) / FILE).is_file()


def test_an_adoption_that_cannot_be_written_is_reported(
    repo, home, monkeypatch
) -> None:
    _queued(repo, home, "diagnose-the-flake")
    monkeypatch.setattr(hermes_adopt, "adopt", lambda *a, **k: None)

    outcome = decide(repo, [FILE], "adopt")

    assert outcome.skipped == [{"file": FILE, "reason": "write-failed"}]


def test_a_name_whose_adoption_a_person_deleted_stays_refused(repo, home) -> None:
    _queued(repo, home, "diagnose-the-flake")
    assert decide(repo, [FILE], "adopt").adopted == ["diagnose-the-flake"]
    _learned(repo, "diagnose-the-flake").unlink()
    _queued(repo, home, "diagnose-the-flake")
    (proposal_dir(repo) / FILE).write_text(
        (proposal_dir(repo) / FILE).read_text(encoding="utf-8"), encoding="utf-8"
    )

    outcome = decide(repo, [FILE], "adopt")

    assert outcome.adopted == []
    assert outcome.skipped == [{"file": FILE, "reason": "already-decided"}]


# -- the adoption ledger -----------------------------------------------------------------


def _candidate(name: str = "diagnose-the-flake") -> HermesCandidate:
    return HermesCandidate(
        name=name,
        path=Path("SKILL.md"),
        body="1. Re-run.",
        description="Diagnose.",
        staged=False,
    )


def test_nothing_is_adopted_in_a_project_without_the_pack(tmp_path) -> None:
    assert adopted_names(tmp_path) == []


def test_adopted_names_are_the_files_still_there(tmp_path) -> None:
    for name in ("b-skill", "a-skill"):
        assert adopt(tmp_path, _candidate(name), portability="", surface="build")
    (pack_dir(tmp_path) / "b-skill" / "SKILL.md").unlink()

    assert adopted_names(tmp_path) == ["a-skill"]


def test_a_ledger_that_is_not_a_table_declines_nothing_and_is_rewritten(
    tmp_path,
) -> None:
    ledger = pack_dir(tmp_path) / hermes_adopt.LEDGER
    ledger.parent.mkdir(parents=True)
    ledger.write_text(json.dumps(["old"]), encoding="utf-8")

    assert declined_names(tmp_path) == set()
    assert decline(tmp_path, _candidate(), surface="kanban") is True

    assert declined_names(tmp_path) == {"diagnose-the-flake"}


def test_an_adoption_or_refusal_that_breaks_is_only_logged(
    tmp_path, monkeypatch
) -> None:
    def broken(*args, **kwargs):
        raise OSError("read-only file system")

    monkeypatch.setattr(hermes_adopt, "_record", broken)
    monkeypatch.setattr(hermes_adopt, "_ensure_pack", broken)

    assert adopt(tmp_path, _candidate(), portability="", surface="build") is None
    assert decline(tmp_path, _candidate(), surface="kanban") is False


def test_a_file_already_gone_is_reported_not_found(repo) -> None:
    outcome = decide(repo, [FILE], "decline")

    assert outcome.to_dict()["skipped"] == [{"file": FILE, "reason": "not-found"}]
