"""A server project's Jira: its site, its kind and its write-back choices.

Revision ID: 0051_project_jira
Revises: 0050_run_resume
Create Date: 2026-12-05

One new table, nothing changed in the existing ones, and no credential in it:
each member uses their own Jira token. Like ``0049``, the step inspects
first: revision ``0001`` runs ``create_all``, so a database created by a
newer build may already have it.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0051_project_jira"
down_revision = "0050_run_resume"
branch_labels = None
depends_on = None

TABLE = "project_jira_configs"


def _has_table(name: str) -> bool:
    return name in sa.inspect(op.get_bind()).get_table_names()


def upgrade() -> None:
    if _has_table(TABLE):
        return
    op.create_table(
        TABLE,
        sa.Column("project_id", sa.String(length=36), nullable=False),
        sa.Column("site_url", sa.String(length=2000), nullable=False),
        sa.Column("deployment", sa.String(length=20), nullable=False),
        sa.Column("project_key", sa.String(length=255), nullable=True),
        sa.Column("pr_comment", sa.Boolean(), nullable=False),
        sa.Column("status_on_pr", sa.String(length=64), nullable=True),
        sa.Column("status_on_merge", sa.String(length=64), nullable=True),
        sa.Column("updated_by", sa.String(length=36), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["project_id"], ["projects.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["updated_by"], ["users.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("project_id"),
    )


def downgrade() -> None:
    if _has_table(TABLE):
        op.drop_table(TABLE)
