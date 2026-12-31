"""assistant messages

Revision ID: c05d1e7a9f34
Revises: b947bfa22c08
Create Date: 2026-12-31 18:10:49.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "c05d1e7a9f34"
down_revision: Union[str, Sequence[str], None] = "b947bfa22c08"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_JSON = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql")


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "assistant_asks",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    with op.batch_alter_table("assistant_asks", schema=None) as batch_op:
        batch_op.create_index("ix_assistant_asks_user_created", ["user_id", "created_at"], unique=False)

    op.create_table(
        "assistant_messages",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("workflow_id", sa.Uuid(), nullable=False),
        sa.Column("request", sa.Text(), nullable=False),
        sa.Column("draft", _JSON, nullable=True),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("answer", sa.Text(), nullable=True),
        sa.Column("proposal", _JSON, nullable=True),
        sa.Column("problems", _JSON, nullable=True),
        sa.Column("for_person", _JSON, nullable=True),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("decision", sa.String(length=20), nullable=True),
        sa.Column("model_calls", sa.Integer(), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("heartbeat_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("claim_token", sa.Uuid(), nullable=True),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["workflow_id"], ["workflows.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    with op.batch_alter_table("assistant_messages", schema=None) as batch_op:
        batch_op.create_index("ix_assistant_messages_status_created", ["status", "created_at"], unique=False)
        batch_op.create_index("ix_assistant_messages_user_status", ["user_id", "status"], unique=False)
        batch_op.create_index("ix_assistant_messages_workflow_created", ["workflow_id", "created_at"], unique=False)


def downgrade() -> None:
    """Downgrade schema."""
    # The conversations with the assistant are lost. No workflow is changed: a proposal that was
    # accepted is part of its draft, like any other edit.
    with op.batch_alter_table("assistant_messages", schema=None) as batch_op:
        batch_op.drop_index("ix_assistant_messages_workflow_created")
        batch_op.drop_index("ix_assistant_messages_user_status")
        batch_op.drop_index("ix_assistant_messages_status_created")

    op.drop_table("assistant_messages")
    with op.batch_alter_table("assistant_asks", schema=None) as batch_op:
        batch_op.drop_index("ix_assistant_asks_user_created")

    op.drop_table("assistant_asks")
