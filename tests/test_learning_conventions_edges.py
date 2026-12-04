"""Convention learning at its edges: the naming styles that are not snake_case,
files at the root, a ledger with an entry that is not one, a dry promotion, a
statement-less adoption, a steering file that cannot be written, and a pass
that breaks. The main paths are in ``test_learning_conventions.py``.
"""

from __future__ import annotations

import json
from pathlib import Path

import learning_loop.conventions as conventions
from learning_loop.conventions import (
    apply_convention,
    candidates_from_files,
    load_ledger,
    promote,
    record_observation,
    run_convention_pass,
)
from learning_loop.skill_proposer import MIN_OCCURRENCES, ExternalSignal

GREEN = [ExternalSignal.TESTS_PASSED]


def test_each_naming_style_is_recognised() -> None:
    assert conventions._naming_style("user-card") == "kebab-case"
    assert conventions._naming_style("userCard") == "camelCase"
    assert conventions._naming_style("UserCard") == "PascalCase"
    assert conventions._naming_style("utils") is None


def test_only_three_examples_are_kept_per_style() -> None:
    files = [f"src/user-card-{n}.ts" for n in "abcde"]

    (candidate,) = [c for c in candidates_from_files(files) if c.kind == "naming"]

    assert candidate.statement == "`.ts` files are named in kebab-case."
    assert len(candidate.examples) == 3


def test_files_at_the_root_say_nothing_about_structure() -> None:
    files = ["user_service.py", "order_repo.py", "mail_sender.py"]

    assert [c.kind for c in candidates_from_files(files)] == ["naming"]


def test_an_observation_without_a_build_still_counts(tmp_path) -> None:
    (candidate,) = candidates_from_files(
        ["user_service.py", "order_repo.py", "mail_sender.py"]
    )

    assert record_observation(tmp_path, [candidate], GREEN, "") == 1

    entry = load_ledger(tmp_path)[candidate.convention_id]
    assert entry["occurrences"] == 1
    assert entry["builds"] == [] and entry["corroborated"] == []


def _ledger(project: Path, ledger: dict) -> None:
    path = conventions._ledger_path(project)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(ledger), encoding="utf-8")


def _earned(statement: str = "`.py` files are named in snake_case.") -> dict:
    builds = [f"b{n}" for n in range(MIN_OCCURRENCES)]
    return {
        "statement": statement,
        "occurrences": MIN_OCCURRENCES,
        "builds": builds,
        "corroborated": [{"build": b, "signals": ["tests_passed"]} for b in builds],
    }


def test_a_dry_promotion_names_the_proposals_without_writing(tmp_path) -> None:
    _ledger(tmp_path, {"naming:.py:snake_case": _earned(), "broken": "not an entry"})

    (path,) = promote(tmp_path, write=False)

    assert path.name == "naming-py-snake-case.md" and not path.exists()


def test_a_convention_without_a_statement_is_not_adopted(tmp_path) -> None:
    _ledger(tmp_path, {"naming:.py:snake_case": _earned(statement="  ")})

    assert apply_convention(tmp_path, "naming:.py:snake_case") is False


def test_an_adoption_goes_under_the_existing_heading(tmp_path) -> None:
    _ledger(tmp_path, {"naming:.py:snake_case": _earned()})
    steering = tmp_path / ".workpilot" / "conventions.md"
    steering.write_text(
        "# Conventions\n\n## Conventions apprises\n\n- Old rule.\n", encoding="utf-8"
    )

    assert apply_convention(tmp_path, "naming:.py:snake_case") is True

    assert steering.read_text(encoding="utf-8") == (
        "# Conventions\n\n## Conventions apprises\n\n"
        "- `.py` files are named in snake_case.\n\n- Old rule.\n"
    )


def test_a_steering_file_that_cannot_be_written_adopts_nothing(
    tmp_path, monkeypatch
) -> None:
    _ledger(tmp_path, {"naming:.py:snake_case": _earned()})
    real = Path.write_text

    def read_only(self, *args, **kwargs):
        if self.name == "conventions.md":
            raise OSError("read-only file system")
        return real(self, *args, **kwargs)

    monkeypatch.setattr(Path, "write_text", read_only)

    assert apply_convention(tmp_path, "naming:.py:snake_case") is False


def test_a_pass_that_breaks_leaves_the_build_alone(tmp_path, monkeypatch) -> None:
    def broken(files):
        raise RuntimeError("bad path")

    monkeypatch.setattr(conventions, "candidates_from_files", broken)

    assert run_convention_pass(tmp_path, ["a.py"], GREEN, "b1") == (0, [])


def test_a_proposal_that_cannot_be_written_is_not_reported(
    tmp_path, monkeypatch
) -> None:
    _ledger(tmp_path, {"naming:.py:snake_case": _earned()})
    real = Path.write_text

    def read_only(self, *args, **kwargs):
        if self.parent.name == "_proposed":
            raise OSError("disk full")
        return real(self, *args, **kwargs)

    monkeypatch.setattr(Path, "write_text", read_only)

    assert promote(tmp_path) == []
