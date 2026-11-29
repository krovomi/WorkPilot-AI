"""Release notes, flag calls and the version engine at their edges."""

from __future__ import annotations

import importlib
import sys
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[2] / "apps" / "backend"
sys.path.insert(0, str(BACKEND))

from release_coordinator import notes  # noqa: E402
from release_coordinator.flags import FlagError, build_request, switch  # noqa: E402
from release_coordinator.notes import rule_notes, summary  # noqa: E402
from release_coordinator.release_engine import (  # noqa: E402
    BumpType,
    ReleaseEngine,
    SemVer,
    ServiceRelease,
)
from release_coordinator.train_file import Flag  # noqa: E402

# --- notes -----------------------------------------------------------------------------


def test_a_plan_without_changes_says_so() -> None:
    plan = {"services": [{"name": "api", "bumpType": "none"}]}
    assert rule_notes(plan, "v2") == "# v2\n\nNo service changes in this release.\n"
    assert summary(plan, ask=lambda prompt, project_dir: "never asked") == ""


def test_a_major_release_puts_breaking_entries_first() -> None:
    plan = {
        "services": [
            {
                "name": "api",
                "bumpType": "major",
                "currentVersion": "1.4.0",
                "nextVersion": {"major": 2, "minor": 0, "patch": 0},
                "changelogEntries": [
                    "- drop the v1 routes! (feat)",
                    "- tidy the logs (chore)",
                    "free text without a type",
                ],
            }
        ]
    }
    markdown = rule_notes(plan, "Release")
    assert "## api 1.4.0 → 2.0.0 (major)" in markdown
    breaking = markdown.index("### Breaking changes")
    other = markdown.index("### Other changes")
    assert breaking < other
    assert "- drop the v1 routes!" in markdown[breaking:other]
    assert "- tidy the logs" in markdown[other:]
    assert "- free text without a type" in markdown[other:]


def test_a_version_that_is_neither_text_nor_parts_is_empty() -> None:
    assert notes._version(None) == ""
    assert notes._version(3) == "3"


CHANGED = {
    "services": [
        {
            "name": "api",
            "bumpType": "minor",
            "currentVersion": "1.0.0",
            "nextVersion": "1.1.0",
            "changelogEntries": ["- add search (feat)"],
        }
    ]
}


def test_no_model_gives_no_paragraph() -> None:
    def no_model(prompt: str, project_dir: str | None) -> str:
        raise RuntimeError("no provider configured")

    assert summary(CHANGED, ask=no_model) == ""


def test_the_paragraph_is_asked_through_the_oneshot_completion(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    oneshot = importlib.import_module("core.oneshot")
    seen: dict = {}

    async def fake(prompt, **kwargs):
        seen.update(kwargs)
        return "Search lands in the API."

    monkeypatch.setattr(oneshot, "oneshot_completion", fake)
    assert summary(CHANGED, "/repo") == "Search lands in the API."
    assert seen["project_dir"] == "/repo" and seen["max_turns"] == 1


# --- flags -----------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("flag", "env", "message"),
    [
        (
            Flag(key="f", services=["a"], provider="unleash"),
            {"UNLEASH_API_TOKEN": "t"},
            "needs the provider's url",
        ),
        (
            Flag(key="f", services=["a"], provider="launchdarkly"),
            {"LAUNCHDARKLY_API_TOKEN": "t"},
            "needs its LaunchDarkly project",
        ),
        (
            Flag(key="checkout", services=["a"], provider="configcat"),
            {"CONFIGCAT_API_USER": "u", "CONFIGCAT_API_PASSWORD": "p"},
            "needs its ConfigCat config id",
        ),
    ],
)
def test_a_flag_missing_its_coordinates_is_refused(
    flag: Flag, env: dict[str, str], message: str
) -> None:
    with pytest.raises(FlagError, match=message):
        build_request(flag, True, "production", env)


def test_a_configcat_setting_id_needs_no_config_id() -> None:
    flag = Flag(key="1234", services=["a"], provider="configcat")
    request = build_request(
        flag,
        True,
        "production",
        {"CONFIGCAT_API_USER": "u", "CONFIGCAT_API_PASSWORD": "p"},
    )
    assert request is not None and "configId" not in request.url


def test_a_manual_flag_is_left_to_the_person_and_a_2xx_is_done() -> None:
    def never(request: object) -> int:  # pragma: no cover - must not be called
        raise AssertionError("a manual flag sends nothing")

    manual = Flag(key="f", services=["a"], provider="manual")
    assert switch(manual, True, "staging", {}, sender=never)["status"] == "manual"
    unleash = Flag(
        key="f", services=["a"], provider="unleash", url="https://flags.example.test"
    )
    answer = switch(
        unleash, True, "staging", {"UNLEASH_API_TOKEN": "t"}, sender=lambda r: 204
    )
    assert answer == {
        "key": "f",
        "provider": "unleash",
        "on": True,
        "status": "done",
        "detail": "",
        "httpStatus": 204,
    }


# --- the version engine ------------------------------------------------------------------


def test_each_bump_moves_the_right_part() -> None:
    version = SemVer.parse("v1.2.3")
    assert str(version.bump(BumpType.MAJOR)) == "2.0.0"
    assert str(version.bump(BumpType.PATCH)) == "1.2.4"
    assert str(version.bump(BumpType.NONE)) == "1.2.3"
    assert str(SemVer.parse("next")) == "0.0.0"


@pytest.mark.parametrize(
    ("commits", "bump"),
    [
        (["feat!: drop v1"], BumpType.MAJOR),
        (["fix: null check"], BumpType.PATCH),
        (["docs: typo"], BumpType.NONE),
    ],
)
def test_the_bump_follows_the_commits(commits: list[str], bump: BumpType) -> None:
    assert ReleaseEngine().determine_bump(commits) == bump


def test_services_are_ordered_after_their_dependencies() -> None:
    services = [
        ServiceRelease(name="web", dependencies=["api"]),
        ServiceRelease(name="api", dependencies=["db", "external-cache"]),
        ServiceRelease(name="db"),
    ]
    plan = ReleaseEngine().plan_release(services)
    assert [s.name for s in plan.services] == ["db", "api", "web"]
