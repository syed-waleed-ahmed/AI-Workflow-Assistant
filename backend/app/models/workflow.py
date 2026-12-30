from __future__ import annotations

import enum
import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import BigInteger, Boolean, ForeignKey, Index, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, UTCDateTime, utcnow


class RunStatus(enum.StrEnum):
    RUNNING = "running"
    WAITING = "waiting"  # only for a person or an analysis; nothing can start until then
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    CANCELLED = "cancelled"


class StepStatus(enum.StrEnum):
    PENDING = "pending"  # waits for other steps
    QUEUED = "queued"  # may start; a worker takes it from here
    RUNNING = "running"
    WAITING = "waiting"  # for a person or an analysis, without using a worker
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    SKIPPED = "skipped"
    CANCELLED = "cancelled"


class DeliveryStatus(enum.StrEnum):
    SENDING = "sending"  # stored before the message leaves, so that a crash cannot hide it
    SENT = "sent"
    FAILED = "failed"  # certain not to have arrived
    UNKNOWN = "unknown"  # may have arrived; only a person can decide to send it again


class TriggerKind(enum.StrEnum):
    SCHEDULE = "schedule"
    WEBHOOK = "webhook"  # a request to a secret address
    DATASET = "dataset"  # the upload of a dataset with a certain name


ACTIVE_RUN_STATUSES = (RunStatus.RUNNING.value, RunStatus.WAITING.value)


class Workflow(Base):
    """A workflow with the draft that its owner is editing. Runs use a published version."""

    __tablename__ = "workflows"
    __table_args__ = (Index("ix_workflows_user_updated", "user_id", "updated_at"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(120))
    description: Mapped[str] = mapped_column(String(500), default="")
    draft: Mapped[dict[str, Any]] = mapped_column()
    # Counts the saves. A save names the one it is based on, so two open tabs cannot undo each other.
    revision: Mapped[int] = mapped_column(Integer, default=1)
    published_version: Mapped[int | None] = mapped_column(Integer, default=None)
    published_revision: Mapped[int | None] = mapped_column(Integer, default=None)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class WorkflowVersion(Base):
    """A published definition. It never changes."""

    __tablename__ = "workflow_versions"
    __table_args__ = (UniqueConstraint("workflow_id", "number", name="uq_workflow_versions_number"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    workflow_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("workflows.id", ondelete="CASCADE"))
    number: Mapped[int] = mapped_column(Integer)
    definition: Mapped[dict[str, Any]] = mapped_column()
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class WorkflowRun(Base):
    """One execution. The state of its steps is in `step_runs`; the engine derives `status` from them."""

    __tablename__ = "workflow_runs"
    __table_args__ = (
        Index("ix_workflow_runs_user_created", "user_id", "created_at"),
        Index("ix_workflow_runs_workflow_created", "workflow_id", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    workflow_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("workflows.id", ondelete="CASCADE"))
    workflow_name: Mapped[str] = mapped_column(String(120))
    # None for a test of the draft, which previews its deliveries and sends nothing.
    version: Mapped[int | None] = mapped_column(Integer, default=None)
    # A copy, so that a run always follows and shows what it was started with.
    definition: Mapped[dict[str, Any]] = mapped_column(deferred=True)
    # "manual", "test", or the kind of the trigger that started it.
    trigger: Mapped[str] = mapped_column(String(20), default="manual")
    # Empty for a start by hand, and again when the trigger is deleted.
    trigger_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("triggers.id", ondelete="SET NULL"), index=True, default=None
    )
    status: Mapped[str] = mapped_column(String(20), default=RunStatus.RUNNING.value)
    cancel_requested: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    finished_at: Mapped[datetime | None] = mapped_column(UTCDateTime, default=None)

    @property
    def is_test(self) -> bool:
        return self.version is None


class StepRun(Base):
    """One step of one run. Also the job queue of the workflow worker, held with a lease like analyses."""

    __tablename__ = "step_runs"
    __table_args__ = (
        UniqueConstraint("run_id", "step_id", name="uq_step_runs_step"),
        Index("ix_step_runs_status_available", "status", "available_at"),
        Index("ix_step_runs_user_status", "user_id", "status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    run_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("workflow_runs.id", ondelete="CASCADE"))
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    step_id: Mapped[str] = mapped_column(String(40))
    position: Mapped[int] = mapped_column(Integer)
    name: Mapped[str] = mapped_column(String(80))
    type: Mapped[str] = mapped_column(String(20))
    status: Mapped[str] = mapped_column(String(20), default=StepStatus.PENDING.value)
    # How often a worker has started it since it was last set to pending.
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    available_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    started_at: Mapped[datetime | None] = mapped_column(UTCDateTime, default=None)
    finished_at: Mapped[datetime | None] = mapped_column(UTCDateTime, default=None)
    heartbeat_at: Mapped[datetime | None] = mapped_column(UTCDateTime, default=None)
    claim_token: Mapped[uuid.UUID | None] = mapped_column(default=None)
    error: Mapped[str | None] = mapped_column(Text, default=None)
    skip_reason: Mapped[str | None] = mapped_column(String(30), default=None)
    # A `StepOutput`. While an approval waits, it holds the message to decide on.
    output: Mapped[dict[str, Any] | None] = mapped_column(default=None)
    analysis_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("analyses.id", ondelete="SET NULL"), index=True, default=None
    )


class RunEvent(Base):
    """What happened in a run, in order. The page of the run polls it."""

    __tablename__ = "run_events"
    __table_args__ = (Index("ix_run_events_run_id_id", "run_id", "id"),)

    id: Mapped[int] = mapped_column(BigInteger().with_variant(Integer, "sqlite"), primary_key=True, autoincrement=True)
    run_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("workflow_runs.id", ondelete="CASCADE"))
    step_id: Mapped[str | None] = mapped_column(String(40), default=None)
    level: Mapped[str] = mapped_column(String(10), default="info")  # "info" | "warning" | "error"
    message: Mapped[str] = mapped_column(String(500))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class RunStart(Base):
    """One row for every start and every new try of a run.

    The daily limit counts these rows and not the runs, which their owner can delete.
    """

    __tablename__ = "run_starts"
    __table_args__ = (Index("ix_run_starts_user_created", "user_id", "created_at"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class Trigger(Base):
    """What starts runs of a workflow without a person: a schedule, a request to a secret address, or an upload.

    A row fills the columns of its kind and leaves the others empty.
    """

    __tablename__ = "triggers"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    workflow_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("workflows.id", ondelete="CASCADE"), index=True)
    kind: Mapped[str] = mapped_column(String(20))  # a `TriggerKind`
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    # What its owner should know: the last time that was skipped, or why it was switched off.
    note: Mapped[str | None] = mapped_column(String(500), default=None)
    # Runs up to this time are not counted as failures in a row: it was enabled again since.
    failures_after: Mapped[datetime | None] = mapped_column(UTCDateTime, default=None)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)

    # A `Schedule`, and when it is due next. Empty while the trigger is switched off.
    schedule: Mapped[dict[str, Any] | None] = mapped_column(default=None)
    next_at: Mapped[datetime | None] = mapped_column(UTCDateTime, index=True, default=None)

    # Webhook. The address ends in a token that only its owner has; here is its SHA-256.
    token_hash: Mapped[str | None] = mapped_column(String(64), unique=True, default=None)
    address_hint: Mapped[str | None] = mapped_column(String(4), default=None)  # the end of the token
    require_signature: Mapped[bool | None] = mapped_column(Boolean, default=None)
    signing_secret: Mapped[str | None] = mapped_column(Text, default=None)  # encrypted like a connection

    dataset_name: Mapped[str | None] = mapped_column(String(200), default=None)


class TriggerEvent(Base):
    """What a webhook trigger remembers of a request it has accepted, so that the same request starts nothing again.

    One row for its signature and one for its Idempotency-Key, whichever of the two it has. The key
    is a hash. The pair is the primary key: the database itself refuses a second one. Rows are kept
    for a day.
    """

    __tablename__ = "trigger_events"

    trigger_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("triggers.id", ondelete="CASCADE"), primary_key=True)
    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, index=True, default=utcnow)


class Connection(Base):
    """Sign-in details for a service, encrypted. The API shows `summary`, never the details."""

    __tablename__ = "connections"
    __table_args__ = (Index("ix_connections_user_created", "user_id", "created_at"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(80))
    kind: Mapped[str] = mapped_column(String(20))  # a `ConnectionKind`
    summary: Mapped[str] = mapped_column(String(200))
    encrypted: Mapped[str] = mapped_column(Text)
    tested_at: Mapped[datetime | None] = mapped_column(UTCDateTime, default=None)
    test_error: Mapped[str | None] = mapped_column(String(500), default=None)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class Delivery(Base):
    """One message of a deliver step. Its id is sent along, so a receiver can recognise a repeat."""

    __tablename__ = "deliveries"
    __table_args__ = (Index("ix_deliveries_user_created", "user_id", "created_at"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    step_run_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("step_runs.id", ondelete="CASCADE"), unique=True)
    # A copy of the connection's summary: the history stays readable when the connection is deleted.
    target: Mapped[str] = mapped_column(String(200))
    status: Mapped[str] = mapped_column(String(20), default=DeliveryStatus.SENDING.value)
    detail: Mapped[str | None] = mapped_column(String(500), default=None)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    finished_at: Mapped[datetime | None] = mapped_column(UTCDateTime, default=None)
