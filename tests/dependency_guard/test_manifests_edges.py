"""Manifests edges: odd entries in each ecosystem's file are skipped, never read as packages."""

from __future__ import annotations

import json

import pytest
from dependency_guard.manifests import parse_manifest


def _names(path: str, text: str) -> set[str]:
    return {p.name for p in parse_manifest(path, text)}


def test_npm_entries_without_a_version_text_and_a_manifest_that_is_a_list():
    assert _names(
        "package.json", json.dumps({"dependencies": {"left-pad": 1, "react": "^18"}})
    ) == {"react"}
    assert _names("package.json", "[]") == set()


def test_a_requirement_that_does_not_start_with_a_name_is_skipped():
    assert _names("requirements.txt", "[extra]\nrequests==2.32\n") == {"requests"}


def test_poetry_skips_local_and_git_packages_and_reads_its_groups():
    text = """
[project]
dependencies = ["vendored @ ../vendored"]
[tool.poetry.dependencies]
python = "^3.12"
local = { path = "../local" }
httpx = "^0.27"
[tool.poetry.group.test]
dependencies = { pytest = "^8" }
[tool.poetry.group]
odd = "not a table"
"""
    assert _names("pyproject.toml", text) == {"httpx", "pytest"}


def test_cargo_reads_target_tables_and_skips_other_registries():
    text = """
[dependencies]
serde = "1"
internal = { version = "1", registry = "corp" }
[target.'cfg(windows)'.dependencies]
winapi = "0.3"
[target.odd]
"""
    assert _names("Cargo.toml", text) == {"serde", "winapi"}


def test_composer_and_pubspec_that_are_not_mappings_declare_nothing():
    assert _names("composer.json", "[]") == set()
    assert _names("pubspec.yaml", "- a list") == set()
    assert _names(
        "pubspec.yaml", "dependencies: [http]\ndev_dependencies:\n  test: ^1.0\n"
    ) == {"test"}


def test_a_pubspec_that_is_not_yaml_is_unreadable():
    with pytest.raises(ValueError, match="pubspec.yaml"):
        parse_manifest("pubspec.yaml", "dependencies: [unclosed")


def test_gems_of_another_source_block_are_skipped():
    text = 'source "https://rubygems.org"\ngem "rails"\nsource "https://gems.corp" do\n  gem "secret"\nend\ngem "puma"\n'
    assert _names("Gemfile", text) == {"rails", "puma"}


def test_a_file_that_is_no_manifest_declares_nothing():
    assert parse_manifest("README.md", "# Readme") == set()
