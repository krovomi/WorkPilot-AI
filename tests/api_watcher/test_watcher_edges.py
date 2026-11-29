"""Edges of the contract watcher: odd documents, rare changes, unreadable files, the CLI."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest
from api_watcher import (
    ApiField,
    BreakingChangeDetector,
    ChangeCategory,
    ChangeType,
    ContractChange,
    ContractDiff,
    ContractFormat,
    ContractParser,
    MigrationGuideGenerator,
)
from api_watcher import compare as compare_module
from api_watcher import consumers as consumers_module
from api_watcher import discover as discover_module
from api_watcher.__main__ import main as cli
from api_watcher.breaking_change_detector import type_change_category
from api_watcher.ci import commands
from api_watcher.compare import (
    RECORD,
    CompareReport,
    ContractReport,
    compare,
    load_record,
    resolve_base,
)
from api_watcher.consumers import (
    Registry,
    find_references,
    group,
    needles_for,
    parse_registry,
)
from api_watcher.guide import pr_section, render

BACKEND = Path(__file__).resolve().parents[2] / "apps" / "backend"
OPENAPI = ContractFormat.OPENAPI
GRAPHQL = ContractFormat.GRAPHQL
PROTOBUF = ContractFormat.PROTOBUF


def _parse(text: str, fmt: ContractFormat):
    return ContractParser().parse_string(text, fmt)


def _diff(old: str, new: str, fmt: ContractFormat) -> dict[str, ContractChange]:
    diff = BreakingChangeDetector().diff(_parse(old, fmt), _parse(new, fmt))
    return {c.path: c for c in diff.changes}


def _git(repo: Path, *args: str) -> str:
    return subprocess.run(
        ["git", *args], cwd=repo, check=True, capture_output=True, text=True
    ).stdout.strip()


@pytest.fixture(autouse=True)
def _no_default_branch(monkeypatch):
    monkeypatch.delenv("DEFAULT_BRANCH", raising=False)


@pytest.fixture
def repo(tmp_path):
    root = tmp_path / "repo"
    root.mkdir()
    _git(root, "init", "-q", "-b", "develop")
    _git(root, "config", "user.email", "t@example.test")
    _git(root, "config", "user.name", "t")
    (root / "README.md").write_text("x\n", encoding="utf-8")
    _git(root, "add", "-A")
    _git(root, "commit", "-q", "-m", "base")
    return root


class TestOpenApiParsing:
    def test_a_document_that_is_not_a_mapping_is_empty(self):
        contract = _parse("- a\n- b\n", OPENAPI)
        assert contract.endpoints == [] and contract.types == {}

    def test_a_document_neither_yaml_nor_json_is_empty(self):
        assert _parse("{a: [}", OPENAPI).endpoints == []

    def test_odd_paths_schemas_and_parameters(self):
        doc = {
            "openapi": "3.0.0",
            "paths": {
                "/bad": 3,
                "/orders": {
                    "post": {
                        "x-breaking-acknowledged": True,
                        "parameters": [
                            {"in": "query"},
                            {"$ref": "#/components/parameters/Limit"},
                            {
                                "name": "body",
                                "in": "body",
                                "required": True,
                                "schema": {"properties": {"item": {"type": "string"}}},
                            },
                            {
                                "name": "tags",
                                "in": "query",
                                "schema": {"type": ["string", "null"]},
                            },
                            {
                                "name": "ids",
                                "in": "query",
                                "schema": {"type": "array", "items": 3},
                            },
                            {
                                "name": "any",
                                "in": "query",
                                "schema": {
                                    "oneOf": [{"type": "integer"}, {"type": "string"}]
                                },
                            },
                        ],
                        "responses": {
                            "200": "ok",
                            "201": {"content": {"application/json": {}}},
                            "202": {
                                "description": "x",
                                "schema": {
                                    "properties": {"a": 1, "b": {"type": "string"}}
                                },
                            },
                        },
                    }
                },
            },
            "components": {
                "parameters": {
                    "Limit": {
                        "name": "limit",
                        "in": "query",
                        "schema": {"type": "integer"},
                        "x-breaking-acknowledged": True,
                    }
                },
                "schemas": {
                    "Bad": 3,
                    "Status": {
                        "type": "string",
                        "enum": ["a", "b"],
                        "x-breaking-acknowledged": True,
                    },
                    "Order": {
                        "properties": {
                            "id": {"type": "integer", "x-breaking-acknowledged": True}
                        }
                    },
                },
            },
        }
        contract = _parse(json.dumps(doc), OPENAPI)
        (endpoint,) = contract.endpoints
        assert endpoint.body_required and [f.name for f in endpoint.request_body] == [
            "item"
        ]
        types = {p.name: p.type for p in endpoint.parameters}
        assert types == {
            "limit": "integer",
            "tags": "string",
            "ids": "array<string>",
            "any": "oneOf<integer,string>",
        }
        assert endpoint.responses["200"] == [] and endpoint.responses["201"] == []
        assert [f.name for f in endpoint.responses["202"]] == ["b"]
        assert {
            "POST /orders",
            "POST /orders.params.limit",
            "Status",
            "Order.id",
        } <= contract.acknowledged
        assert contract.enums["Status"] == ["a", "b"]
        assert "Bad" not in contract.types


class TestGraphQlAndProtobufParsing:
    def test_a_whole_file_ack_and_a_type_ack(self):
        whole = _parse("# x-breaking-acknowledged\n\ntype A { a: Int }\n", GRAPHQL)
        assert "*" in whole.acknowledged
        one = _parse(
            "type B { b: Int }\n# x-breaking-acknowledged\ntype A { a: Int }\n", GRAPHQL
        )
        assert "A" in one.acknowledged and "B" not in one.acknowledged

    def test_an_unclosed_block_runs_to_the_end(self):
        assert [f.name for f in _parse("type A { a: Int", GRAPHQL).types["A"]] == ["a"]

    def test_proto_acks_options_and_reserved_ranges(self):
        proto = (
            'syntax = "proto3";\n'
            "// x-breaking-acknowledged\n"
            "message A {\n"
            "  option foo = 1;\n"
            "  // x-breaking-acknowledged\n"
            "  string name = 2;\n"
            "  reserved 3 to 4, 10 to max;\n"
            "}\n"
        )
        contract = _parse(proto, PROTOBUF)
        assert [f.name for f in contract.types["A"]] == ["name"]
        assert {"A", "A.name"} <= contract.acknowledged
        assert {"3", "4", "10", "1010"} <= contract.reserved["A"]


OPENAPI_OLD = """
openapi: 3.0.0
paths:
  /orders:
    get:
      parameters:
        - {name: page, in: query, schema: {type: string}}
        - {name: gone, in: query, schema: {type: string}}
      responses:
        "200":
          content: {application/json: {schema: {type: object, properties: {id: {type: string}, name: {type: string}}}}}
        "204":
          content: {application/json: {schema: {$ref: '#/components/schemas/Order'}}}
    post:
      requestBody:
        content: {application/json: {schema: {type: object, properties: {qty: {type: string}}}}}
      responses: {"201": {description: ok}}
components:
  schemas:
    Order:
      type: object
      properties:
        id: {type: string}
        note: {type: string}
    Old: {type: object, properties: {a: {type: string}}}
    Status: {type: string, enum: [a, b]}
"""

OPENAPI_NEW = """
openapi: 3.0.0
paths:
  /orders:
    get:
      parameters:
        - {name: page, in: query, schema: {type: boolean}}
      responses:
        "200":
          content: {application/json: {schema: {type: object, properties: {id: {type: string}}}}}
        "204": {description: none}
    post:
      requestBody:
        content: {application/json: {schema: {type: object, properties: {qty: {type: boolean}}}}}
      responses: {"201": {description: ok}}
  /invoices:
    get: {responses: {"200": {description: ok}}}
components:
  schemas:
    Order:
      type: object
      required: [id]
      properties:
        id: {type: string}
        note: {type: string, deprecated: true}
    New: {type: object, properties: {a: {type: string}}}
    Mode: {type: string, enum: [x]}
"""


class TestDetector:
    def test_openapi_changes_of_every_kind(self):
        changes = _diff(OPENAPI_OLD, OPENAPI_NEW, OPENAPI)
        kinds = {path: c.change_type for path, c in changes.items()}
        assert kinds["GET /invoices"] == ChangeType.ENDPOINT_ADDED
        assert kinds["GET /orders.params.page"] == ChangeType.PARAMETER_TYPE_CHANGED
        assert kinds["GET /orders.params.gone"] == ChangeType.PARAMETER_REMOVED
        assert kinds["POST /orders.body.qty"] == ChangeType.REQUEST_BODY_CHANGED
        assert kinds["GET /orders.responses.200.name"] == ChangeType.FIELD_REMOVED
        assert "GET /orders.responses.204.schema" not in kinds
        assert kinds["Old"] == ChangeType.TYPE_REMOVED
        assert kinds["New"] == ChangeType.TYPE_ADDED
        assert kinds["Order.id"] == ChangeType.FIELD_REQUIRED_ADDED
        assert kinds["Order.note"] == ChangeType.FIELD_DEPRECATED
        assert changes["Status"].change_type == ChangeType.TYPE_REMOVED
        assert changes["Mode"].change_type == ChangeType.TYPE_ADDED

    def test_graphql_arguments_nullability_and_enums_turned_types(self):
        old = (
            "type Post { id: ID }\n"
            "type User { name: String, posts(first: Int, after: String, gone: Int): [Post] }\n"
            "enum Color { RED }\n"
        )
        new = (
            "type Post { id: ID }\n"
            "type User { name: String!, posts(first: Int!, after: Int, extra: Int!): [Post] }\n"
            "type Color { red: Int }\n"
        )
        changes = _diff(old, new, GRAPHQL)
        assert (
            changes["User.posts.args.first"].change_type
            == ChangeType.PARAMETER_ADDED_REQUIRED
        )
        assert (
            changes["User.posts.args.extra"].change_type
            == ChangeType.PARAMETER_ADDED_REQUIRED
        )
        assert (
            changes["User.posts.args.after"].change_type
            == ChangeType.PARAMETER_TYPE_CHANGED
        )
        assert (
            changes["User.posts.args.gone"].change_type == ChangeType.PARAMETER_REMOVED
        )
        assert (
            "Color" not in changes
            or changes["Color"].change_type != ChangeType.TYPE_REMOVED
        )
        assert type_change_category(ApiField("a", "Int"), ApiField("a", "Int!")) is None

    def test_a_proto_enum_value_that_changed_number_breaks(self):
        old = 'syntax = "proto3";\nenum E { A = 0; B = 1; }\n'
        new = 'syntax = "proto3";\nenum E { A = 0; B = 2; }\n'
        change = _diff(old, new, PROTOBUF)["E.B"]
        assert change.change_type == ChangeType.ENUM_VALUE_REMOVED
        assert (change.old_value, change.new_value) == ("B=1", "B=2")

    def test_the_summary_names_each_category(self):
        diff = ContractDiff(
            changes=[
                ContractChange(
                    ChangeType.FIELD_DEPRECATED,
                    ChangeCategory.POTENTIALLY_BREAKING,
                    "a",
                    "d",
                ),
            ]
        )
        diff.count()
        assert not diff.has_breaking_changes
        assert diff.summary == "🟡 1 potentially breaking"


class TestCompare:
    def test_the_default_branch_variable_is_a_candidate(self, repo, monkeypatch):
        _git(repo, "branch", "trunk-x")
        _git(repo, "checkout", "-q", "-b", "feat")
        monkeypatch.setenv("DEFAULT_BRANCH", "trunk-x")
        assert resolve_base(repo)[1] == "trunk-x"

    def test_the_remote_head_is_a_candidate(self, repo):
        sha = _git(repo, "rev-parse", "HEAD")
        _git(repo, "update-ref", "refs/remotes/origin/release", sha)
        _git(
            repo,
            "symbolic-ref",
            "refs/remotes/origin/HEAD",
            "refs/remotes/origin/release",
        )
        _git(repo, "checkout", "-q", "-b", "feat")
        assert resolve_base(repo) == (sha, "release")

    def test_the_current_branch_is_no_target(self, repo):
        base, reason = resolve_base(repo)
        assert base == "" and reason.startswith("no target branch found")

    def test_an_invalid_base_is_not_checked(self, repo):
        assert compare(repo, base="--bad").unchecked == "invalid base"

    def test_files_outside_unreadable_or_unknown_are_skipped(self, repo, monkeypatch):
        sha = _git(repo, "rev-parse", "HEAD")
        (repo / "openapi.yaml").write_text("foo: bar\n", encoding="utf-8")
        (repo / "api.graphql").write_text("type A { a: Int }\n", encoding="utf-8")
        real = Path.read_text

        def read_text(self, *args, **kwargs):
            if self.name == "api.graphql":
                raise PermissionError("denied")
            return real(self, *args, **kwargs)

        monkeypatch.setattr(Path, "read_text", read_text)
        report = compare(
            repo,
            base=sha,
            files=["../openapi.yaml", "openapi.yaml", "api.graphql"],
            consumers=False,
        )
        assert report.contracts == [] and not report.unchecked

    def test_a_broken_record_is_no_record(self, tmp_path):
        (tmp_path / RECORD).write_text("{broken", encoding="utf-8")
        assert load_record(tmp_path) is None


class TestConsumers:
    def test_a_registry_without_a_list_is_an_error(self):
        assert parse_registry({"other": 1}) == (
            [],
            ["the registry has no 'consumers' list"],
        )
        assert parse_registry(None) == ([], [])

    def test_needles_of_rpcs_and_graphql_roots(self):
        assert needles_for("RPC users.Users/GetUser", {}) == ["GetUser"]
        assert needles_for("RPC users.Users/Go", {}) == []
        assert needles_for("QUERY orders", {}) == ["orders"]

    def test_skipped_linked_large_and_unreadable_files(self, tmp_path, monkeypatch):
        for name in ("a.ts", "b.ts", "c.ts", "skip.ts"):
            (tmp_path / name).write_text("fetch('/orders/' + id)\n", encoding="utf-8")
        try:
            (tmp_path / "link.ts").symlink_to(tmp_path / "a.ts")
        except (OSError, NotImplementedError):
            pass
        real = Path.read_text

        def read_text(self, *args, **kwargs):
            if self.name == "b.ts":
                raise PermissionError("denied")
            return real(self, *args, **kwargs)

        monkeypatch.setattr(Path, "read_text", read_text)
        (tmp_path / "c.ts").write_text("x" * 64, encoding="utf-8")
        monkeypatch.setattr(consumers_module, "MAX_FILE_BYTES", 40)
        found = find_references(
            tmp_path, {"GET /orders/{id}": ["/orders/"]}, {"skip.ts"}
        )
        assert found == {"GET /orders/{id}": ["a.ts"]}

    def test_the_walk_stops_at_the_file_cap(self, tmp_path, monkeypatch):
        for name in ("a.ts", "b.ts"):
            (tmp_path / name).write_text("fetch('/orders/')\n", encoding="utf-8")
        monkeypatch.setattr(consumers_module, "MAX_FILES", 1)
        found = find_references(tmp_path, {"k": ["/orders/"]}, set())
        assert len(found["k"]) == 1

    def test_files_without_an_owner_are_grouped_by_folder(self):
        out = group(["apps/web/a.ts", "main.go"], "api.yaml", Registry())
        assert out == [
            {"name": ".", "contact": "", "files": ["main.go"]},
            {"name": "apps", "contact": "", "files": ["apps/web/a.ts"]},
        ]


def _report(*changes: ContractChange, status: str = "changed") -> CompareReport:
    diff = ContractDiff(changes=list(changes))
    diff.count()
    entry = ContractReport("api.yaml", "openapi", status, diff=diff, text_delta=(2, 1))
    return CompareReport(base="abc", target="develop", contracts=[entry])


class TestGuides:
    def test_values_acknowledgements_and_unsupported_contracts(self):
        change = ContractChange(
            ChangeType.FIELD_TYPE_CHANGED,
            ChangeCategory.BREAKING,
            "Order.id",
            "changed",
            old_value="string",
            new_value="",
        )
        change.acknowledged = True
        text = render(_report(change))
        assert "(`string` → `∅`)" in text and "acknowledged in the contract" in text
        unsupported = render(_report(status="unsupported"))
        assert "Compared as text only (+2 / -1 lines)" in unsupported

    def test_the_pr_section_counts_additions(self, tmp_path):
        (tmp_path / RECORD).write_text(
            json.dumps(
                {
                    "target": "develop",
                    "contracts": [
                        {
                            "path": "api.yaml",
                            "format": "openapi",
                            "status": "changed",
                            "changes": [{"category": "non_breaking", "path": "GET /a"}],
                        }
                    ],
                }
            ),
            encoding="utf-8",
        )
        assert "🟢 1 addition(s)" in pr_section(tmp_path)

    def test_the_migration_guide_lists_potential_breaks_with_values(self):
        change = ContractChange(
            ChangeType.FIELD_TYPE_CHANGED,
            ChangeCategory.POTENTIALLY_BREAKING,
            "Order.id",
            "widened",
            old_value="int32",
            new_value="int64",
        )
        diff = ContractDiff(changes=[change])
        diff.count()
        guide = MigrationGuideGenerator().generate(diff).markdown
        assert "Potentially Breaking" in guide and "(`int32` → `int64`)" in guide


class TestCliDiscoverCi:
    def test_fail_on_potentially_and_a_summary_that_cannot_be_written(
        self, repo, tmp_path, capsys
    ):
        _git(repo, "checkout", "-q", "-b", "feat")
        assert (
            cli(
                [
                    "check",
                    "--project",
                    str(repo),
                    "--fail-on",
                    "potentially",
                    "--summary",
                    str(tmp_path),
                ]
            )
            == 0
        )
        assert "summary not written" in capsys.readouterr().err

    def test_the_cli_runs_as_a_module(self, tmp_path):
        out = subprocess.run(
            [sys.executable, "-m", "api_watcher", "check", "--project", str(tmp_path)],
            cwd=BACKEND,
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
        )
        assert out.returncode == 2 and "not a git repository" in out.stdout

    def test_unreadable_and_linked_files_are_not_contracts(self, tmp_path, monkeypatch):
        spec = tmp_path / "specs"
        spec.mkdir()
        (spec / "orders.yaml").write_text("openapi: 3.0.0\n", encoding="utf-8")
        try:
            (tmp_path / "openapi.yaml").symlink_to(spec / "orders.yaml")
        except (OSError, NotImplementedError):
            pass

        def refuse(self, *args, **kwargs):
            raise PermissionError("denied")

        monkeypatch.setattr(Path, "open", refuse)
        assert discover_module._head(spec / "orders.yaml") == ""
        assert discover_module.discover(tmp_path) == []

    def test_a_graphql_contract_gets_its_ci_step(self):
        ((name, command),) = commands(["schema.graphql"], "develop")
        assert name == "GraphQL schema.graphql" and "graphql" in command.lower()
