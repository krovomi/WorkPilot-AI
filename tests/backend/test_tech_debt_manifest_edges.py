"""The manifest readers of the debt scan on the manifests they cannot use.

A scanned project's manifests are its own: they may be broken, huge, of
another shape than the format's, or missing behind a link. Each reader
then yields nothing for that file and the scan goes on with the others.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from tech_debt import manifests
from tech_debt.manifests import stale_dependencies


def _scan(root: Path) -> list[tuple[str, str, str, str]]:
    return [
        (d.file_path, d.name, d.version, d.reason)
        for d in stale_dependencies(root, set())
    ]


def _write(root: Path, rel: str, text: str) -> None:
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


@pytest.mark.parametrize(
    ("rel", "text"),
    [
        ("package.json", "{not json"),
        ("package.json", '["left-pad", "*"]'),
        ("composer.json", "{not json"),
        ("composer.json", '["monolog/monolog"]'),
        ("pubspec.yaml", "dependencies: [unclosed"),
        ("pubspec.yaml", "- http\n- any\n"),
        ("App.csproj", "<Project><ItemGroup>"),
        ("pom.xml", "<project><dependencies>"),
    ],
)
def test_a_manifest_of_another_shape_yields_nothing(tmp_path: Path, rel, text):
    _write(tmp_path, rel, text)
    # A good manifest next to it still counts.
    _write(tmp_path, "web/package.json", json.dumps({"dependencies": {"a": "*"}}))

    assert _scan(tmp_path) == [("web/package.json", "a", "*", "unpinned")]


def test_an_npm_version_that_is_not_text_is_skipped(tmp_path: Path):
    _write(
        tmp_path,
        "package.json",
        json.dumps({"dependencies": {"odd": 1, "loose": "latest"}}),
    )

    assert _scan(tmp_path) == [("package.json", "loose", "latest", "unpinned")]


def test_a_name_the_text_spells_otherwise_has_no_line(tmp_path: Path):
    # JSON lets a key be escaped: the parsed name is not in the raw text.
    _write(tmp_path, "package.json", '{"dependencies": {"\\u0061b": "*"}}')

    [dep] = stale_dependencies(tmp_path, set())

    assert (dep.name, dep.line) == ("ab", 0)


def test_a_nuget_version_given_as_a_child_element_is_read(tmp_path: Path):
    _write(
        tmp_path,
        "src/App.fsproj",
        "<Project><ItemGroup>"
        '<PackageReference Include="Serilog"><Version>3.*</Version></PackageReference>'
        '<PackageReference Include="Empty"><Version></Version><Other>x</Other></PackageReference>'
        "</ItemGroup></Project>",
    )

    assert _scan(tmp_path) == [("src/App.fsproj", "Serilog", "3.*", "floating")]


def test_maven_latest_floats_and_gradle_snapshot_is_flagged(tmp_path: Path):
    _write(
        tmp_path,
        "pom.xml",
        "<project><dependencies><dependency><groupId>org.x</groupId>"
        "<artifactId>core</artifactId><version>LATEST</version></dependency>"
        "</dependencies></project>",
    )
    _write(
        tmp_path,
        "app/build.gradle.kts",
        'implementation("com.acme:lib:2.0-SNAPSHOT")\n',
    )

    assert sorted(_scan(tmp_path)) == [
        ("app/build.gradle.kts", "com.acme:lib", "2.0-SNAPSHOT", "snapshot"),
        ("pom.xml", "org.x:core", "LATEST", "floating"),
    ]


def test_cargo_lines_that_are_no_dependency_are_passed_over(tmp_path: Path):
    _write(
        tmp_path,
        "Cargo.toml",
        '[dependencies]\n\nserde.workspace = true\nrand = "*"\n',
    )

    assert _scan(tmp_path) == [("Cargo.toml", "rand", "*", "unpinned")]


def test_a_manifest_too_big_to_read_is_left_out(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(manifests, "MAX_MANIFEST_BYTES", 10)
    _write(tmp_path, "package.json", json.dumps({"dependencies": {"a": "*"}}))

    assert _scan(tmp_path) == []


def test_a_manifest_that_cannot_be_read_is_left_out(tmp_path: Path, monkeypatch):
    _write(tmp_path, "package.json", json.dumps({"dependencies": {"a": "*"}}))
    real_read = Path.read_text

    def locked(self: Path, *args, **kwargs):
        if self.name == "package.json":
            raise PermissionError(13, "locked by another process")
        return real_read(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", locked)

    assert _scan(tmp_path) == []
