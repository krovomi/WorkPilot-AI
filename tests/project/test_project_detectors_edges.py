"""The test-stack, UI-stack and framework detectors at their edges: every
library they name that the main paths in ``test_generation/test_test_stack.py``
and ``test_uiux.py`` do not, folders that cannot be listed, and manifests that
are JSON but not a table.
"""

from __future__ import annotations

import json
from pathlib import Path

import project.test_stack as test_stack
import project.ui_stack as ui_stack
import pytest
from project.config_parser import ConfigParser
from project.framework_detector import FrameworkDetector
from project.test_stack import (
    KIND_API,
    StackProfile,
    build_auto_test_instructions,
    classify_file,
    detect_stack,
    iter_project_files,
    read_manifest,
)
from project.ui_stack import UiStack, UiToolkit, detect_ui_stack


def _write(path: Path, text: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def _package(directory: Path, **deps: str) -> None:
    _write(directory / "package.json", json.dumps({"dependencies": deps}))


def _refuse_listing(monkeypatch, refused: Path) -> None:
    real = Path.iterdir

    def iterdir(self):
        if self == refused:
            raise PermissionError("no listing")
        return real(self)

    monkeypatch.setattr(Path, "iterdir", iterdir)


# -- the test stack ----------------------------------------------------------------------


@pytest.mark.parametrize(
    ("reference", "framework", "ui_lib"),
    [
        ("MSTest.TestFramework", "MSTest", None),
        ("TestStack.White", None, "TestStack.White"),
        ("Appium.WebDriver", None, "WinAppDriver"),
    ],
)
def test_each_dotnet_test_library_is_named(
    tmp_path, reference, framework, ui_lib
) -> None:
    _write(
        tmp_path / "App.csproj",
        f'<Project><PackageReference Include="{reference}" /></Project>',
    )

    profile = detect_stack(tmp_path)

    assert profile.dotnet_test_framework == framework
    assert profile.winforms_ui_test_lib == ui_lib


@pytest.mark.parametrize(
    ("dep", "field", "value"),
    [
        ("mocha", "js_test_framework", "mocha"),
        ("vue", "web_framework", "Vue"),
        ("@angular/core", "web_framework", "Angular"),
        ("svelte", "web_framework", "Svelte"),
        ("@nestjs/core", "node_api_framework", "NestJS"),
        ("fastify", "node_api_framework", "Fastify"),
        ("koa", "node_api_framework", "Koa"),
    ],
)
def test_each_node_library_is_named(tmp_path, dep, field, value) -> None:
    _package(tmp_path, **{dep: "1"})

    assert getattr(detect_stack(tmp_path), field) == value


def test_monorepo_apps_are_read_and_broken_manifests_skipped(tmp_path) -> None:
    _write(tmp_path / "apps" / "web" / "package.json", "{")
    _write(tmp_path / "apps" / "list" / "package.json", "[]")
    _package(tmp_path / "packages" / "api", koa="2")
    _write(tmp_path / "packages" / "README.md", "")

    assert detect_stack(tmp_path).node_api_framework == "Koa"


def test_an_apps_folder_that_cannot_be_listed_is_skipped(tmp_path, monkeypatch) -> None:
    _package(tmp_path, mocha="10")
    (tmp_path / "apps").mkdir()
    _refuse_listing(monkeypatch, tmp_path / "apps")

    assert detect_stack(tmp_path).js_test_framework == "mocha"


def test_a_folder_that_cannot_be_listed_is_passed_over(tmp_path, monkeypatch) -> None:
    _write(tmp_path / "App.csproj", "<Project />")
    (tmp_path / "locked").mkdir()
    _refuse_listing(monkeypatch, tmp_path / "locked")

    assert iter_project_files(tmp_path, ("*.csproj",)) == [tmp_path / "App.csproj"]


def test_the_walk_stops_at_its_file_budget(tmp_path, monkeypatch) -> None:
    for name in "abc":
        _write(tmp_path / f"{name}.csproj", "")
    monkeypatch.setattr(test_stack, "_MAX_PROJECT_FILES", 2)

    found = iter_project_files(tmp_path, ("*.csproj",))

    assert [p.name for p in found] == ["a.csproj", "b.csproj"]


def test_a_manifest_that_cannot_be_read_is_empty(tmp_path) -> None:
    assert read_manifest(tmp_path) == ""


def test_a_missing_project_has_an_empty_profile(tmp_path) -> None:
    assert detect_stack(tmp_path / "nowhere") == StackProfile()


def test_a_django_requirement_is_the_python_api_framework(tmp_path) -> None:
    _write(tmp_path / "requirements.txt", "Django>=5\n")

    assert detect_stack(tmp_path).python_api_framework == "Django"


def test_a_python_route_calls_for_an_api_test() -> None:
    profile = StackProfile(python=True, python_api_framework="Flask")

    assert classify_file("app/routes/users.py", profile) == KIND_API


@pytest.mark.parametrize(
    ("profile", "line"),
    [
        (
            StackProfile(dotnet=True, aspnet=True, dotnet_test_framework="xUnit"),
            "Use xUnit with `WebApplicationFactory`",
        ),
        (
            StackProfile(python=True, python_api_framework="FastAPI"),
            "FastAPI's `TestClient`",
        ),
        (
            StackProfile(python=True, python_api_framework="Django"),
            "Use the project test runner with",
        ),
        (StackProfile(), "Cover each endpoint's contract"),
    ],
)
def test_api_tests_follow_the_installed_framework(profile, line) -> None:
    text = build_auto_test_instructions(Path("."), ["src/api/users.cs"], profile)

    assert text is not None and line in text


def test_winforms_tests_name_the_ui_library_already_referenced() -> None:
    profile = StackProfile(dotnet=True, winforms=True, winforms_ui_test_lib="FlaUI")

    text = build_auto_test_instructions(Path("."), ["src/MainForm.cs"], profile)

    assert text is not None and "Use FlaUI (already referenced" in text


@pytest.mark.parametrize(
    ("profile", "line"),
    [
        (StackProfile(node=True, js_test_framework="vitest"), "No E2E framework"),
        (StackProfile(node=True), "No JS test framework detected"),
    ],
)
def test_web_tests_without_an_e2e_framework_say_so(profile, line) -> None:
    text = build_auto_test_instructions(Path("."), ["src/Card.tsx"], profile)

    assert text is not None and line in text


# -- the UI stack ------------------------------------------------------------------------


def test_an_empty_stack_has_no_guide() -> None:
    assert UiStack().guide_for(["src/a.tsx"]) is None


def test_files_outside_every_toolkit_fall_back_to_the_first_guide() -> None:
    stack = UiStack(
        [
            UiToolkit("blazor", None, "apps/admin", "Admin.csproj"),
            UiToolkit("react", "react", "apps/web", "package.json"),
        ]
    )

    assert stack.guide_for(["docs/readme.md"]).name == "react"


def test_a_root_that_cannot_be_listed_is_the_only_candidate(
    tmp_path, monkeypatch
) -> None:
    _refuse_listing(monkeypatch, tmp_path)

    assert ui_stack._candidate_dirs(tmp_path) == [tmp_path]


def test_a_container_that_cannot_be_listed_keeps_itself(tmp_path, monkeypatch) -> None:
    (tmp_path / "apps").mkdir()
    _refuse_listing(monkeypatch, tmp_path / "apps")

    assert ui_stack._candidate_dirs(tmp_path) == [tmp_path, tmp_path / "apps"]


def test_a_folder_outside_the_project_is_its_root(tmp_path) -> None:
    assert ui_stack._rel(tmp_path.parent, tmp_path) == "."


@pytest.mark.parametrize("text", ["[]", '{"dependencies": ["react"]}'])
def test_a_package_json_that_is_not_a_table_names_nothing(tmp_path, text) -> None:
    _write(tmp_path / "package.json", text)

    assert ui_stack._package_extras(tmp_path) == []
    assert detect_ui_stack(tmp_path).toolkits == []


def test_a_nuxt_ui_app_gets_its_specific_guide_first(tmp_path) -> None:
    _package(tmp_path, nuxt="3", **{"@nuxt/ui": "2"})

    names = [k.name for k in detect_ui_stack(tmp_path).toolkits]

    assert names[:2] == ["nuxt-ui", "nuxt"]


def test_a_shadcn_app_with_three_keeps_both(tmp_path) -> None:
    _package(tmp_path, react="18", three="0.160")
    _write(tmp_path / "components.json", "{}")

    names = [k.name for k in detect_ui_stack(tmp_path).toolkits]

    assert names == ["shadcn", "react", "threejs"]


def test_tailwind_alone_is_the_toolkit(tmp_path) -> None:
    _package(tmp_path, tailwindcss="3")

    (kit,) = detect_ui_stack(tmp_path).toolkits

    assert (kit.name, kit.guide) == ("tailwind", "html-tailwind")


def test_tailwind_under_a_framework_is_not_listed(tmp_path) -> None:
    _package(tmp_path, tailwindcss="3", **{"@remix-run/react": "2"})

    kits = detect_ui_stack(tmp_path).toolkits

    assert [(k.name, k.guide) for k in kits] == [("remix", None)]


def test_a_framework_detector_that_breaks_leaves_the_extras(
    tmp_path, monkeypatch
) -> None:
    import project.framework_detector as framework_detector

    def broken(self):
        raise RuntimeError("detector broken")

    monkeypatch.setattr(framework_detector.FrameworkDetector, "detect_all", broken)
    _package(tmp_path, tailwindcss="3")

    assert [k.name for k in detect_ui_stack(tmp_path).toolkits] == ["tailwind"]


def test_unreadable_dotnet_and_java_files_are_passed_over(
    tmp_path, monkeypatch
) -> None:
    (tmp_path / "Folder.csproj").mkdir()
    _write(tmp_path / "pom.xml", "<project />")
    real = Path.glob

    def glob(self, pattern):
        if pattern == "*.csproj" and self == tmp_path / "apps":
            raise PermissionError("no listing")
        return real(self, pattern)

    (tmp_path / "apps").mkdir()
    monkeypatch.setattr(Path, "glob", glob)

    assert detect_ui_stack(tmp_path).toolkits == []


def test_a_javafx_build_is_the_javafx_guide(tmp_path) -> None:
    _write(tmp_path / "desktop" / "build.gradle", "id 'org.openjfx.javafxplugin'")

    (kit,) = detect_ui_stack(tmp_path).toolkits

    assert (kit.name, kit.root, kit.evidence) == ("javafx", "desktop", "build.gradle")


def test_no_project_folder_has_no_ui(tmp_path) -> None:
    assert not detect_ui_stack(tmp_path / "nowhere").has_ui
    assert not detect_ui_stack(None).has_ui


def test_a_mobile_detector_that_breaks_leaves_the_rest(tmp_path, monkeypatch) -> None:
    import mobile

    def broken(root):
        raise RuntimeError("mobile broken")

    monkeypatch.setattr(mobile, "detect_stack", broken)
    _package(tmp_path, react="18")

    assert [k.name for k in detect_ui_stack(tmp_path).toolkits] == ["react"]


# -- the framework detector --------------------------------------------------------------


def test_poetry_groups_and_optional_extras_are_dependencies(tmp_path) -> None:
    _write(
        tmp_path / "pyproject.toml",
        "[tool.poetry.dependencies]\nflask = '*'\n"
        "[tool.poetry.dev-dependencies]\nblack = '*'\n"
        "[tool.poetry.group.test.dependencies]\npytest = '*'\n",
    )

    found = FrameworkDetector(tmp_path).detect_all()

    assert {"flask", "black", "pytest"} <= set(found)


def test_poetry_without_groups_reads_its_two_tables(tmp_path) -> None:
    _write(tmp_path / "pyproject.toml", "[tool.poetry.dependencies]\nfastapi = '*'\n")

    assert FrameworkDetector(tmp_path).detect_all() == ["fastapi"]


def test_optional_dependencies_count_and_odd_entries_do_not(tmp_path) -> None:
    _write(
        tmp_path / "pyproject.toml",
        '[project]\nname = "x"\ndependencies = ["./local", "django>=5"]\n'
        '[project.optional-dependencies]\ndev = ["ruff", "@odd"]\n',
    )
    _write(tmp_path / "requirements.txt", "# pinned\n-r base.txt\n./vendored\ncelery\n")

    found = FrameworkDetector(tmp_path).detect_all()

    assert {"django", "ruff", "celery"} <= set(found)


@pytest.mark.parametrize(
    ("gemfile", "expected"),
    [
        (
            "gem 'sinatra'\ngem 'rspec'\ngem 'rubocop'\n",
            ["sinatra", "rspec", "rubocop"],
        ),
        ("", []),
    ],
)
def test_each_ruby_gem_is_named(tmp_path, gemfile, expected) -> None:
    _write(tmp_path / "Gemfile", gemfile)

    assert FrameworkDetector(tmp_path).detect_all() == expected


def test_each_php_package_is_named(tmp_path) -> None:
    _write(
        tmp_path / "composer.json",
        json.dumps(
            {
                "require": {"laravel/framework": "11", "symfony/framework-bundle": "7"},
                "require-dev": {"phpunit/phpunit": "11"},
            }
        ),
    )

    assert FrameworkDetector(tmp_path).detect_all() == [
        "laravel",
        "symfony",
        "phpunit",
    ]


def test_manifests_whose_tables_are_lists_name_nothing(tmp_path) -> None:
    _write(tmp_path / "package.json", json.dumps({"dependencies": ["react"]}))
    _write(tmp_path / "composer.json", json.dumps({"require": ["laravel/framework"]}))

    assert FrameworkDetector(tmp_path).detect_all() == []


def test_each_dart_server_framework_is_named(tmp_path) -> None:
    _write(
        tmp_path / "pubspec.yaml",
        "dependencies:\n  dart_frog: ^1\n  serverpod: ^2\n  shelf: ^1\n  aqueduct: ^4\n",
    )

    assert FrameworkDetector(tmp_path).detect_all() == [
        "dart_frog",
        "serverpod",
        "shelf",
        "aqueduct",
    ]


def test_a_json_config_that_is_not_an_object_is_none(tmp_path) -> None:
    _write(tmp_path / "package.json", "[1, 2]")

    assert ConfigParser(tmp_path).read_json("package.json") is None
