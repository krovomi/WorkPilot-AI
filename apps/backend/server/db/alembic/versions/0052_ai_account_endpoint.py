"""An AI account's own endpoint and deployments (Azure OpenAI).

Revision ID: 0052_ai_account_endpoint
Revises: 0051_project_jira
Create Date: 2026-12-05

Two nullable columns on ``user_ai_accounts``: ``endpoint`` (an Azure OpenAI
resource's v1 root, the only URL the account's key goes to) and
``deployments`` (its deployment names, comma-joined). Rows written before this
revision read NULL: their providers need neither. Like ``0050``, each step
inspects first, since revision ``0001`` runs ``create_all`` and a newer build
may already have the columns.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0052_ai_account_endpoint"
down_revision = "0051_project_jira"
branch_labels = None
depends_on = None

TABLE = "user_ai_accounts"


def _columns() -> list[sa.Column]:
    return [
        sa.Column("endpoint", sa.String(length=2048), nullable=True),
        sa.Column("deployments", sa.Text(), nullable=True),
    ]


def _present() -> set[str]:
    return {c["name"] for c in sa.inspect(op.get_bind()).get_columns(TABLE)}


def upgrade() -> None:
    present = _present()
    missing = [column for column in _columns() if column.name not in present]
    if not missing:
        return
    with op.batch_alter_table(TABLE) as batch:
        for column in missing:
            batch.add_column(column)


def downgrade() -> None:
    present = _present()
    gone = [column.name for column in _columns() if column.name in present]
    if not gone:
        return
    with op.batch_alter_table(TABLE) as batch:
        for name in gone:
            batch.drop_column(name)
