"""Rare paths of the architecture checks: walk state, inferred layers, unreadable files."""

from __future__ import annotations

from pathlib import Path

import pytest
from architecture.circular_detector import CircularDependencyDetector
from architecture.config import infer_architecture_config
from architecture.import_analyzer import ImportAnalyzer
from architecture.models import (
    ArchitectureConfig,
    BoundedContextConfig,
    ImportEdge,
    ImportGraph,
    LayerConfig,
    RulesConfig,
)
from architecture_drift.detector import DriftDetector


def _graph(edges: list[tuple[str, str]]) -> ImportGraph:
    return ImportGraph(
        edges=[ImportEdge(source_file=s, target_module=t) for s, t in edges]
    )


def _contexts() -> ArchitectureConfig:
    return ArchitectureConfig(
        rules=RulesConfig(),
        bounded_contexts=[
            BoundedContextConfig("orders", ["orders/*"], ["shared"]),
            BoundedContextConfig("billing", ["billing/*"]),
        ],
    )


class TestCycles:
    def test_a_node_reached_twice_is_walked_once(self):
        detector = CircularDependencyDetector(
            _graph([("a.py", "x.py"), ("a.py", "y.py"), ("y.py", "x.py")]),
            ArchitectureConfig(rules=RulesConfig()),
        )
        visited: set[str] = set()
        cycles: list[list[str]] = []
        detector._dfs_find_cycles(
            "a.py",
            {"a.py": {"x.py", "y.py"}, "y.py": {"x.py"}},
            visited,
            set(),
            [],
            cycles,
            50,
        )
        assert visited == {"a.py", "x.py", "y.py"} and cycles == []

    def test_nodes_left_on_the_stack_by_an_earlier_walk_are_not_cycles(self):
        detector = CircularDependencyDetector(
            _graph([]), ArchitectureConfig(rules=RulesConfig())
        )
        cycles: list[list[str]] = []
        detector._dfs_find_cycles("a", {"a": {"b"}}, set(), {"a"}, [], cycles, 50)
        detector._dfs_find_cycles("c", {"c": {"b"}}, set(), {"b"}, [], cycles, 50)
        assert cycles == []


class TestBoundedContexts:
    def test_unknown_files_shared_modules_and_unknown_targets_pass(self):
        graph = _graph(
            [
                ("scripts/run.py", "billing.api"),  # source in no context
                ("orders/a.py", "requests"),  # target in no context
                ("orders/b.py", "billing.shared.money"),  # through a shared module
                ("billing/c.py", "orders.shared"),  # not allowed for billing
            ]
        )
        violations = CircularDependencyDetector(
            graph, _contexts()
        ).check_bounded_context_violations()
        assert [(v.file, v.import_target) for v in violations] == [
            ("billing/c.py", "orders.shared")
        ]


class TestInferredConfig:
    def test_nestjs_layers_and_a_frontend_service_prefix(self, tmp_path):
        nest = infer_architecture_config(
            tmp_path, {"services": {"api": {"framework": "NestJS"}}}
        )
        assert [layer.name for layer in nest.layers][:1] and nest.inferred
        web = infer_architecture_config(
            tmp_path,
            {
                "detected_stack": "not a mapping",
                "services": {
                    "web": {
                        "type": "frontend",
                        "path": "apps/web",
                        "framework": "react",
                    }
                },
            },
        )
        assert any("apps/web/" in p for layer in web.layers for p in layer.patterns)

    def test_generic_layers_are_named_once(self, tmp_path):
        for folder in ("src/domain", "src/core"):
            (tmp_path / folder).mkdir(parents=True)
        config = infer_architecture_config(tmp_path, {})
        assert [layer.name for layer in config.layers].count("domain") == 1


class TestImports:
    def _analyzer(self, root: Path, layers=None) -> ImportAnalyzer:
        return ImportAnalyzer(
            root, ArchitectureConfig(rules=RulesConfig(), layers=layers or [])
        )

    def test_missing_unreadable_and_unparsed_files_are_skipped(
        self, tmp_path, monkeypatch
    ):
        (tmp_path / "a.py").write_text("import os\n", encoding="utf-8")
        (tmp_path / "b.py").write_text("import sys\n", encoding="utf-8")
        real = Path.read_text

        def read_text(self, *args, **kwargs):
            if self.name == "b.py":
                raise PermissionError("denied")
            return real(self, *args, **kwargs)

        monkeypatch.setattr(Path, "read_text", read_text)
        analyzer = self._analyzer(tmp_path)
        monkeypatch.setattr(analyzer, "_is_analyzable", lambda f: True)
        (tmp_path / "notes.txt").write_text("x", encoding="utf-8")
        graph = analyzer.analyze_imports(["a.py", "b.py", "gone.py", "notes.txt"])
        assert graph.files_analyzed == 1 and [e.target_module for e in graph.edges] == [
            "os"
        ]

    def test_a_relative_import_above_the_root_stops_at_the_root(self, tmp_path):
        analyzer = self._analyzer(tmp_path)
        assert analyzer._resolve_relative_import("a.py", "x", 3) == "x"
        assert analyzer._resolve_relative_import("pkg/sub/a.py", "x", 2) == "pkg.x"

    def test_an_import_is_known_by_its_layer_segment(self, tmp_path):
        layers = [LayerConfig(name="domain", patterns=["nothing/**"])]
        analyzer = self._analyzer(tmp_path, layers)
        layer_map = {layer.name: layer for layer in layers}
        assert (
            analyzer._resolve_import_to_layer("app.domain.user", "src/a.py", layer_map)
            == "domain"
        )
        assert analyzer._import_to_file_paths("./x", "src/a.ts")[0] == "src/x"


def test_an_explicit_baseline_path_wins(tmp_path):
    override = tmp_path / "b.json"
    assert DriftDetector().baseline_path(override) == override
    with pytest.raises(ValueError):
        DriftDetector().baseline_path()
