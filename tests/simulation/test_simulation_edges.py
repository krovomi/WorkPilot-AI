"""Plan rehearsal in the cases `test_plan_rehearsal.py` does not walk.

Contracts that are skipped (ignored folders, other schema files, not OpenAPI,
too large, unreadable, paths of the wrong shape), schemas sampled through
examples, unions, nullable types, remote and broken references, Swagger 2
responses and a status the contract does not declare; commands whose package
scripts cannot be read; a subtask listed twice, a folder named as a file, a
step with no verification and an API check against a contract the step itself
updates; and the engine over a git that fails or a walk that runs out of time.
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest
from simulation import engine as sim_engine
from simulation import rehearse_spec
from simulation import snapshot as sim_snapshot
from simulation.api_mocks import build_index, mock, sample
from simulation.plan_rehearsal import Finding, rehearse
from simulation.snapshot import Snapshot, SnapshotError, read_snapshot
from simulation.toolchains import check_command


def _reader(files: dict[str, str]):
    return lambda path: files.get(path)


OPENAPI = {
    "openapi": "3.0.0",
    "paths": {
        "orders/{id}": {
            "x-internal": True,
            "parameters": [],
            "get": {"responses": {"200": {"$ref": "#/components/responses/Order"}}},
            "delete": {"responses": {"204": {"description": "gone"}}},
        },
        "/legacy": "not an operation map",
    },
    "components": {
        "responses": {
            "Order": {
                "content": {
                    "application/json": {
                        "schema": {
                            "type": "object",
                            "properties": {
                                "id": {"type": "string", "example": "o-42"},
                                "state": {
                                    "oneOf": [{"type": "string"}, {"type": "integer"}]
                                },
                                "note": {"type": ["null", "string"]},
                                "blob": {"type": "unknown"},
                            },
                        }
                    }
                }
            }
        }
    },
}

SWAGGER = {
    "swagger": "2.0",
    "paths": {
        "/carts": {
            "get": {"responses": {"default": {"schema": {"type": "integer"}}}},
        }
    },
}


@pytest.fixture
def index():
    files = {
        "api/openapi.json": json.dumps(OPENAPI),
        "api/swagger.json": json.dumps(SWAGGER),
        "node_modules/pkg/openapi.json": json.dumps(OPENAPI),
        "proto/orders.proto": "syntax = 'proto3';",
        "api/not-openapi.json": json.dumps({"name": "package"}),
        "api/api-empty.json": "",
        "api/broken-swagger.yaml": "swagger: [unclosed",
        "api/openapi-nopaths.json": json.dumps({"openapi": "3.0.0", "paths": []}),
    }
    return build_index(set(files), _reader(files))


def test_contracts_that_are_not_usable_are_skipped(index) -> None:
    assert index.contracts == ["api/openapi.json", "api/swagger.json"]
    assert index.other_schemas == ["proto/orders.proto"]
    assert index.empty is False
    methods = sorted((op.method, op.template) for op in index.operations)
    assert methods == [
        ("DELETE", "orders/{id}"),
        ("GET", "/carts"),
        ("GET", "orders/{id}"),
    ]


def test_a_referenced_response_is_sampled_through_its_schema(index) -> None:
    result = mock(index, "GET", "http://localhost/orders/42", None)
    assert result.strategy == "schema_based" and result.finding is None
    assert json.loads(result.body) == {
        "id": "o-42",
        "state": "string",
        "note": "string",
        "blob": None,
    }


def test_a_swagger_default_response_answers_any_status(index) -> None:
    result = mock(index, "GET", "/carts", 201)
    assert (result.status_code, result.body) == (201, "0")


def test_the_root_operation_without_a_schema_answers_an_empty_body() -> None:
    contract = {
        "openapi": "3.0.0",
        "paths": {"": {"get": {"responses": {"200": "described elsewhere"}}}},
    }
    files = {"openapi.json": json.dumps(contract)}
    index = build_index(set(files), _reader(files))
    result = mock(index, "GET", "/", None)
    assert (result.status_code, result.body, result.finding) == (200, "", None)


def test_references_that_cannot_be_followed_sample_nothing() -> None:
    assert sample({"$ref": "https://example.invalid/schema.json"}, {}) is None
    assert sample({"$ref": "#/components/schemas/Gone"}, {"components": {}}) is None


def test_an_empty_index_is_empty() -> None:
    assert build_index(set(), _reader({})).empty is True


# ── commands ─────────────────────────────────────────────────────────────────


def test_package_scripts_that_cannot_be_read_are_not_judged() -> None:
    snapshot = Snapshot(ref="HEAD", files={"package.json", "web/package.json"})
    unknown = _reader({})  # created by an earlier subtask
    assert check_command("npm run lint", snapshot, unknown) == []
    broken = _reader({"package.json": "[1, 2]", "web/package.json": "{ no"})
    assert check_command("npm run lint", snapshot, broken) == []
    assert check_command("cd web && pnpm run lint", snapshot, broken) == []


@pytest.mark.parametrize(
    ("command", "codes"),
    [
        ("npm t", ["command_script_missing"]),
        ("npm ci", []),  # npm's own command
        ("npm --prefix web", []),
        ("npm", []),
        ("CI=1 FORCE_COLOR=0", []),
        ("echo 'unterminated", []),
    ],
)
def test_what_a_js_command_runs(command, codes) -> None:
    files = {"package.json": json.dumps({"scripts": {"build": "tsc"}})}
    snapshot = Snapshot(ref="HEAD", files=set(files))
    assert [f.code for f in check_command(command, snapshot, _reader(files))] == codes


def test_manifests_in_other_or_ignored_folders_do_not_count() -> None:
    snapshot = Snapshot(
        ref="HEAD",
        files={"api/go.mod", "web/node_modules/x/go.mod", "web/main.go"},
    )
    codes = [f.code for f in check_command("cd web && go test", snapshot, _reader({}))]
    assert codes == ["command_manifest_missing"]


# ── the walk ─────────────────────────────────────────────────────────────────


def _sub(sub_id: str, **fields) -> dict:
    return {"id": sub_id, "description": sub_id, **fields}


def _walk(plan: dict, files: dict[str, str]):
    snapshot = Snapshot(ref="HEAD", files=set(files))
    read = _reader(files)
    return rehearse(plan, snapshot, read, build_index(snapshot.files, read))


def test_a_repeated_id_a_folder_and_no_verification_are_reported() -> None:
    plan = {
        "phases": [
            {
                "phase": 1,
                "name": "one",
                "subtasks": [
                    _sub("1.1", files_to_modify=["src"]),
                    _sub("1.1", verification="run it"),
                ],
            }
        ]
    }
    walk = _walk(plan, {"src/app.py": ""})
    first, second = walk.steps
    assert [f.code for f in first.findings] == ["path_is_directory", "no_verification"]
    assert [f.code for f in second.findings] == ["no_files", "no_verification"]
    assert [f.code for f in walk.plan_findings] == ["subtask_duplicate_id"]


def test_an_api_check_against_the_contract_the_step_updates_is_only_info() -> None:
    contract = {"openapi": "3.0.0", "paths": {"/orders": {"get": {"responses": {}}}}}
    files = {"openapi.json": json.dumps(contract)}
    plan = {
        "phases": [
            {
                "phase": 1,
                "name": "api",
                "subtasks": [
                    _sub(
                        "1.1",
                        files_to_modify=["openapi.json"],
                        verification={
                            "type": "api",
                            "url": "/orders",
                            "expect_status": 200,
                        },
                    ),
                    _sub(
                        "1.2",
                        files_to_modify=["openapi.json"],
                        verification={"type": "api", "url": "/carts"},
                    ),
                ],
            }
        ]
    }
    walk = _walk(plan, files)
    levels = {f.code: f.level for step in walk.steps for f in step.findings}
    assert levels == {
        "api_status_undeclared": "info",
        "api_endpoint_undeclared": "info",
    }


def test_a_message_whose_params_are_missing_is_its_template() -> None:
    assert Finding("warning", "timeout").message.startswith("The rehearsal")


# ── snapshot and engine ──────────────────────────────────────────────────────


def test_a_git_that_cannot_start_is_a_snapshot_error(tmp_path, monkeypatch):
    def refuse(*_args, **_kwargs):
        raise OSError("git is not installed")

    monkeypatch.setattr(sim_snapshot.subprocess, "run", refuse)
    with pytest.raises(SnapshotError, match="git ls-tree failed"):
        read_snapshot(tmp_path)


def _repo(tmp_path: Path) -> Path:
    for args in (["init", "-q"], ["config", "user.email", "t@example.invalid"]):
        subprocess.run(["git", *args], cwd=tmp_path, check=True, capture_output=True)
    subprocess.run(["git", "config", "user.name", "t"], cwd=tmp_path, check=True)
    (tmp_path / "app.py").write_text("print('hi')\n", encoding="utf-8")
    subprocess.run(["git", "add", "."], cwd=tmp_path, check=True)
    subprocess.run(["git", "commit", "-q", "-m", "init"], cwd=tmp_path, check=True)
    return tmp_path


def test_the_reader_answers_only_tracked_files_and_survives_git(tmp_path, monkeypatch):
    repo = _repo(tmp_path)
    read = sim_engine._tracked_reader(repo, "HEAD", {"app.py"})
    assert read("planned.py") is None
    assert read("app.py") == "print('hi')\n"

    def refuse(*_args, **_kwargs):
        raise OSError("git is not installed")

    monkeypatch.setattr(sim_engine.subprocess, "run", refuse)
    fresh = sim_engine._tracked_reader(repo, "HEAD", {"app.py"})
    assert fresh("app.py") is None


def test_a_walk_out_of_time_and_no_cost_estimator(tmp_path, monkeypatch) -> None:
    repo = _repo(tmp_path)
    spec = tmp_path / "spec"
    spec.mkdir()
    plan = {"phases": [{"phase": 1, "name": "x", "subtasks": [_sub("1.1")]}]}
    (spec / "implementation_plan.json").write_text(json.dumps(plan), encoding="utf-8")
    monkeypatch.setitem(sys.modules, "cost_intelligence.estimator", None)

    result = rehearse_spec(repo, spec, timeout_s=-1)

    assert result["costEstimate"] is None
    assert [s["status"] for s in result["steps"]] == ["skipped"]
    assert "timeout" in [f["code"] for f in result["planFindings"]]
