"""REA's launcher, pin, runner, exposure and API readers on the answers they cannot use."""

from __future__ import annotations

import importlib
import json
from pathlib import Path

import pytest
from rea import Pin, ReaLauncher, ReaRun, run_rea
from rea.artifacts import Artifact
from rea.exposure import audit
from rea.locate import installed_entry, pick_node
from rea.managed_api import UNKNOWN, ApiDiff, _name, public_api_diff, visible_members
from rea.node_installs import NodeInstall
from rea.pin import node_satisfies
from rea.runner import _parse

PIN = Pin(package="rea-agents", version="6.9.0", node=("^22.23.4",))
LAUNCHER = ReaLauncher(
    argv=("node", "rea.mjs"),
    source="installed",
    node_version="22.23.4",
    version="6.9.0",
)


def _entry(root: Path, package_json: str) -> Path:
    entry = root / "node_modules" / "rea-agents" / "scripts" / "rea.mjs"
    entry.parent.mkdir(parents=True)
    entry.write_text("", encoding="utf-8")
    (entry.parent.parent / "package.json").write_text(package_json, encoding="utf-8")
    (root / "rea.cmd").write_text("@node ...", encoding="utf-8")
    return root / "rea.cmd"


@pytest.mark.parametrize(
    "package_json",
    ["{broken", json.dumps({"name": "not-rea", "version": "6.9.0"}), "[1]"],
)
def test_a_package_that_is_not_the_pinned_rea_is_not_used(tmp_path, package_json):
    assert installed_entry(str(_entry(tmp_path, package_json)), PIN) is None


def test_a_managed_node_is_checked_and_never_the_paths_one_again(
    tmp_path: Path, monkeypatch
):
    path_node = tmp_path / "bin" / "node"
    path_node.parent.mkdir()
    path_node.write_text("", encoding="utf-8")
    managed = tmp_path / "fnm" / "node"
    managed.parent.mkdir()
    managed.write_text("", encoding="utf-8")
    versions = {str(path_node): "20.0.0", str(managed): "22.24.0"}
    asked: list[str] = []

    def version_of(node: str) -> str | None:
        asked.append(node)
        return versions.get(node)

    monkeypatch.setattr(
        importlib.import_module("rea.locate"), "node_version", version_of
    )
    installs = [
        NodeInstall(
            path=str(tmp_path / "old" / "node"), version=(18, 0, 0), manager="nvm"
        ),
        NodeInstall(path=str(path_node), version=(22, 30, 0), manager="nvm"),
        NodeInstall(path=str(managed), version=(22, 24, 0), manager="fnm"),
    ]

    assert pick_node(str(path_node), PIN, installs) == (str(managed), "22.24.0", "fnm")
    # The too-old install and the PATH's own binary under another name are not run.
    assert asked == [str(path_node), str(managed)]


def test_a_range_the_pin_cannot_read_is_passed_over():
    assert node_satisfies("22.24.0", ["~22.0.0", "^22.23.4"]) is True
    assert node_satisfies("22.24.0", ["22"]) is False


def test_output_that_is_not_one_json_object_has_no_result():
    assert _parse("progress… {broken") == (None, None)
    assert _parse('{"normalized_result": [1], "evidence_id": 7}') == (None, None)


def test_a_launcher_that_cannot_start_is_a_failure(tmp_path: Path):
    missing = ReaLauncher(
        argv=(str(tmp_path / "no-node"), "rea.mjs"),
        source="installed",
        node_version="22.23.4",
        version="6.9.0",
    )
    target = tmp_path / "dist"
    target.mkdir()

    run = run_rea("inspect-electron-fuses", [target], launcher=missing)

    assert not run.ok and run.error == "failed" and run.launcher is missing


def test_an_exposure_report_keeps_only_readable_checks_up_to_its_cap(tmp_path: Path):
    target = tmp_path / "dist"
    target.mkdir()
    checks = ["not a check", *({"id": f"c{n}", "status": "safe"} for n in range(45))]

    def run(command, positionals, options=None, **kwargs) -> ReaRun:
        return ReaRun(ok=True, exit_code=0, result={"checks": checks})

    report = audit(
        tmp_path,
        launcher=LAUNCHER,
        artifacts=[Artifact(path=target.resolve(), kind="web")],
        runner=run,
    )

    kept = report.artifacts[0].checks
    assert len(kept) == 40 and kept[0]["id"] == "c0"


TYPE = "0x02000002"


def _inspection(types: list, methods: list | None = None) -> dict:
    return {"types": types, "methods": methods or [], "fields": []}


@pytest.mark.parametrize(
    "types",
    [
        [{"token": 7, "flags": 1}],
        [{"token": TYPE, "flags": "public"}],
    ],
)
def test_a_type_table_rea_could_not_name_is_unreadable(types):
    assert visible_members(_inspection(types)) is None


def test_a_member_row_that_is_not_an_object_is_unreadable():
    assert visible_members(_inspection([], ["0x06000001"])) is None


def test_a_member_of_an_unknown_or_looping_type_is_not_public():
    method = {"token": "0x06000001", "flags": 6, "declaring_type_token": "0x0200000F"}
    assert visible_members(_inspection([], [method])) == set()

    looping = [
        {"token": "A", "flags": 2, "enclosing_type_token": "B"},
        {"token": "B", "flags": 2, "enclosing_type_token": "A"},
    ]
    method["declaring_type_token"] = "A"
    assert visible_members(_inspection(looping, [method])) == set()


def test_a_member_rea_did_not_identify_is_named_with_a_question_mark():
    assert _name(None) == "?"
    assert _name({"name": "Run"}) == "?.Run"


def test_a_diff_serialises_whole():
    assert ApiDiff(status="compatible", public_members=2).to_dict() == {
        "status": "compatible",
        "breaking": [],
        "added": [],
        "unknown": "",
        "public_members": 2,
    }


def test_a_comparison_row_that_is_not_an_object_is_unknown(tmp_path: Path):
    side = {
        "coverage": {"state": "complete"},
        "metadata": {"status": "complete"},
        "selection": None,
        **_inspection([]),
    }
    answers = [
        side,
        side,
        {"coverage": {"status": "complete-within-inputs"}, "methods": ["?"]},
    ]

    def runner(command, paths, **_):
        return ReaRun(ok=True, exit_code=0, result=answers.pop(0))

    result = public_api_diff(
        tmp_path / "a.dll", tmp_path / "b.dll", launcher=LAUNCHER, runner=runner
    )

    assert result.status == UNKNOWN
    assert result.unknown == "REA's comparison is unreadable"
