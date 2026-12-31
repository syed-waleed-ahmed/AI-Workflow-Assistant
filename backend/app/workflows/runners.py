"""Carries out one step: loads its data, computes or calls a service, and returns what came of it.

A runner changes nothing in the database except its delivery record. What it returns is saved by the
engine, together with the steps that follow. It may therefore run twice after a crash, which only
matters for a delivery; see `_deliver`.
"""

from __future__ import annotations

import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import timedelta

import pandas as pd
from sqlalchemy import select

from app.connections import delivery, http_source, postgres_source
from app.connections.base import Message
from app.connections.details import Details
from app.connections.store import open_connection
from app.core.config import get_settings
from app.core.db import session_scope, utcnow
from app.core.exceptions import AppError, ServiceUnavailableError
from app.models import Dataset, Delivery, DeliveryStatus
from app.services import dataset_service
from app.utils.file_validation import SheetSelectionRequired
from app.workers.lease import Lease
from app.workflows.definition import (
    AnalyseStep,
    ApprovalStep,
    ComputeStep,
    ConditionStep,
    ConnectionKind,
    DeliverStep,
    EmailDelivery,
    GetDataStep,
    NewestDataset,
    PostgresData,
    SavedDataset,
    Step,
    TransformStep,
    UrlData,
    input_of,
)
from app.workflows.errors import StepError, TransientError
from app.workflows.local_steps import describe_table, run_compute, run_condition, run_transform
from app.workflows.values import References, StepOutput, fill_text, neutralise

# How long a step waits for memory that another request is using.
LOAD_WAIT_SECONDS = 120


@dataclass(frozen=True)
class Task:
    """What a runner needs to know about the step it carries out."""

    lease: Lease
    run_id: uuid.UUID
    user_id: uuid.UUID
    workflow_name: str
    is_test: bool
    step: Step
    outputs: Mapping[str, StepOutput]


@dataclass(frozen=True)
class Finished:
    output: StepOutput
    table: Dataset | None = None  # not saved yet: it is stored together with the result
    delivery: DeliveryStatus | None = None


@dataclass(frozen=True)
class AskPerson:
    output: StepOutput


@dataclass(frozen=True)
class AskModel:
    dataset_id: uuid.UUID
    question: str
    setup_id: uuid.UUID | None = None


Result = Finished | AskPerson | AskModel


def run(task: Task) -> Result:
    step = task.step
    try:
        if isinstance(step, GetDataStep):
            return _get_data(task, step)
        if isinstance(step, TransformStep):
            frame, output = run_transform(step.config, _input_frame(task))
            return _with_table(task, frame, output)
        if isinstance(step, ComputeStep):
            return Finished(run_compute(step.config, _input_frame(task)))
        if isinstance(step, AnalyseStep):
            return AskModel(_input_dataset(task), step.config.question, step.config.setup_id)
        if isinstance(step, ConditionStep):
            return Finished(run_condition(step.config, task.outputs))
        if isinstance(step, ApprovalStep):
            message = fill_text(step.config.message, task.outputs)
            return AskPerson(StepOutput(summary="Waiting for an answer.", message=message))
        return _deliver(task, step)
    except ServiceUnavailableError as exc:
        raise TransientError(exc.message) from exc
    except AppError as exc:
        raise StepError(exc.message) from exc


# ---------------------------------------------------------------- tables


def _load(task: Task, dataset_id: uuid.UUID) -> pd.DataFrame:
    with session_scope() as db:
        dataset = db.scalar(select(Dataset).where(Dataset.id == dataset_id, Dataset.user_id == task.user_id))
    if dataset is None:
        raise StepError("The data of this step is no longer there: it was deleted, or it has expired.")
    return dataset_service.load_frame(dataset, wait_seconds=LOAD_WAIT_SECONDS)


def _input_dataset(task: Task) -> uuid.UUID:
    source = input_of(task.step)
    output = task.outputs.get(source) if source else None
    dataset_id = output.references.dataset_id if output else None
    if dataset_id is None:
        raise StepError("The step that this one takes its data from has none.")
    return dataset_id


def _input_frame(task: Task) -> pd.DataFrame:
    return _load(task, _input_dataset(task))


def _with_table(task: Task, frame: pd.DataFrame, output: StepOutput) -> Finished:
    """Store the whole table for the steps after this one. The output holds only its first rows."""
    table = dataset_service.prepare_run_table(
        task.user_id,
        task.run_id,
        name=f"{task.workflow_name}: {task.step.name}",
        frame=frame,
        expires_at=utcnow() + timedelta(days=get_settings().run_data_days),
    )
    return Finished(output.model_copy(update={"references": References(dataset_id=table.id)}), table=table)


def _get_data(task: Task, step: GetDataStep) -> Finished:
    config = step.config
    if isinstance(config, SavedDataset | NewestDataset):
        dataset = own_dataset(task.user_id, config)
        output = describe_table(dataset_service.load_frame(dataset, wait_seconds=LOAD_WAIT_SECONDS))
        output.summary = f"'{dataset.name}': {output.summary}"
        output.references = References(dataset_id=dataset.id)
        return Finished(output)
    settings = get_settings()
    if isinstance(config, UrlData):
        details = _connection(task, config.connection_id, "http") if config.connection_id else None
        fetched = http_source.fetch_file(config.url, details, max_bytes=settings.max_upload_bytes)
        try:
            parsed = dataset_service.parse_file(
                fetched.filename, fetched.content, sheet=config.sheet or None, wait_seconds=LOAD_WAIT_SECONDS
            )
        except SheetSelectionRequired as exc:
            listed = ", ".join(f"'{name}'" for name in exc.sheets[:10])
            raise StepError(f"The workbook has several sheets. Name one of them in the step: {listed}.") from exc
        frame, notes = parsed.frame, parsed.notes
    else:
        frame, notes = _query(task, config)
    return _with_table(task, frame, describe_table(frame).model_copy(update={"notes": notes}))


def _query(task: Task, config: PostgresData) -> tuple[pd.DataFrame, list[str]]:
    settings = get_settings()
    details = _connection(task, config.connection_id, "postgresql")
    frame = postgres_source.run_query(
        details,
        config.sql,
        max_rows=settings.max_rows,
        max_columns=settings.max_columns,
        max_cells=settings.max_cells,
    )
    return frame, []


def own_dataset(user_id: uuid.UUID, config: SavedDataset | NewestDataset) -> Dataset:
    """The saved dataset that a step names, which is always one of this account."""
    statement = select(Dataset).where(Dataset.user_id == user_id, Dataset.expires_at.is_(None))
    if isinstance(config, SavedDataset):
        statement = statement.where(Dataset.id == config.dataset_id)
        missing = "The dataset of this step was deleted. Choose another one and publish the workflow again."
    else:
        statement = statement.where(Dataset.name == config.name.strip()).order_by(Dataset.created_at.desc()).limit(1)
        missing = f"There is no dataset with the name '{config.name.strip()}'."
    with session_scope() as db:
        dataset = db.scalar(statement)
    if dataset is None:
        raise StepError(missing)
    return dataset


def _connection(task: Task, connection_id: uuid.UUID | None, kind: ConnectionKind) -> Details:
    with session_scope() as db:
        return open_connection(db, task.user_id, connection_id, kind)


# ---------------------------------------------------------------- deliver


def _only_a_test(task: Task, step: DeliverStep) -> str:
    """What a test says in place of sending. Its draft may not have a connection that can be used yet."""
    try:
        target = _connection(task, step.config.connection_id, step.config.channel).target
    except StepError:
        return "Only a test: nothing was sent. Where this message goes is not chosen yet."
    return f"Only a test: nothing was sent to {target}."


def _deliver(task: Task, step: DeliverStep) -> Finished:
    """Send the message once.

    That it is about to leave is stored first. When this process dies before the result is stored,
    the record still says "sending", and the engine then asks a person instead of sending it again.
    """
    config = step.config
    text = fill_text(config.message, task.outputs, "slack" if config.channel == "slack" else "plain")
    subject = step.name
    if isinstance(config, EmailDelivery) and config.subject.strip():
        subject = neutralise(fill_text(config.subject, task.outputs))
    if task.is_test:
        return Finished(StepOutput(summary=_only_a_test(task, step), message=text))
    details = _connection(task, config.connection_id, config.channel)
    with session_scope() as db:
        task.lease.write(db, heartbeat_at=utcnow())  # proves that the step is still ours
        record = db.scalar(select(Delivery).where(Delivery.step_run_id == task.lease.row_id))
        if record is None:
            record = Delivery(id=uuid.uuid4(), user_id=task.user_id, step_run_id=task.lease.row_id)
            db.add(record)
        record.target, record.status = details.target, DeliveryStatus.SENDING.value
        record.detail = record.finished_at = None
        message = Message(
            id=str(record.id), subject=subject, text=text, workflow=task.workflow_name, run_id=str(task.run_id)
        )
    delivery.send(details, message)
    return Finished(StepOutput(summary=f"Sent to {details.target}.", message=text), delivery=DeliveryStatus.SENT)
