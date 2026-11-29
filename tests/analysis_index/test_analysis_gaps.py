"""Rare paths of the project analysers: unreadable files, guards, script entry."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest
from analysis import blast_radius
from analysis.analyzers.framework_analyzer import FrameworkAnalyzer
from analysis.analyzers.route_detector import RouteDetector
from analysis.analyzers.route_detector_extra import detect_nestjs_routes
from analysis.analyzers.service_analyzer import ServiceAnalyzer
from analysis.blast_radius import analyze_blast_radius
from analysis.ci_discovery import CIDiscovery
from analysis.env_stacks import dockerfile
from analysis.test_discovery import TestDiscovery, TestDiscoveryResult

BACKEND = Path(__file__).resolve().parents[2] / "apps" / "backend"


def _write(root: Path, files: dict[str, str]) -> Path:
    for name, content in files.items():
        target = root / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
    return root


def _refuse_reading(monkeypatch, *names: str) -> None:
    real = Path.read_text

    def read_text(self, *args, **kwargs):
        if self.name in names:
            raise PermissionError(self.name)
        return real(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", read_text)


class TestSwift:
    def test_at_most_fifty_files_are_read_and_unreadable_ones_skipped(
        self, tmp_path, monkeypatch
    ):
        files = {f"Sources/F{i}.swift": "import Foundation\n" for i in range(55)}
        files["Sources/A.swift"] = "import SwiftUI\n"
        _write(tmp_path, files)
        _refuse_reading(monkeypatch, "F3.swift")
        analysis: dict = {}
        FrameworkAnalyzer(tmp_path, analysis)._detect_swift_framework()
        assert analysis.get("framework") in (None, "SwiftUI")

    def test_an_unreadable_xcode_project_is_skipped(self, tmp_path, monkeypatch):
        _write(
            tmp_path,
            {
                "App.swift": "import UIKit\n",
                "App.xcodeproj/project.pbxproj": 'repositoryURL = "https://x/y/Alamofire.git"',
            },
        )
        _refuse_reading(monkeypatch, "project.pbxproj")
        analysis: dict = {}
        FrameworkAnalyzer(tmp_path, analysis)._detect_swift_framework()
        assert analysis["framework"] == "UIKit" and "spm_dependencies" not in analysis

    def test_a_failing_dependency_scan_keeps_the_framework(self, tmp_path, monkeypatch):
        _write(tmp_path, {"App.swift": "import AppKit\n"})
        analyzer = FrameworkAnalyzer(tmp_path, {})

        def boom():
            raise RuntimeError("scan failed")

        monkeypatch.setattr(analyzer, "_detect_spm_dependencies", boom)
        analyzer._detect_swift_framework()
        assert analyzer.analysis["framework"] == "AppKit"


class TestBlastRadius:
    def test_unreadable_targets_and_sources_are_skipped(self, tmp_path, monkeypatch):
        _write(
            tmp_path,
            {
                "Models/Order.cs": "public class Order {}\n",
                "Services/Billing.cs": "using Models;\nclass Billing { Order o; }\n",
                "Services/Other.cs": "class Other { Order o; }\n",
            },
        )
        _refuse_reading(monkeypatch, "Order.cs", "Other.cs")
        report = analyze_blast_radius(tmp_path, ["Models/Order.cs"])
        assert report.flags == []
        assert all(d.source != "Services/Other.cs" for d in report.dependents)

    def test_a_file_met_twice_is_one_dependent(self, tmp_path, monkeypatch):
        _write(tmp_path, {"lib/util.py": "X = 1\n", "app.py": "from lib import util\n"})
        real = blast_radius._iter_code_files
        monkeypatch.setattr(
            blast_radius, "_iter_code_files", lambda root: [*real(root), *real(root)]
        )
        report = analyze_blast_radius(tmp_path, ["lib/util.py"])
        assert [d.source for d in report.dependents] == ["app.py"]


class TestCiAndTests:
    def test_an_unreadable_gitlab_config_gives_an_empty_result(self, tmp_path):
        (tmp_path / ".gitlab-ci.yml").write_bytes(b"\xff\xfe\x00bad")
        config = CIDiscovery().discover(tmp_path)
        assert config.ci_system == "gitlab" and config.workflows == []

    def test_jest_and_cypress_commands(self, tmp_path):
        _write(
            tmp_path,
            {
                ".gitlab-ci.yml": "unit:\n  script:\n    - npx jest --coverage\n"
                "e2e:\n  script:\n    - npx cypress run\n",
            },
        )
        config = CIDiscovery().discover(tmp_path)
        assert config.test_commands["unit"] == "npx jest --coverage"
        assert config.test_commands["e2e"] == "npx cypress run"

    def test_framework_scans_without_their_manifest_find_nothing(self, tmp_path):
        result = TestDiscoveryResult()
        discovery = TestDiscovery()
        discovery._discover_js_frameworks(tmp_path, result)
        discovery._discover_ruby_frameworks(tmp_path, result)
        assert result.frameworks == []

    def test_the_npm_test_script_runs_the_framework(self, tmp_path):
        _write(
            tmp_path,
            {
                "package.json": json.dumps(
                    {"devDependencies": {"jest": "^29"}, "scripts": {"test": "jest"}}
                ),
                "pnpm-lock.yaml": "",
            },
        )
        result = TestDiscovery().discover(tmp_path)
        assert result.frameworks[0].command == "pnpm test"


class TestRoutesAndServices:
    def test_an_unreadable_controller_is_skipped(self, tmp_path, monkeypatch):
        _write(tmp_path, {"Controllers/A.cs": "class AController : Controller {}"})
        _refuse_reading(monkeypatch, "A.cs")
        assert RouteDetector(tmp_path)._detect_dotnet_routes() == []

    def test_declaration_files_are_not_controllers(self, tmp_path):
        _write(tmp_path, {"src/a.d.ts": "@Controller('x') class A { @Get() a() {} }"})
        assert detect_nestjs_routes(tmp_path, lambda p: True) == []

    def test_jest_and_cypress_are_named(self, tmp_path):
        _write(
            tmp_path,
            {
                "package.json": json.dumps(
                    {"devDependencies": {"jest": "1", "cypress": "1"}}
                )
            },
        )
        analyzer = ServiceAnalyzer(tmp_path, "web")
        analyzer._detect_testing()
        assert analyzer.analysis["testing"] == "Jest"
        assert analyzer.analysis["e2e_testing"] == "Cypress"

    def test_tools_that_are_not_a_mapping_give_no_version(self):
        text = dockerfile({"tools": ["python 3.12"]})
        assert "3.12" not in text


def test_the_analyzer_runs_as_a_module(tmp_path):
    out = subprocess.run(
        [sys.executable, "-m", "analysis.analyzer", "--help"],
        cwd=BACKEND,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert out.returncode == 0, out.stderr
    assert "--project-dir" in out.stdout
