"""The two server-mode scripts an operator runs by hand: seeding the first
admin, and importing a project a single-user install already worked on.

Each runs against a real SQLite database; only the git clone of the import is
replaced, by a folder the test fills in.
"""

from __future__ import annotations

import asyncio
import runpy
import sys
from pathlib import Path

import pytest

_BACKEND = Path(__file__).resolve().parents[2] / "apps" / "backend"
if str(_BACKEND) not in sys.path:
    sys.path.insert(0, str(_BACKEND))

from server import config as server_config  # noqa: E402

PASSWORD = "pw-test-0000-long-enough"


@pytest.fixture(autouse=True)
def _server(monkeypatch, tmp_path):
    from server.db import engine as db_engine

    for key in list(server_config.os.environ):
        if key.startswith("WORKPILOT_"):
            monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("WORKPILOT_SERVER_MODE", "1")
    monkeypatch.setenv("WORKPILOT_JWT_SECRET", "x" * 48)
    monkeypatch.setenv(
        "WORKPILOT_DATABASE_URL",
        "sqlite+aiosqlite:///" + str(tmp_path / "scripts.sqlite3").replace("\\", "/"),
    )
    server_config.reset_settings_cache()
    monkeypatch.setattr(db_engine, "_engine", None)
    monkeypatch.setattr(db_engine, "_session_factory", None)
    yield
    server_config.reset_settings_cache()


def _run(monkeypatch, module, *argv: str) -> int:
    monkeypatch.setattr(sys, "argv", [module.__name__, *argv])
    return asyncio.run(module._main())


async def _query(statement):
    from server.db import engine as db_engine

    await db_engine.init_db()
    try:
        async with db_engine.get_session_factory()() as db:
            return list(await db.scalars(statement))
    finally:
        await db_engine.dispose_engine()


# -- create_admin ------------------------------------------------------------------------


def test_the_first_admin_is_created_with_the_password_from_the_environment(
    monkeypatch, capsys
) -> None:
    import server.scripts.create_admin as create_admin
    from server.db.models import User
    from sqlalchemy import select

    monkeypatch.setenv("WORKPILOT_ADMIN_PASSWORD", PASSWORD)

    assert _run(monkeypatch, create_admin, "admin@example.com", "--name", "Ada") == 0

    assert "Admin created: admin@example.com" in capsys.readouterr().out
    (admin,) = asyncio.run(_query(select(User)))
    assert (admin.email, admin.display_name, admin.role) == (
        "admin@example.com",
        "Ada",
        "admin",
    )


def test_without_the_variable_the_password_is_asked(monkeypatch, capsys) -> None:
    import server.scripts.create_admin as create_admin

    asked = []
    monkeypatch.setattr(
        create_admin.getpass, "getpass", lambda prompt: asked.append(prompt) or "short"
    )

    assert _run(monkeypatch, create_admin, "admin@example.com") == 1

    assert asked == ["Admin password (min 12 chars): "]
    assert capsys.readouterr().err.startswith("Error: ")


# -- import_local_project ----------------------------------------------------------------


@pytest.fixture
def local(tmp_path: Path) -> Path:
    """A single-user project: two specs, a worktree and a lock that stay home."""
    project = tmp_path / "local"
    specs = project / ".workpilot" / "specs"
    for name in ("001-login", "002-export"):
        (specs / name).mkdir(parents=True)
        (specs / name / "spec.md").write_text(f"# {name}\n", encoding="utf-8")
    (project / ".workpilot" / "worktrees" / "001-login").mkdir(parents=True)
    (project / ".workpilot" / ".locks").mkdir()
    return project


@pytest.fixture
def clones(tmp_path: Path, monkeypatch) -> list:
    """The clone, without git: each call gets an empty folder of its own."""
    import server.services.repos as repos

    calls: list = []

    async def clone_project(project_id, repo_url, default_branch):
        calls.append((repo_url, default_branch))
        dest = tmp_path / "repos" / project_id
        dest.mkdir(parents=True)
        return dest

    monkeypatch.setattr(repos, "clone_project", clone_project)
    return calls


def _admin(monkeypatch) -> None:
    import server.scripts.create_admin as create_admin

    monkeypatch.setenv("WORKPILOT_ADMIN_PASSWORD", PASSWORD)
    assert _run(monkeypatch, create_admin, "owner@example.com") == 0


def _import(monkeypatch, local: Path, *extra: str) -> int:
    import server.scripts.import_local_project as importer

    return _run(
        monkeypatch,
        importer,
        "--name",
        "Shop",
        "--repo-url",
        "https://git.example.com/shop.git",
        "--local-path",
        str(local),
        "--owner-email",
        "owner@example.com",
        *extra,
    )


def test_a_project_is_imported_into_the_default_organization(
    monkeypatch, local, clones, capsys
) -> None:
    from server.db.models import Organization, Project, ProjectMember, SpecIndex
    from sqlalchemy import select

    _admin(monkeypatch)

    assert _import(monkeypatch, local, "--default-branch", "develop") == 0

    out = capsys.readouterr().out
    assert "Project imported: Shop" in out and "specs indexed: 2" in out
    assert clones == [("https://git.example.com/shop.git", "develop")]
    (project,) = asyncio.run(_query(select(Project)))
    (org,) = asyncio.run(_query(select(Organization)))
    assert project.org_id == org.id and org.slug == "default"
    (member,) = asyncio.run(_query(select(ProjectMember)))
    assert member.role == "owner"
    specs = asyncio.run(_query(select(SpecIndex.spec_name)))
    assert sorted(specs) == ["001-login", "002-export"]
    copied = Path(project.server_path) / ".workpilot"
    assert (copied / "specs" / "001-login" / "spec.md").is_file()
    assert not (copied / "worktrees").exists() and not (copied / ".locks").exists()


def test_an_organization_can_be_named(monkeypatch, local, clones) -> None:
    from server.db import engine as db_engine
    from server.db.models import Organization, Project
    from sqlalchemy import select

    _admin(monkeypatch)

    async def add_org() -> None:
        await db_engine.init_db()
        async with db_engine.get_session_factory()() as db:
            db.add(Organization(name="Team", slug="team"))
            await db.commit()
        await db_engine.dispose_engine()

    asyncio.run(add_org())

    assert _import(monkeypatch, local, "--org", "team") == 0

    (project,) = asyncio.run(_query(select(Project)))
    (team,) = asyncio.run(
        _query(select(Organization).where(Organization.slug == "team"))
    )
    assert project.org_id == team.id


def test_an_unknown_organization_imports_nothing(
    monkeypatch, local, clones, capsys
) -> None:
    from server.db.models import Project
    from sqlalchemy import select

    _admin(monkeypatch)

    assert _import(monkeypatch, local, "--org", "nobody") == 1

    assert "no organization nobody" in capsys.readouterr().err
    assert clones == []
    assert asyncio.run(_query(select(Project))) == []


def test_a_folder_without_workpilot_state_is_refused(
    monkeypatch, tmp_path, clones, capsys
) -> None:
    assert _import(monkeypatch, tmp_path) == 1

    assert "not found" in capsys.readouterr().err
    assert clones == []


def test_an_owner_who_does_not_exist_imports_nothing(
    monkeypatch, local, clones, capsys
) -> None:
    assert _import(monkeypatch, local) == 1

    assert "no user owner@example.com" in capsys.readouterr().err
    assert clones == []


def test_a_clone_that_fails_leaves_no_project(monkeypatch, local, capsys) -> None:
    import server.services.repos as repos
    from server.db.models import Project
    from sqlalchemy import select

    async def refused(*args):
        raise repos.RepoError("remote unreachable")

    monkeypatch.setattr(repos, "clone_project", refused)
    _admin(monkeypatch)

    assert _import(monkeypatch, local) == 1

    assert "Clone failed: remote unreachable" in capsys.readouterr().err
    assert asyncio.run(_query(select(Project))) == []


# -- as scripts --------------------------------------------------------------------------


def test_create_admin_as_a_script_exits_with_its_status(monkeypatch, capsys) -> None:
    monkeypatch.setenv("WORKPILOT_ADMIN_PASSWORD", PASSWORD)
    monkeypatch.setattr(sys, "argv", ["create_admin", "admin@example.com"])

    with pytest.raises(SystemExit) as ended:
        runpy.run_module("server.scripts.create_admin", run_name="__main__")

    assert ended.value.code == 0
    assert "Admin created" in capsys.readouterr().out


def test_import_as_a_script_exits_with_its_status(monkeypatch, tmp_path) -> None:
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "import_local_project",
            "--name",
            "Shop",
            "--repo-url",
            "https://git.example.com/shop.git",
            "--local-path",
            str(tmp_path),
            "--owner-email",
            "owner@example.com",
        ],
    )

    with pytest.raises(SystemExit) as ended:
        runpy.run_module("server.scripts.import_local_project", run_name="__main__")

    assert ended.value.code == 1
