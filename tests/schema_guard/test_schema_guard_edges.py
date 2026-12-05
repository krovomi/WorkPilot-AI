"""The schema guard in the cases the rule and gate tests skip.

An EF Core column whose type or nullability changes, a migration with no
`up`, its `down` written first or no `down` at all, the statement reader on
escapes, closing brackets and chained calls; the engine read from a Supabase
project or from manifests it cannot read; and the guard on a deleted EF Core
migration, a path that leaves the project, a git that cannot start, a file it
cannot read and more migrations than it lists.
"""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest
from foundation.platform import is_windows
from schema_guard import analyse, check, detect_engine
from schema_guard import discover as sg_discover
from schema_guard import guard as sg_guard
from schema_guard import rules as sg_rules
from schema_guard.rules import DATA_LOSS, EDITED, NO_ROLLBACK, NOT_NULL, TYPE_CHANGE


def _ef(up: str, down: str = "") -> str:
    return (
        "public partial class Change : Migration\n{\n"
        "    protected override void Up(MigrationBuilder migrationBuilder)\n    {\n"
        f"{up}\n    }}\n"
        "    protected override void Down(MigrationBuilder migrationBuilder)\n    {\n"
        f"{down or '        migrationBuilder.Noop();'}\n    }}\n}}\n"
    )


def _kinds(text: str, tool: str = "efcore") -> list[str]:
    return [f.kind for f in analyse("m.cs", text, tool, "postgres")]


# ── rules ────────────────────────────────────────────────────────────────────


def test_an_ef_core_type_change_is_flagged_only_when_the_type_differs() -> None:
    changed = _ef(
        '        migrationBuilder.AlterColumn<decimal>(name: "Total", table: "Orders", '
        'type: "numeric(18,2)", oldType: "integer");'
    )
    same = _ef(
        '        migrationBuilder.AlterColumn<int>(name: "Total", table: "Orders", '
        'type: "integer", oldType: "INTEGER");'
    )
    assert _kinds(changed) == [TYPE_CHANGE]
    assert _kinds(same) == []


def test_an_ef_core_column_made_not_null_is_flagged() -> None:
    text = _ef(
        '        migrationBuilder.AlterColumn<string>(name: "Email", table: "Users", '
        'type: "text", oldType: "text", nullable: false, oldNullable: true);'
    )
    assert _kinds(text) == [NOT_NULL]


def test_a_migration_without_an_up_reads_the_whole_text() -> None:
    text = 'public class Odd : Migration { void X(MigrationBuilder b) { b.DropTable(name: "Users"); } }'
    assert _kinds(text) == [DATA_LOSS, NO_ROLLBACK]


def test_a_down_written_before_the_up_is_still_found() -> None:
    text = (
        "def downgrade():\n    op.drop_table('orders')\n\n"
        "def upgrade():\n    op.create_table('orders')\n"
    )
    findings = analyse("alembic/versions/1_x.py", text, "alembic", "postgres")
    assert NO_ROLLBACK not in [f.kind for f in findings]


def test_an_upgrade_without_a_downgrade_has_no_rollback() -> None:
    text = "def upgrade():\n    op.create_table('orders')\n"
    findings = analyse("alembic/versions/1_x.py", text, "alembic", "postgres")
    assert [(f.kind, f.message) for f in findings] == [
        (NO_ROLLBACK, "has no down migration")
    ]


@pytest.mark.parametrize(
    ("text", "start", "unit"),
    [
        ("add('a\\'b'); next()", 0, "add('a\\'b')"),  # an escaped quote
        ("x = f(a, b)) + 1", 0, "x = f(a, b)"),  # a bracket closed before it opened
        ("table\n  .addColumn('x');", 0, "table\n  .addColumn('x')"),  # a chain
        ("never ends", 0, "never ends"),
    ],
)
def test_the_statement_reader(text, start, unit) -> None:
    assert sg_rules._unit(text, start) == unit


# ── engine ───────────────────────────────────────────────────────────────────


def test_a_supabase_project_is_postgres(tmp_path) -> None:
    (tmp_path / "supabase").mkdir()
    (tmp_path / "supabase" / "config.toml").write_text("[db]\n", encoding="utf-8")
    assert detect_engine(tmp_path) == "postgres"


def test_manifests_that_cannot_be_read_name_no_engine(tmp_path, monkeypatch):
    (tmp_path / "Gemfile").mkdir()  # a folder named like a manifest
    (tmp_path / "go.mod").write_text(
        "require github.com/jackc/pgx/v5\n", encoding="utf-8"
    )
    (tmp_path / "mix.exs").write_text('{:postgrex, ">= 0.0.0"}\n', encoding="utf-8")
    monkeypatch.setattr(sg_discover, "_MAX_MANIFEST_BYTES", 10)
    assert detect_engine(tmp_path) == "unknown"  # both too large to read

    monkeypatch.setattr(sg_discover, "_MAX_MANIFEST_BYTES", 1 << 20)
    real = Path.read_text

    def refuse(self, *args, **kwargs):
        if self.name in ("go.mod", "mix.exs"):
            raise OSError("permission denied")
        return real(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", refuse)
    assert detect_engine(tmp_path) == "unknown"


# ── guard ────────────────────────────────────────────────────────────────────


def _git(repo: Path, *args: str) -> str:
    return subprocess.run(
        ["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", *args],
        cwd=repo,
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()


EF_FILE = "src/Data/Migrations/20261109_Init.cs"


@pytest.fixture
def repo(tmp_path) -> tuple[Path, str]:
    root = tmp_path / "shop"
    (root / "src" / "Data" / "Migrations").mkdir(parents=True)
    (root / EF_FILE).write_text(
        _ef('        migrationBuilder.CreateTable(name: "Orders");'), encoding="utf-8"
    )
    _git(root, "init", "-q")
    _git(root, "add", ".")
    _git(root, "commit", "-q", "-m", "init")
    return root, _git(root, "rev-parse", "HEAD")


def test_a_deleted_ef_core_migration_is_an_edit(repo) -> None:
    root, base = repo
    (root / EF_FILE).unlink()
    report = check(root, [EF_FILE], base)
    assert report.migrations == [{"path": EF_FILE, "tool": "efcore", "new": False}]
    [finding] = report.findings
    assert finding.kind == EDITED
    assert finding.message == "deletes a migration that existed before the task"


def test_a_file_missing_here_and_at_the_base_is_not_a_migration(repo) -> None:
    root, base = repo
    assert check(root, ["src/Data/Migrations/20261110_Gone.cs"], base).migrations == []
    assert check(root, ["src/Data/Migrations/20261110_Gone.cs"]).migrations == []


def test_without_a_base_nothing_existed_before(repo) -> None:
    root, _base = repo
    report = check(root, [EF_FILE])
    assert report.migrations == [{"path": EF_FILE, "tool": "efcore", "new": True}]


def test_a_git_that_cannot_start_sees_no_history(repo, monkeypatch) -> None:
    root, base = repo

    def refuse(*_args, **_kwargs):
        raise OSError("git is not installed")

    monkeypatch.setattr(sg_guard, "run_git", refuse)
    report = check(root, [EF_FILE], base)
    assert report.migrations[0]["new"] is True
    (root / EF_FILE).unlink()
    assert check(root, [EF_FILE], base).migrations == []


@pytest.mark.skipif(is_windows(), reason="symlinks need privileges on Windows")
def test_a_path_through_a_linked_folder_is_not_read(repo, tmp_path) -> None:
    root, _base = repo
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "1_x.sql").write_text("DROP TABLE users;", encoding="utf-8")
    (root / "db").mkdir()
    (root / "db" / "migrations").symlink_to(outside)
    report = check(root, ["db/migrations/1_x.sql"])
    assert report.findings == []


def test_a_migration_that_cannot_be_read_is_empty(repo, monkeypatch) -> None:
    root, _base = repo
    (root / "db" / "migrations").mkdir(parents=True)
    (root / "db" / "migrations" / "1_x.sql").write_text("DROP TABLE users;", "utf-8")
    real = Path.read_text

    def refuse(self, *args, **kwargs):
        if self.name == "1_x.sql":
            raise OSError("permission denied")
        return real(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", refuse)
    report = check(root, ["db/migrations/1_x.sql"])
    assert report.migrations[0]["path"] == "db/migrations/1_x.sql"
    assert report.findings == []


def test_more_migrations_than_the_guard_lists_are_counted(repo, monkeypatch) -> None:
    root, _base = repo
    (root / "db" / "migrations").mkdir(parents=True)
    for name in ("1_a.sql", "2_b.sql", "3_c.sql"):
        (root / "db" / "migrations" / name).write_text("SELECT 1;", "utf-8")
    monkeypatch.setattr(sg_guard, "MAX_MIGRATIONS", 1)
    report = check(
        root, [f"db/migrations/{n}" for n in ("1_a.sql", "2_b.sql", "3_c.sql")]
    )
    assert [m["path"] for m in report.migrations] == ["db/migrations/1_a.sql", "2 more"]
