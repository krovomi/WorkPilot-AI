"""What each marker file tells the stack detector, one row per marker: the
languages, package managers, databases, infrastructure, clouds, quality tools
and version managers the main paths in ``test_project_analyzer`` do not reach.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from project.config_parser import ConfigParser
from project.stack_detector import StackDetector


def _write(root: Path, files: dict[str, str]) -> None:
    for name, text in files.items():
        path = root / name
        if name.endswith("/"):
            path.mkdir(parents=True, exist_ok=True)
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")


ROWS = [
    ({"composer.json": "{}"}, "languages", "php"),
    ({"build.sbt": ""}, "languages", "scala"),
    ({"CMakeLists.txt": ""}, "languages", "c"),
    ({"main.cpp": ""}, "languages", "cpp"),
    ({"mix.exs": ""}, "languages", "elixir"),
    ({"Package.swift": ""}, "languages", "swift"),
    ({"bun.lock": ""}, "package_managers", "bun"),
    ({"deno.jsonc": ""}, "package_managers", "deno"),
    (
        {"pyproject.toml": '[project]\nname = "x"\n', "uv.lock": ""},
        "package_managers",
        "uv",
    ),
    (
        {"pyproject.toml": '[project]\nname = "x"\n', "pdm.lock": ""},
        "package_managers",
        "pdm",
    ),
    ({"Pipfile": ""}, "package_managers", "pipenv"),
    ({"composer.json": "{}"}, "package_managers", "composer"),
    ({".env": "DB=mysql://h\n"}, "databases", "mysql"),
    ({".env": "CACHE=redis://h\n"}, "databases", "redis"),
    ({".env.local": "DB=sqlite:///x\n"}, "databases", "sqlite"),
    ({"prisma/schema.prisma": 'provider = "mysql"'}, "databases", "mysql"),
    ({"prisma/schema.prisma": 'provider = "mongodb"'}, "databases", "mongodb"),
    ({"prisma/schema.prisma": 'provider = "sqlite"'}, "databases", "sqlite"),
    ({"compose.yml": "image: postgres:16\n"}, "databases", "postgresql"),
    ({"compose.yaml": "image: mariadb:11\n"}, "databases", "mysql"),
    ({"compose.yml": "image: mongo:7\n"}, "databases", "mongodb"),
    ({"compose.yml": "image: elasticsearch:8\n"}, "databases", "elasticsearch"),
    ({"Containerfile": ""}, "infrastructure", "podman"),
    (
        {"k8s/deploy.yaml": "apiVersion: apps/v1\nkind: Deployment\n"},
        "infrastructure",
        "kubernetes",
    ),
    ({"playbooks/": ""}, "infrastructure", "ansible"),
    ({"Vagrantfile": ""}, "infrastructure", "vagrant"),
    ({".minikube/": ""}, "infrastructure", "minikube"),
    ({"amplify.yml": ""}, "cloud_providers", "aws"),
    ({".firebaserc": ""}, "cloud_providers", "gcp"),
    ({"host.json": "{}"}, "cloud_providers", "azure"),
    ({"Procfile": ""}, "cloud_providers", "heroku"),
    ({"railway.toml": ""}, "cloud_providers", "railway"),
    ({"wrangler.toml": ""}, "cloud_providers", "cloudflare"),
    ({"supabase/": ""}, "cloud_providers", "supabase"),
    ({".trivyignore": ""}, "code_quality_tools", "trivy"),
    ({".tool-versions": ""}, "version_managers", "asdf"),
    ({"mise.toml": ""}, "version_managers", "mise"),
    ({".node-version": ""}, "version_managers", "nvm"),
    ({".python-version": ""}, "version_managers", "pyenv"),
    ({".ruby-version": ""}, "version_managers", "rbenv"),
    ({"rust-toolchain": ""}, "version_managers", "rustup"),
]


@pytest.mark.parametrize(
    ("files", "field", "expected"),
    ROWS,
    ids=[f"{field}-{expected}-{next(iter(files))}" for files, field, expected in ROWS],
)
def test_a_marker_file_names_its_technology(tmp_path, files, field, expected) -> None:
    _write(tmp_path, files)

    stack = StackDetector(tmp_path).detect_all()

    assert expected in getattr(stack, field)


def test_a_pyproject_that_cannot_be_parsed_names_no_python_manager(tmp_path) -> None:
    _write(tmp_path, {"pyproject.toml": "[project\n"})

    stack = StackDetector(tmp_path).detect_all()

    assert stack.package_managers == []


def test_plain_yaml_is_not_kubernetes(tmp_path) -> None:
    _write(tmp_path, {"k8s/values.yaml": "replicas: 2\n"})

    assert "kubernetes" not in StackDetector(tmp_path).detect_all().infrastructure


def test_yaml_that_is_not_text_is_passed_over(tmp_path) -> None:
    _write(tmp_path, {"k8s/": "", "k8s/service.yml": "apiVersion: v1\nkind: Service\n"})
    (tmp_path / "k8s" / "chart.yaml").mkdir()
    (tmp_path / "k8s" / "latin1.yaml").write_bytes("name: caf\xe9\n".encode("latin-1"))

    stack = StackDetector(tmp_path).detect_all()

    assert stack.infrastructure.count("kubernetes") == 1


def test_config_that_is_not_utf8_is_no_config(tmp_path) -> None:
    (tmp_path / ".env").write_bytes("DB=caf\xe9\n".encode("latin-1"))
    (tmp_path / "package.json").write_bytes(b'{"name": "caf\xe9"}')

    parser = ConfigParser(tmp_path)

    assert parser.read_text(".env") is None
    assert parser.read_json("package.json") is None
    assert StackDetector(tmp_path).detect_all().databases == []


def test_a_pyproject_for_tools_only_names_no_python_manager(tmp_path) -> None:
    _write(tmp_path, {"pyproject.toml": "[tool.black]\nline-length = 88\n"})

    assert StackDetector(tmp_path).detect_all().package_managers == []


def test_an_empty_prisma_schema_names_no_database(tmp_path) -> None:
    _write(tmp_path, {"prisma/schema.prisma": ""})

    assert StackDetector(tmp_path).detect_all().databases == []


def test_a_toml_file_that_is_a_folder_is_not_hidden(tmp_path) -> None:
    (tmp_path / "pyproject.toml").mkdir()

    with pytest.raises(OSError):
        ConfigParser(tmp_path).read_toml("pyproject.toml")
