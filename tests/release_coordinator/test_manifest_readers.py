"""Release-train manifest readers on files that name nothing, files that do
not decode, and the stacks the polyglot test leaves out (Ruby, Elixir)."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[2] / "apps" / "backend"
sys.path.insert(0, str(BACKEND))

from release_coordinator import manifests  # noqa: E402
from release_coordinator.manifests import discover_services  # noqa: E402

READERS = [
    manifests.read_package_json,
    manifests.read_pyproject,
    manifests.read_cargo_toml,
    manifests.read_dotnet_project,
    manifests.read_pom,
    manifests.read_gradle,
    manifests.read_pubspec,
    manifests.read_composer,
    manifests.read_go_mod,
    manifests.read_gemspec,
    manifests.read_mix,
    manifests.read_swift_package,
]


@pytest.mark.parametrize("reader", READERS, ids=lambda r: r.__name__)
def test_a_missing_or_undecodable_manifest_is_no_service(
    tmp_path: Path, reader
) -> None:
    assert reader(tmp_path / "missing") is None
    broken = tmp_path / "broken"
    broken.write_bytes(b"\xff\xfe\x00name")
    assert reader(broken) is None


@pytest.mark.parametrize(
    ("filename", "content"),
    [
        ("package.json", "{broken"),
        ("package.json", "[1, 2]"),
        ("package.json", '{"version": "1.0.0"}'),
        ("pyproject.toml", "[project]\nversion = '1.0.0'\n"),
        ("Cargo.toml", "[workspace]\nmembers = ['a']\n"),
        ("pom.xml", "<project><parent><artifactId>p</artifactId></parent></project>"),
        ("pubspec.yaml", "description: no name\n"),
        ("go.mod", "go 1.22\n"),
        ("mix.exs", "defmodule X.MixProject do\nend\n"),
    ],
)
def test_a_manifest_that_names_nothing_is_no_service(
    tmp_path: Path, filename: str, content: str
) -> None:
    path = tmp_path / filename
    path.write_text(content, encoding="utf-8")
    reader = manifests._reader_for(filename)
    assert reader is not None
    assert reader(path) is None


def test_a_pom_version_from_a_property_is_left_out(tmp_path: Path) -> None:
    path = tmp_path / "pom.xml"
    path.write_text(
        "<project><artifactId>orders</artifactId>"
        "<version>${revision}</version></project>",
        encoding="utf-8",
    )
    assert manifests.read_pom(path) == {
        "name": "orders",
        "version": "0.0.0",
        "dependencies": [],
    }


def test_ruby_and_elixir_services_are_found(tmp_path: Path) -> None:
    gem = tmp_path / "billing"
    gem.mkdir()
    (gem / "billing.gemspec").write_text(
        'Gem::Specification.new do |s|\n  s.name = "billing"\n'
        '  s.version = "2.3.1"\nend\n',
        encoding="utf-8",
    )
    bare = tmp_path / "bare"
    bare.mkdir()
    (bare / "bare_gem.gemspec").write_text("Gem::Specification.new\n", encoding="utf-8")
    mix = tmp_path / "notify"
    mix.mkdir()
    (mix / "mix.exs").write_text(
        'def project do\n  [app: :notify, version: "0.4.0"]\nend\n', encoding="utf-8"
    )
    unversioned = tmp_path / "relay"
    unversioned.mkdir()
    (unversioned / "mix.exs").write_text("[app: :relay]\n", encoding="utf-8")
    found = {info["name"]: info["version"] for _, info in discover_services(tmp_path)}
    assert found == {
        "bare_gem": "0.0.0",
        "billing": "2.3.1",
        "notify": "0.4.0",
        "relay": "0.0.0",
    }
