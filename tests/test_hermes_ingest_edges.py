"""The hermes ingest when what it reads is odd or missing: an unreadable
manifest, hub lock or usage record, a skill that will not parse, a queued file
another module wrote, a brain or ledger that breaks. Each one is skipped or
reported; none stops a build. The main paths are in
``test_hermes_integration.py`` and ``test_hermes_agent.py``.
"""

from __future__ import annotations

import json
import logging
from pathlib import Path

import learning_loop.hermes_ingest as ingest
import pytest
from learning_loop.hermes_ingest import (
    HermesCandidate,
    HermesIngestReport,
    discover_authored_skills,
    ingest_hermes_skills,
    prune_queue,
    queue_state,
    recorded_facts,
)


@pytest.fixture(autouse=True)
def _no_brain(tmp_path, monkeypatch):
    monkeypatch.setenv("WORKPILOT_BRAIN_DIR", str(tmp_path / "absent-brain"))


@pytest.fixture
def home(tmp_path: Path) -> Path:
    root = tmp_path / "hermes-home"
    (root / "skills").mkdir(parents=True)
    return root


def _skill(home: Path, rel: str, body: str = "Do the thing.") -> Path:
    path = home / "skills" / rel / "SKILL.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    name = Path(rel).name
    path.write_text(
        f"---\nname: {name}\ndescription: Learned.\n---\n\n{body}\n", encoding="utf-8"
    )
    return path


def _usage(home: Path, data) -> None:
    (home / "skills" / ".usage.json").write_text(json.dumps(data), encoding="utf-8")


def _unreadable(monkeypatch, name: str) -> None:
    """Reading a file of this name raises, as a file locked by another process does."""
    real = Path.read_text

    def read_text(self, *args, **kwargs):
        if self.name == name:
            raise OSError(f"{name} is locked")
        return real(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", read_text)


# -- what hermes says it has -------------------------------------------------------------


def test_a_manifest_with_blank_lines_lists_only_names(home) -> None:
    (home / "skills" / ".bundled_manifest").write_text(
        "shipped:abc\n\n   \nother:def\n", encoding="utf-8"
    )

    assert ingest._manifest_names(home / "skills") == {"shipped", "other"}


def test_an_unreadable_manifest_excludes_nothing(home, monkeypatch, caplog) -> None:
    (home / "skills" / ".bundled_manifest").write_text("x:1\n", encoding="utf-8")
    _unreadable(monkeypatch, ".bundled_manifest")

    with caplog.at_level(logging.DEBUG, logger=ingest.logger.name):
        assert ingest._manifest_names(home / "skills") == set()

    assert "could not read the hermes bundled manifest" in caplog.text


@pytest.mark.parametrize("body", ["{broken", json.dumps({"installed": ["a", "b"]})])
def test_a_hub_lock_unreadable_or_odd_lists_nothing(home, body) -> None:
    (home / "skills" / ".hub").mkdir()
    (home / "skills" / ".hub" / "lock.json").write_text(body, encoding="utf-8")

    assert ingest._hub_names(home / "skills") == set()


def test_only_records_hermes_wrote_as_its_own_count(home) -> None:
    _usage(
        home,
        {
            "mine": {"created_by": "agent"},
            "older": {"agent_created": True},
            "shipped": {"created_by": "hub"},
            "odd": "not a record",
        },
    )

    assert ingest._authored_names(home / "skills") == {"mine", "older"}


def test_a_usage_file_that_is_not_a_table_authors_nothing(home) -> None:
    _usage(home, ["mine"])

    assert ingest._authored_names(home / "skills") == set()


# -- discovery and reading ---------------------------------------------------------------


def test_discovery_skips_caches_and_skills_with_nothing_in_them(home) -> None:
    _skill(home, "__pycache__/cached")
    _skill(home, "empty", body="")
    _skill(home, "kept")
    _usage(home, {n: {"created_by": "agent"} for n in ("cached", "empty", "kept")})

    assert [c.name for c in discover_authored_skills(home)] == ["kept"]


def test_a_skill_that_cannot_be_read_or_parsed_is_skipped(
    home, monkeypatch, caplog
) -> None:
    import skills_registry.frontmatter as frontmatter

    path = _skill(home, "kept")
    _unreadable(monkeypatch, "SKILL.md")
    with caplog.at_level(logging.DEBUG, logger=ingest.logger.name):
        assert ingest._read(path, "kept", False) is None
    assert "could not read" in caplog.text

    monkeypatch.undo()

    def broken(text):
        raise ValueError("bad yaml")

    monkeypatch.setattr(frontmatter, "parse_frontmatter", broken)
    with caplog.at_level(logging.DEBUG, logger=ingest.logger.name):
        assert ingest._read(path, "kept", False) is None
    assert "could not parse" in caplog.text


def test_an_unreadable_queued_file_has_no_digest_and_no_facts(
    tmp_path, monkeypatch
) -> None:
    path = tmp_path / "hermes--x.md"
    path.write_text("origin: hermes-agent\nskill: x\n", encoding="utf-8")
    _unreadable(monkeypatch, "hermes--x.md")

    assert ingest._existing_digest(path) is None
    assert recorded_facts(path) is None


def test_a_hermes_file_without_a_skill_line_is_not_one_of_ours(tmp_path) -> None:
    path = tmp_path / "hermes--x.md"
    path.write_text("origin: hermes-agent\n", encoding="utf-8")

    assert recorded_facts(path) is None


def test_a_legacy_candidate_without_provenance_keeps_what_it_knew() -> None:
    assert ingest._facts_from_source("no provenance here", "devops") == (
        "devops",
        False,
    )


def test_a_legacy_source_that_breaks_on_reading_is_not_a_catalogue(
    tmp_path, monkeypatch, caplog
) -> None:
    import skills_registry.frontmatter as frontmatter

    source = tmp_path / "skills" / "devops" / "deploy" / "SKILL.md"
    source.parent.mkdir(parents=True)
    source.write_text("---\nname: deploy\n---\nbody\n", encoding="utf-8")

    def broken(text):
        raise ValueError("bad yaml")

    monkeypatch.setattr(frontmatter, "parse_frontmatter", broken)

    with caplog.at_level(logging.DEBUG, logger=ingest.logger.name):
        facts = ingest._facts_from_source(f"Read from `{source}` (x)", "")

    assert facts == ("devops", False)
    assert "could not re-read" in caplog.text


# -- the report --------------------------------------------------------------------------


def test_a_run_that_found_nothing_says_only_what_it_withdrew() -> None:
    report = HermesIngestReport(pruned=[Path("a"), Path("b")])

    assert report.describe() == ("  withdrew  2 candidate(s) already in the queue")


def test_a_run_that_found_skills_lists_each_outcome() -> None:
    adopted = Path("skills/hermes-learned/deploy/SKILL.md")
    report = HermesIngestReport(
        found=5,
        written=[Path("skills/_proposed/hermes--deploy.md")],
        adopted=[adopted],
        unchanged=1,
        already_adopted=2,
        deferred=3,
        dropped={"covered": 1},
    )

    text = report.describe()

    assert text.splitlines()[:6] == [
        "hermes: 5 authored skill(s) seen",
        "  adopted   skills/hermes-learned/deploy/",
        "  proposed  skills/_proposed/hermes--deploy.md",
        "  unchanged 1 already pending review",
        "  settled   2 already adopted or declined here",
        "  deferred  3 until the next run",
    ]
    assert "adopted into a pack no project lists yet" in text
    assert "  skipped   1 ×" in text


def test_a_quiet_run_with_one_outcome_lists_only_that() -> None:
    report = HermesIngestReport(found=1, deferred=1)

    assert report.describe() == (
        "hermes: 1 authored skill(s) seen\n  deferred  1 until the next run"
    )


# -- the queue ---------------------------------------------------------------------------


def test_a_proposal_another_module_wrote_stays_in_the_queue(tmp_path) -> None:
    from learning_loop.skill_proposer import proposal_dir

    queue = proposal_dir(tmp_path)
    queue.mkdir(parents=True)
    (queue / "hermes--gate-evidence.md").write_text(
        "origin: learning-loop\n", encoding="utf-8"
    )

    assert queue_state(tmp_path) == (["hermes--gate-evidence.md"], 0)
    assert prune_queue(queue, ingest.read_scope(tmp_path)) == []
    assert (queue / "hermes--gate-evidence.md").is_file()


def test_a_queue_that_cannot_be_read_asks_nothing(tmp_path, monkeypatch) -> None:
    def broken(repo_root):
        raise OSError("pack.json unreadable")

    monkeypatch.setattr(ingest, "read_scope", broken)

    assert queue_state(tmp_path) == ([], 0)


def test_a_prune_that_breaks_withdraws_nothing(tmp_path, monkeypatch) -> None:
    queue = tmp_path / "queue"
    queue.mkdir()
    (queue / "hermes--x.md").write_text(
        "origin: hermes-agent\nskill: x\ncatalogue: false\n", encoding="utf-8"
    )

    def broken(*args, **kwargs):
        raise RuntimeError("triage unavailable")

    monkeypatch.setattr(ingest, "verdict_for", broken)

    assert prune_queue(queue, object()) == []
    assert (queue / "hermes--x.md").is_file()


# -- the ingest and the brain ------------------------------------------------------------


def _candidate(tmp_path: Path) -> HermesCandidate:
    return HermesCandidate(
        name="deploy",
        path=tmp_path / "SKILL.md",
        body="Run the deploy.",
        description="Deploys.",
        staged=False,
    )


def test_a_brain_that_breaks_does_not_stop_the_loop(
    tmp_path, monkeypatch, caplog
) -> None:
    import hermes.brain_link as brain_link

    def broken(*args, **kwargs):
        raise OSError("vault read-only")

    monkeypatch.setattr(brain_link, "share_skill", broken)

    with caplog.at_level(logging.DEBUG, logger=ingest.logger.name):
        ingest._share_with_brain(_candidate(tmp_path))

    assert "could not share deploy with the brain" in caplog.text


def test_a_candidate_adoption_declines_is_only_mirrored(
    tmp_path, home, monkeypatch
) -> None:
    import learning_loop.hermes_adopt as adopt

    _skill(home, "deploy")
    _usage(home, {"deploy": {"created_by": "agent"}})
    monkeypatch.setattr(adopt, "adoption_enabled", lambda: True)
    monkeypatch.setattr(ingest, "_adopt_one", lambda *a, **k: None)

    report = ingest_hermes_skills(tmp_path / "repo", home=home)

    assert [p.name for p in report.written] == ["hermes--deploy.md"]
    assert report.adopted == [] and report.already_adopted == 0


def test_an_ingest_that_breaks_says_why_it_skipped(tmp_path, monkeypatch) -> None:
    def broken(repo_root):
        raise RuntimeError("pack.json unreadable")

    monkeypatch.setattr(ingest, "read_scope", broken)

    report = ingest_hermes_skills(tmp_path)

    assert report.reason == "skipped: pack.json unreadable"
