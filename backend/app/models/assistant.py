from __future__ import annotations

import enum
import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import ForeignKey, Index, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, UTCDateTime, utcnow


class AssistantStatus(enum.StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    ANSWERED = "answered"
    FAILED = "failed"


ACTIVE_STATUSES = (AssistantStatus.QUEUED.value, AssistantStatus.RUNNING.value)


class AssistantMessage(Base):
    """One request to the assistant of the builder, and what became of it.

    The request is answered by a worker, like a turn of an analysis. The answer can hold a proposal: the
    draft with the edits of the assistant. Nothing is changed by it until the person accepts it.
    """

    __tablename__ = "assistant_messages"
    __table_args__ = (
        Index("ix_assistant_messages_workflow_created", "workflow_id", "created_at"),
        Index("ix_assistant_messages_status_created", "status", "created_at"),
        Index("ix_assistant_messages_user_status", "user_id", "status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    workflow_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("workflows.id", ondelete="CASCADE"))
    request: Mapped[str] = mapped_column(Text)
    # The draft as the browser had it when the person asked, saved or not. Emptied when the request is done.
    draft: Mapped[dict[str, Any] | None] = mapped_column(default=None)
    status: Mapped[str] = mapped_column(String(20), default=AssistantStatus.QUEUED.value)
    answer: Mapped[str | None] = mapped_column(Text, default=None)
    # The draft with the edits, as a definition. None: the answer changes nothing.
    proposal: Mapped[dict[str, Any] | None] = mapped_column(default=None)
    # What the edits leave wrong, and what the person still has to choose: lists of sentences.
    problems: Mapped[list[Any] | None] = mapped_column(default=None)
    for_person: Mapped[list[Any] | None] = mapped_column(default=None)
    error: Mapped[str | None] = mapped_column(Text, default=None)
    # What the person did with the proposal: "accepted" or "rejected".
    decision: Mapped[str | None] = mapped_column(String(20), default=None)
    model_calls: Mapped[int] = mapped_column(Integer, default=0)
    # How many times a worker has started it (used to queue it once more after a crash).
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    started_at: Mapped[datetime | None] = mapped_column(UTCDateTime, default=None)
    finished_at: Mapped[datetime | None] = mapped_column(UTCDateTime, default=None)
    heartbeat_at: Mapped[datetime | None] = mapped_column(UTCDateTime, default=None)
    claim_token: Mapped[uuid.UUID | None] = mapped_column(default=None)


class AssistantAsk(Base):
    """One row for every request to the assistant.

    The daily limit counts these rows and not the messages, which go when their owner clears the
    conversation or deletes the workflow.
    """

    __tablename__ = "assistant_asks"
    __table_args__ = (Index("ix_assistant_asks_user_created", "user_id", "created_at"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
