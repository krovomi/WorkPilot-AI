"""Release Train edges: the starts refused, the manual and failing flags, the
calendar warning, the rollbacks that cannot run a command, the actions refused."""

from __future__ import annotations

import sys
from datetime import UTC, datetime
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[2] / "apps" / "backend"
sys.path.insert(0, str(BACKEND))

from release_coordinator import runs  # noqa: E402
from release_coordinator.gates import StepResult  # noqa: E402
from release_coordinator.train import (  # noqa: E402
    Context,
    TrainError,
    _finish,
    drive,
    start,
    view,
)
from release_coordinator.train_file import Flag, Step, parse  # noqa: E402

TRAIN = """
environments:
  staging: {}
  production: {production: true}
services:
  - name: db
    external: true
  - name: auth
    depends_on: [db]
    deploy: {command: [./deploy.sh, "{version}"]}
    rollback: {command: [./rollback.sh, "{previous_version}"]}
  - name: api
    depends_on: [auth]
    deploy: {command: [./deploy.sh, "{version}"]}
flags:
  - {key: checkout, services: [auth], provider: manual}
  - {key: search, services: [api], provider: unleash, url: "https://flags.example.test", project: shop}
calendar:
  - {service: api, environment: staging, at: "2026-11-12T14:00:00Z", minutes: 60}
"""

NOW = datetime(2026, 11, 12, 14, 15, tzinfo=UTC)


class Steps:
    def __init__(self, failing: set[str] | None = None) -> None:
        self.calls: list[tuple[str, str]] = []
        self.failing = failing or set()

    def __call__(
        self, step: Step, *, folder: str, values: dict[str, str], **_: object
    ) -> StepResult:
        kind = "rollback" if step.command[:1] == ["./rollback.sh"] else "deploy"
        self.calls.append((values["service"], kind))
        if f"{values['service']}:{kind}" in self.failing:
            return StepResult("failed", detail="exit code 1", exit_code=1)
        return StepResult("passed")


class Flags:
    def __init__(self, answer: str = "done") -> None:
        self.calls: list[tuple[str, bool]] = []
        self.answer = answer

    def __call__(
        self, flag: Flag, on: bool, environment: str, env: object
    ) -> dict[str, object]:
        self.calls.append((flag.key, on))
        status = self.answer if isinstance(self.answer, str) else "done"
        return {
            "key": flag.key,
            "provider": flag.provider,
            "on": on,
            "status": status,
            "detail": "" if status == "done" else "provider said no",
        }


def _ctx(
    tmp_path: Path,
    text: str = TRAIN,
    steps: Steps | None = None,
    flags: Flags | None = None,
) -> Context:
    return Context(
        root=tmp_path,
        train=parse(text.encode()),
        step_runner=steps or Steps(),
        flag_switch=flags or Flags(),
        now=lambda: NOW,
    )


VERSIONS = {"auth": ("1.0.0", "1.1.0"), "api": ("2.0.0", "2.1.0")}


# --- the view and the start ------------------------------------------------


def test_the_view_names_a_cycle_and_a_service_without_deploy(tmp_path: Path) -> None:
    text = """
environments: {staging: {}}
services:
  - {name: a, depends_on: [b], deploy: {command: [./d.sh]}}
  - {name: b, depends_on: [a], deploy: {command: [./d.sh]}}
  - {name: c}
"""
    problems = view(_ctx(tmp_path, text))["problems"]
    assert problems[0]["code"] == "cycle"
    assert set(problems[0]["services"]) == {"a", "b"}
    assert {"code": "no_deploy", "service": "c"} in problems


@pytest.mark.parametrize(
    ("environment", "services", "message"),
    [
        ("qa", None, "no environment qa"),
        ("staging", ["ghost"], "no service ghost"),
    ],
)
def test_a_start_names_what_the_train_file_lacks(
    tmp_path: Path, environment: str, services: list[str] | None, message: str
) -> None:
    with pytest.raises(TrainError, match=message):
        start(_ctx(tmp_path), environment, VERSIONS, services=services)


def test_a_train_file_without_services_cannot_start(tmp_path: Path) -> None:
    with pytest.raises(TrainError, match="lists no service"):
        start(
            _ctx(tmp_path, "environments: {staging: {}}\nservices: []\n"), "staging", {}
        )


def test_a_cycle_or_a_missing_deploy_stops_the_start(tmp_path: Path) -> None:
    cycle = """
environments: {staging: {}}
services:
  - {name: a, depends_on: [b], deploy: {command: [./d.sh]}}
  - {name: b, depends_on: [a], deploy: {command: [./d.sh]}}
"""
    with pytest.raises(TrainError, match="form a cycle"):
        start(_ctx(tmp_path, cycle), "staging", {})
    missing = "environments: {staging: {}}\nservices: [{name: c}]\n"
    with pytest.raises(TrainError, match="c has no deploy command"):
        start(_ctx(tmp_path, missing), "staging", {})


def test_an_open_slot_of_a_service_left_out_is_a_warning(tmp_path: Path) -> None:
    run = start(_ctx(tmp_path), "staging", VERSIONS, services=["db", "auth"])
    assert run["warnings"] == [
        {"code": "calendar", "service": "api", "at": "2026-11-12T14:00:00+00:00"}
    ]
    # The slot of a service that ships is no warning.
    other = _ctx(tmp_path / "other")
    (tmp_path / "other").mkdir()
    assert start(other, "staging", VERSIONS)["warnings"] == []


# --- flags --------------------------------------------------------------------


def test_a_manual_flag_waits_for_the_person_then_the_train_goes_on(
    tmp_path: Path,
) -> None:
    flags = Flags()
    ctx = _ctx(tmp_path, flags=flags)
    run = drive(ctx, start(ctx, "staging", VERSIONS)["id"])
    run = drive(ctx, run["id"], "confirm", "db")
    assert run["status"] == "waiting"
    assert run["flags"][0] == {**run["flags"][0], "key": "checkout", "state": "waiting"}
    with pytest.raises(TrainError, match="no flag ghost"):
        drive(ctx, run["id"], "confirm", "flag:ghost")
    run = drive(ctx, run["id"], "confirm", "flag:checkout")
    assert run["status"] == "done", run["journal"]
    assert [f["state"] for f in run["flags"]] == ["on", "on"]
    assert flags.calls == [("checkout", True), ("search", True)]


def test_a_flag_that_does_not_go_on_blocks_until_a_retry(tmp_path: Path) -> None:
    flags = Flags("failed")
    ctx = _ctx(tmp_path, flags=flags)
    run = start(ctx, "staging", VERSIONS, services=["api"])
    run = drive(ctx, run["id"])
    assert run["status"] == "blocked"
    assert run["blocked"] == {
        "kind": "flag",
        "name": "search",
        "step": "flag",
        "detail": "provider said no",
    }
    flags.answer = "done"
    run = drive(ctx, run["id"], "retry")
    assert run["status"] == "done"
    assert [f["state"] for f in run["flags"]] == ["on"]


def test_a_flag_gone_from_the_train_file_is_passed_over(tmp_path: Path) -> None:
    ctx = _ctx(tmp_path)
    run = start(ctx, "staging", VERSIONS, services=["api"])
    ctx.train = parse(TRAIN.split("flags:")[0].encode() + b"calendar: []\n")
    run = drive(ctx, run["id"])
    assert run["status"] == "done"
    assert run["flags"][0]["state"] == "off"


@pytest.mark.parametrize(
    ("answer", "state", "journal"),
    [
        ("done", "off", "flag search off"),
        ("manual", "failed", "flag search to turn off by hand"),
        ("failed", "failed", "flag search could not be turned off: provider said no"),
    ],
)
def test_a_rollback_turns_the_flags_off_first(
    tmp_path: Path, answer: str, state: str, journal: str
) -> None:
    flags = Flags()
    ctx = _ctx(tmp_path, steps=Steps(), flags=flags)
    run = drive(ctx, start(ctx, "staging", VERSIONS, services=["api"])["id"])
    assert run["status"] == "done"
    # A done run cannot take an action; reopen it as if a later gate failed.
    run["status"] = "blocked"
    runs.save(tmp_path, run)
    flags.answer = answer
    run = drive(ctx, run["id"], "rollback", "api")
    assert run["flags"][0]["state"] == state
    assert any(entry["text"] == journal for entry in run["journal"]), run["journal"]
    assert flags.calls[-1] == ("search", False)
    # api has no rollback command in the train file.
    assert run["items"][0]["status"] == "rollback_failed"
    assert run["status"] == "rollback_failed"


# --- rollbacks and actions ----------------------------------------------------------


def test_an_external_service_is_rolled_back_by_hand(tmp_path: Path) -> None:
    steps = Steps({"auth:deploy"})
    ctx = _ctx(tmp_path, steps=steps)
    run = drive(ctx, start(ctx, "staging", VERSIONS)["id"])
    run = drive(ctx, run["id"], "confirm", "db")
    assert run["status"] == "blocked" and run["blocked"]["name"] == "auth"
    with pytest.raises(TrainError, match="api has not shipped"):
        drive(ctx, run["id"], "rollback", "api")
    run = drive(ctx, run["id"], "rollback", "db")
    statuses = {i["service"]: (i["status"], i["detail"]) for i in run["items"]}
    assert statuses["db"] == ("rolled_back", "external service: roll it back by hand")
    assert statuses["auth"][0] == "rolled_back"
    assert statuses["api"][0] == "skipped"
    assert ("auth", "rollback") in steps.calls


@pytest.mark.parametrize(
    ("action", "target", "message"),
    [
        ("retry", "", "nothing failed"),
        ("rollback", "", "name the service"),
        ("launch", "", "unknown action launch"),
        ("confirm", "flag:checkout", "not waiting for you"),
        ("confirm", "ghost", "no service ghost"),
    ],
)
def test_actions_that_do_not_fit_the_run_are_refused(
    tmp_path: Path, action: str, target: str, message: str
) -> None:
    ctx = _ctx(tmp_path)
    run = start(ctx, "staging", VERSIONS)
    with pytest.raises(TrainError, match=message):
        drive(ctx, run["id"], action, target)


def test_an_ended_run_takes_no_action(tmp_path: Path) -> None:
    ctx = _ctx(tmp_path)
    run = drive(ctx, start(ctx, "staging", VERSIONS)["id"], "abort")
    assert run["status"] == "aborted"
    with pytest.raises(TrainError, match="this run is over"):
        drive(ctx, run["id"])


def test_a_run_with_an_unreadable_start_counts_no_minutes(tmp_path: Path) -> None:
    ctx = _ctx(tmp_path)
    run = start(ctx, "staging", VERSIONS)
    run["startedAt"] = "not a date"
    _finish(ctx, run, "aborted")
    assert runs.history(tmp_path)[0]["minutes"] == 0.0
