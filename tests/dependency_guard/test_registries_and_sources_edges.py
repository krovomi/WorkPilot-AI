"""Registries and sources edges: what a registry answers, each source file's lines, a local NuGet cache."""

from __future__ import annotations

import io
import urllib.error
from datetime import UTC, datetime
from pathlib import Path

import pytest
from dependency_guard import registries, sources, typos
from dependency_guard.guard import added_packages
from dependency_guard.manifests import Package


class _Answer(io.BytesIO):
    status = 200

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def test_an_ecosystem_without_a_registry_has_no_url():
    assert registries.registry_url(Package("conda", "numpy")) is None


def test_a_registry_answer_a_refusal_or_silence(monkeypatch):
    answers = iter(
        [
            _Answer(b'{"ok": true}'),
            urllib.error.HTTPError("u", 404, "Not Found", {}, None),
            urllib.error.URLError("offline"),
        ]
    )

    def urlopen(request, timeout):
        answer = next(answers)
        if isinstance(answer, BaseException):
            raise answer
        assert request.get_header("User-agent")
        return answer

    monkeypatch.setattr(registries.urllib.request, "urlopen", urlopen)
    assert registries.http_fetch("https://registry.npmjs.org/x") == (
        200,
        b'{"ok": true}',
    )
    assert registries.http_fetch("https://registry.npmjs.org/x") == (404, b"")
    assert registries.http_fetch("https://registry.npmjs.org/x") == (0, b"")


@pytest.mark.parametrize(
    ("package", "body", "created"),
    [
        (Package("npm", "x"), b"\xff\xfe", None),
        (Package("npm", "x"), b"[]", None),
        (Package("npm", "x"), b'{"time": {"created": "last year"}}', None),
        (
            Package("cargo", "x"),
            b'{"crate": {"created_at": "2026-11-01T00:00:00Z"}}',
            datetime(2026, 11, 1, tzinfo=UTC),
        ),
        (Package("pub", "x"), b'{"name": "x"}', None),
    ],
)
def test_when_a_registry_first_saw_a_package(package, body, created):
    assert registries._created(package, body) == created


def test_a_source_file_that_cannot_be_read_is_empty(tmp_path):
    assert sources._read(tmp_path / "missing") == ""


@pytest.mark.parametrize(
    ("name", "text", "hosts"),
    [
        (
            ".yarnrc.yml",
            "npmRegistryServer: https://npm.corp\nother: https://x.io",
            {"npm.corp"},
        ),
        (
            "pip.conf",
            "[global]\nindex-url = https://pypi.corp/simple\nhome = https://x.io",
            {"pypi.corp"},
        ),
        ("pyproject.toml", "not = [toml", set()),
        (
            "pom.xml",
            "<repositories><url>https://maven.corp</url></repositories><url>https://x.io</url>",
            {"maven.corp"},
        ),
        (
            "build.gradle",
            "maven { url 'https://maven.corp/libs' }\nhomepage 'https://x.io'",
            {"maven.corp"},
        ),
        (
            "composer.json",
            '{"repositories": [{"url": "https://php.corp"}], "homepage": "https://x.io"}',
            {"php.corp"},
        ),
        ("composer.json", "[1]", set()),
        ("Gemfile", "source 'https://gems.corp'\n# https://x.io", {"gems.corp"}),
    ],
)
def test_only_the_lines_that_name_a_source_count(name, text, hosts):
    assert sources._foreign_hosts(sources._source_text(Path(name), text)) == hosts


def test_a_nuget_package_in_the_local_cache_is_installed(tmp_path, monkeypatch):
    (tmp_path / "newtonsoft.json").mkdir()
    monkeypatch.setenv("NUGET_PACKAGES", str(tmp_path))
    assert sources.installed_locally(tmp_path, "nuget", "Newtonsoft.Json") is True
    assert sources.installed_locally(tmp_path, "pypi", "requests") is False


def test_a_name_is_no_typo_of_itself_and_a_double_change_is_not_one_keystroke():
    assert typos._distance_at_most_one("react", "react") is False
    assert typos._distance_at_most_one("react", "reacx") is True
    assert typos._distance_at_most_one("react", "rexcx") is False


def test_a_base_manifest_that_no_longer_parses_counts_as_empty(tmp_path, monkeypatch):
    (tmp_path / "package.json").write_text(
        '{"dependencies": {"react": "^18"}}', encoding="utf-8"
    )
    monkeypatch.setattr(
        "dependency_guard.guard._git_text", lambda project, base, path: "{broken"
    )
    added = added_packages(tmp_path, "main", ["package.json"])
    assert [p.name for p in added.packages] == ["react"]
