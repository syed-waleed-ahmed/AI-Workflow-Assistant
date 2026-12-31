"""Requests to the assistant of the builder: who may ask, what is kept, and what the worker needs to know."""

from __future__ import annotations

import logging
import uuid
from datetime import datetime, timedelta
from typing import Literal

import pandas as pd
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.assistant import CALLS_PER_REQUEST
from app.assistant.prompt import MAX_DATASETS, MAX_EXCHANGES, DatasetInfo, Exchange
from app.assistant.propose import Context
from app.core.config import get_settings
from app.core.db import count_rows, lock_row, utcnow
from app.core.exceptions import ConflictError, NotFoundError, QuotaExceededError
from app.models import (
    AnalystSetup,
    AssistantAsk,
    AssistantMessage,
    AssistantStatus,
    Connection,
    Dataset,
    User,
    Workflow,
)
from app.models.assistant import ACTIVE_STATUSES
from app.schemas.assistant import AssistantConversation, AssistantMessageOut
from app.services import dataset_service, usage_service
from app.workflows import runners
from app.workflows.definition import GetDataStep, NewestDataset, SavedDataset, WorkflowDefinition

logger = logging.getLogger(__name__)

WINDOW = timedelta(hours=24)
MAX_MESSAGES_KEPT = 20


def enabled() -> bool:
    settings = get_settings()
    return settings.workflows_enabled and settings.assistant_enabled


def _asked_today(db: Session, user_id: uuid.UUID) -> int:
    return count_rows(db, AssistantAsk, AssistantAsk.user_id == user_id, AssistantAsk.created_at >= utcnow() - WINDOW)


def _enforce_limits(db: Session, user_id: uuid.UUID) -> None:
    """Refuse a request that is over a limit. The account must be locked, or two requests could both pass."""
    settings = get_settings()
    own = AssistantMessage.user_id == user_id
    if count_rows(db, AssistantMessage, own, AssistantMessage.status.in_(ACTIVE_STATUSES)):
        raise ConflictError(
            "The assistant is still working on your last request. Wait for its answer first.", code="assistant_busy"
        )
    if _asked_today(db, user_id) >= settings.daily_assistant_limit:
        raise QuotaExceededError(
            f"You have used all {settings.daily_assistant_limit} requests to the assistant available in a "
            "24-hour period. Please try again later.",
            code="daily_assistant_limit_reached",
        )
    if available_at := usage_service.model_available_from(db, calls=CALLS_PER_REQUEST):
        raise usage_service.site_limit_reached(available_at)


def ask(db: Session, workflow: Workflow, *, request: str, definition: WorkflowDefinition) -> AssistantMessage:
    """Queue a request about a draft. What is counted is the request itself: clearing the conversation frees nothing."""
    user_id = workflow.user_id
    lock_row(db, User, user_id)
    _enforce_limits(db, user_id)
    db.add(AssistantAsk(user_id=user_id))
    db.execute(
        delete(AssistantAsk).where(AssistantAsk.user_id == user_id, AssistantAsk.created_at < utcnow() - 2 * WINDOW)
    )
    message = AssistantMessage(
        user_id=user_id, workflow_id=workflow.id, request=request, draft=definition.model_dump(mode="json")
    )
    db.add(message)
    db.flush()
    kept = (
        select(AssistantMessage.id)
        .where(AssistantMessage.workflow_id == workflow.id)
        .order_by(AssistantMessage.created_at.desc(), AssistantMessage.id)
        .limit(MAX_MESSAGES_KEPT)
    )
    old = AssistantMessage.id.not_in(set(db.scalars(kept)) | {message.id})
    db.execute(delete(AssistantMessage).where(AssistantMessage.workflow_id == workflow.id, old))
    db.commit()
    logger.info("assistant asked", extra={"workflow_id": str(workflow.id)})
    return message


def get_message(db: Session, workflow: Workflow, message_id: uuid.UUID) -> AssistantMessage:
    message = db.scalar(
        select(AssistantMessage).where(AssistantMessage.id == message_id, AssistantMessage.workflow_id == workflow.id)
    )
    if message is None:
        raise NotFoundError("Message not found.")
    return message


def conversation(db: Session, workflow: Workflow) -> AssistantConversation:
    rows = db.scalars(
        select(AssistantMessage)
        .where(AssistantMessage.workflow_id == workflow.id)
        .order_by(AssistantMessage.created_at, AssistantMessage.id)
    ).all()
    return AssistantConversation(
        items=[to_out(row) for row in rows],
        requests_today=_asked_today(db, workflow.user_id),
        daily_limit=get_settings().daily_assistant_limit,
        available_at=usage_service.model_available_from(db, calls=CALLS_PER_REQUEST),
    )


def to_out(message: AssistantMessage) -> AssistantMessageOut:
    return AssistantMessageOut(
        id=message.id,
        request=message.request,
        status=message.status,  # type: ignore[arg-type]
        answer=message.answer,
        proposal=WorkflowDefinition.model_validate(message.proposal) if message.proposal else None,
        problems=[str(item) for item in message.problems or []],
        for_person=[str(item) for item in message.for_person or []],
        error=message.error,
        decision=message.decision,  # type: ignore[arg-type]
        created_at=message.created_at,
        finished_at=message.finished_at,
    )


def decide(db: Session, message: AssistantMessage, decision: Literal["accepted", "rejected"]) -> AssistantMessage:
    """Keep what the person did with a proposal. The draft itself is saved by the builder, like any edit."""
    if message.status != AssistantStatus.ANSWERED.value or message.proposal is None:
        raise ConflictError("This answer has no proposal to decide on.", code="no_proposal")
    message.decision = decision
    db.commit()
    return message


def remove(db: Session, message: AssistantMessage) -> None:
    """Take one request out of the conversation.

    For a request that is still being answered this is how a person stops it: the worker finds the
    row gone and saves nothing.
    """
    db.delete(message)
    db.commit()


def clear(db: Session, workflow: Workflow) -> None:
    """Forget the conversation about a workflow. A request that is still being answered stays."""
    db.execute(
        delete(AssistantMessage).where(
            AssistantMessage.workflow_id == workflow.id, AssistantMessage.status.not_in(ACTIVE_STATUSES)
        )
    )
    db.commit()


# ---------------------------------------------------------------- for the worker


def _info(dataset: Dataset) -> DatasetInfo:
    columns = tuple(
        (str(column.get("name")), str(column.get("kind"))) for column in (dataset.profile or {}).get("columns", [])
    )
    return DatasetInfo(id=dataset.id, name=dataset.name, rows=dataset.row_count, columns=columns)


def _datasets(db: Session, user_id: uuid.UUID, draft: WorkflowDefinition) -> list[DatasetInfo]:
    """The datasets the model is shown: those the draft names, then the newest ones of the account."""
    saved = (Dataset.user_id == user_id, Dataset.expires_at.is_(None))
    named = {
        step.config.dataset_id
        for step in draft.steps
        if isinstance(step, GetDataStep) and isinstance(step.config, SavedDataset) and step.config.dataset_id
    }
    first = list(db.scalars(select(Dataset).where(*saved, Dataset.id.in_(named)).order_by(Dataset.created_at.desc())))
    newest = db.scalars(select(Dataset).where(*saved).order_by(Dataset.created_at.desc()).limit(MAX_DATASETS))
    rest = [dataset for dataset in newest if dataset.id not in named]
    return [_info(dataset) for dataset in (first + rest)[: max(MAX_DATASETS, len(first))]]


def context_for(
    db: Session, user_id: uuid.UUID, workflow_id: uuid.UUID, draft: WorkflowDefinition, *, before: datetime
) -> Context:
    """What the assistant knows about the account, read now: the worker has no session while the model answers."""
    connections = db.execute(select(Connection.id, Connection.kind).where(Connection.user_id == user_id)).all()
    earlier = db.scalars(
        select(AssistantMessage)
        .where(
            AssistantMessage.workflow_id == workflow_id,
            AssistantMessage.status == AssistantStatus.ANSWERED.value,
            AssistantMessage.created_at < before,
        )
        .order_by(AssistantMessage.created_at.desc())
        .limit(MAX_EXCHANGES)
    ).all()

    def load(config: SavedDataset | NewestDataset) -> pd.DataFrame:
        dataset = runners.own_dataset(user_id, config)
        return dataset_service.load_frame(dataset, wait_seconds=runners.LOAD_WAIT_SECONDS)

    return Context(
        datasets=_datasets(db, user_id, draft),
        connections={row.id: row.kind for row in connections},
        setups=set(db.scalars(select(AnalystSetup.id).where(AnalystSetup.user_id == user_id))),
        load=load,
        history=[Exchange(row.request, row.answer or "") for row in reversed(earlier)],
    )
