"""Workflows, their published versions, their runs and the approvals that wait. Scoped to the owner."""

from __future__ import annotations

import logging
import uuid
from collections.abc import Mapping
from datetime import timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.db import count_rows, lock_row, utcnow
from app.core.exceptions import AppError, ConflictError, NotFoundError, QuotaExceededError
from app.models import Connection, Delivery, RunEvent, StepRun, StepStatus, User, Workflow, WorkflowRun, WorkflowVersion
from app.models.workflow import ACTIVE_RUN_STATUSES
from app.schemas.workflow import (
    ApprovalOut,
    DeliveryOut,
    LastRun,
    RunOut,
    RunSummary,
    StepRunOut,
    WorkflowOut,
    WorkflowSummary,
)
from app.workflows import engine
from app.workflows.definition import WorkflowDefinition
from app.workflows.validation import ValidationResult, validate
from app.workflows.values import StepOutput

logger = logging.getLogger(__name__)


class InvalidWorkflow(AppError):
    """The draft has errors. The answer carries all of them, so that the builder can point at each."""

    status_code = 422
    code = "workflow_invalid"

    def __init__(self, problems: ValidationResult):
        count = len(problems.errors)
        super().__init__(f"The workflow has {count} problem{'' if count == 1 else 's'} to solve first.")
        self.details = problems.model_dump(mode="json")


# ---------------------------------------------------------------- workflows


def get_workflow(db: Session, user_id: uuid.UUID, workflow_id: uuid.UUID) -> Workflow:
    """Fetch a workflow the user owns. Someone else's workflow is reported as not found."""
    workflow = db.scalar(select(Workflow).where(Workflow.id == workflow_id, Workflow.user_id == user_id))
    if workflow is None:
        raise NotFoundError("Workflow not found.")
    return workflow


def find_problems(db: Session, user_id: uuid.UUID, definition: WorkflowDefinition) -> ValidationResult:
    rows = db.execute(select(Connection.id, Connection.kind).where(Connection.user_id == user_id)).all()
    return validate(definition, {row.id: row.kind for row in rows})


def _summary(workflow: Workflow, last_run: WorkflowRun | None) -> WorkflowSummary:
    return WorkflowSummary(
        id=workflow.id,
        name=workflow.name,
        description=workflow.description,
        revision=workflow.revision,
        published_version=workflow.published_version,
        has_unpublished_changes=workflow.revision != workflow.published_revision,
        created_at=workflow.created_at,
        updated_at=workflow.updated_at,
        last_run=LastRun.model_validate(last_run) if last_run else None,
    )


def to_out(db: Session, workflow: Workflow) -> WorkflowOut:
    definition = WorkflowDefinition.model_validate(workflow.draft)
    last_run = _last_runs(db, [workflow.id]).get(workflow.id)
    return WorkflowOut(
        **_summary(workflow, last_run).model_dump(),
        definition=definition,
        problems=find_problems(db, workflow.user_id, definition),
    )


def _last_runs(db: Session, workflow_ids: list[uuid.UUID]) -> dict[uuid.UUID, WorkflowRun]:
    newest = (
        select(
            WorkflowRun.id,
            func.row_number()
            .over(partition_by=WorkflowRun.workflow_id, order_by=(WorkflowRun.created_at.desc(), WorkflowRun.id))
            .label("place"),
        )
        .where(WorkflowRun.workflow_id.in_(workflow_ids))
        .subquery()
    )
    rows = db.scalars(select(WorkflowRun).join(newest, newest.c.id == WorkflowRun.id).where(newest.c.place == 1))
    return {row.workflow_id: row for row in rows}


def list_workflows(db: Session, user_id: uuid.UUID, *, limit: int, offset: int) -> tuple[list[WorkflowSummary], int]:
    total = count_rows(db, Workflow, Workflow.user_id == user_id)
    rows = db.scalars(
        select(Workflow)
        .where(Workflow.user_id == user_id)
        .order_by(Workflow.updated_at.desc(), Workflow.id)
        .limit(limit)
        .offset(offset)
    ).all()
    last_runs = _last_runs(db, [row.id for row in rows])
    return [_summary(row, last_runs.get(row.id)) for row in rows], total


def create_workflow(
    db: Session, user_id: uuid.UUID, *, name: str, description: str, definition: WorkflowDefinition
) -> Workflow:
    lock_row(db, User, user_id)
    limit = get_settings().max_workflows_per_user
    if count_rows(db, Workflow, Workflow.user_id == user_id) >= limit:
        raise QuotaExceededError(
            f"You have reached the limit of {limit} workflows. Delete one to create another.",
            code="workflow_limit_reached",
        )
    workflow = Workflow(user_id=user_id, name=name, description=description, draft=definition.model_dump(mode="json"))
    db.add(workflow)
    db.commit()
    return workflow


def _locked(db: Session, workflow: Workflow, revision: int) -> None:
    """Hold the workflow, provided that nobody has saved it since the user saw this revision."""
    lock_row(db, Workflow, workflow.id)
    db.refresh(workflow)
    if workflow.revision != revision:
        raise ConflictError(
            "This workflow was changed in another tab or window. Reload it to see the latest version.",
            code="workflow_changed",
        )


def save_workflow(
    db: Session,
    workflow: Workflow,
    *,
    revision: int,
    name: str | None,
    description: str | None,
    definition: WorkflowDefinition | None,
) -> Workflow:
    _locked(db, workflow, revision)
    if name is not None:
        workflow.name = name
    if description is not None:
        workflow.description = description
    if definition is not None:
        draft = definition.model_dump(mode="json")
        if draft != workflow.draft:
            # Only a change of the steps is one that needs publishing.
            workflow.draft = draft
            workflow.revision += 1
    workflow.updated_at = utcnow()
    db.commit()
    return workflow


def publish(db: Session, workflow: Workflow, *, revision: int) -> Workflow:
    """Lock the draft into a new version. Refused with every problem when it has errors."""
    _locked(db, workflow, revision)
    definition = WorkflowDefinition.model_validate(workflow.draft)
    problems = find_problems(db, workflow.user_id, definition)
    if not problems.ok:
        raise InvalidWorkflow(problems)
    if workflow.published_revision != workflow.revision:
        newest = db.scalar(select(func.max(WorkflowVersion.number)).where(WorkflowVersion.workflow_id == workflow.id))
        number = (newest or 0) + 1
        db.add(WorkflowVersion(workflow_id=workflow.id, number=number, definition=workflow.draft))
        workflow.published_version = number
        workflow.published_revision = workflow.revision
        workflow.updated_at = utcnow()
    db.commit()
    return workflow


def list_versions(db: Session, workflow: Workflow) -> list[WorkflowVersion]:
    statement = select(WorkflowVersion).where(WorkflowVersion.workflow_id == workflow.id)
    return list(db.scalars(statement.order_by(WorkflowVersion.number.desc()).limit(200)).all())


def get_version(db: Session, workflow: Workflow, number: int) -> WorkflowVersion:
    version = db.scalar(
        select(WorkflowVersion).where(WorkflowVersion.workflow_id == workflow.id, WorkflowVersion.number == number)
    )
    if version is None:
        raise NotFoundError("Version not found.")
    return version


def delete_workflow(db: Session, workflow: Workflow) -> None:
    """Delete a workflow with its versions and runs. Reports and analyses that it made stay."""
    active = count_rows(
        db, WorkflowRun, WorkflowRun.workflow_id == workflow.id, WorkflowRun.status.in_(ACTIVE_RUN_STATUSES)
    )
    if active:
        raise ConflictError("Cancel the runs of this workflow before deleting it.", code="run_active")
    db.delete(workflow)
    db.commit()


# ---------------------------------------------------------------- runs


def _enforce_run_limits(db: Session, user_id: uuid.UUID, *, new: bool) -> None:
    """Refuse a run that is over a limit. The account must be locked, or two requests could both pass."""
    settings = get_settings()
    own = WorkflowRun.user_id == user_id
    if count_rows(db, WorkflowRun, own, WorkflowRun.status == "running") >= settings.max_active_runs_per_user:
        raise ConflictError(
            f"{settings.max_active_runs_per_user} runs are already in progress. Wait for one to end or cancel it.",
            code="too_many_active_runs",
        )
    since = utcnow() - timedelta(hours=24)
    if new and count_rows(db, WorkflowRun, own, WorkflowRun.created_at >= since) >= settings.daily_run_limit:
        raise QuotaExceededError(
            f"You have used all {settings.daily_run_limit} runs available in a 24-hour period. Please try again later.",
            code="daily_run_limit_reached",
        )


def start_run(db: Session, workflow: Workflow) -> WorkflowRun:
    """Run the published version."""
    if workflow.published_version is None:
        raise ConflictError("Publish the workflow before you run it.", code="not_published")
    version = get_version(db, workflow, workflow.published_version)
    return _start(db, workflow, WorkflowDefinition.model_validate(version.definition), version.number)


def start_test(db: Session, workflow: Workflow, *, revision: int) -> WorkflowRun:
    """Run the draft with real data and without sending anything."""
    _locked(db, workflow, revision)
    definition = WorkflowDefinition.model_validate(workflow.draft)
    problems = find_problems(db, workflow.user_id, definition)
    if not problems.ok:
        raise InvalidWorkflow(problems)
    return _start(db, workflow, definition, None)


def _start(db: Session, workflow: Workflow, definition: WorkflowDefinition, version: int | None) -> WorkflowRun:
    lock_row(db, User, workflow.user_id)
    _enforce_run_limits(db, workflow.user_id, new=True)
    run = engine.create_run(
        db,
        user_id=workflow.user_id,
        workflow_id=workflow.id,
        workflow_name=workflow.name,
        definition=definition,
        version=version,
        trigger="manual" if version else "test",
    )
    db.commit()
    logger.info("workflow run started", extra={"run_id": str(run.id), "steps": len(definition.steps)})
    return run


def get_run(db: Session, user_id: uuid.UUID, run_id: uuid.UUID) -> WorkflowRun:
    """Fetch a run the user owns. Someone else's run is reported as not found."""
    run = db.scalar(select(WorkflowRun).where(WorkflowRun.id == run_id, WorkflowRun.user_id == user_id))
    if run is None:
        raise NotFoundError("Run not found.")
    return run


def list_runs(
    db: Session, user_id: uuid.UUID, *, limit: int, offset: int, workflow_id: uuid.UUID | None, status: str | None
) -> tuple[list[WorkflowRun], int]:
    conditions = [WorkflowRun.user_id == user_id]
    if workflow_id is not None:
        conditions.append(WorkflowRun.workflow_id == workflow_id)
    if status is not None:
        conditions.append(WorkflowRun.status == status)
    total = count_rows(db, WorkflowRun, *conditions)
    statement = select(WorkflowRun).where(*conditions).order_by(WorkflowRun.created_at.desc(), WorkflowRun.id)
    return list(db.scalars(statement.limit(limit).offset(offset)).all()), total


def run_out(db: Session, run: WorkflowRun) -> RunOut:
    steps = db.scalars(select(StepRun).where(StepRun.run_id == run.id).order_by(StepRun.position)).all()
    deliveries: Mapping[uuid.UUID, Delivery] = {
        row.step_run_id: row
        for row in db.scalars(select(Delivery).where(Delivery.step_run_id.in_([step.id for step in steps])))
    }
    listed = []
    for step in steps:
        out = StepRunOut.model_validate(step)
        if step.id in deliveries:
            out.delivery = DeliveryOut.model_validate(deliveries[step.id])
        listed.append(out)
    return RunOut(
        **RunSummary.model_validate(run).model_dump(),
        definition=WorkflowDefinition.model_validate(run.definition),
        steps=listed,
    )


def list_events(db: Session, run: WorkflowRun, *, after: int) -> list[RunEvent]:
    statement = select(RunEvent).where(RunEvent.run_id == run.id, RunEvent.id > after)
    return list(db.scalars(statement.order_by(RunEvent.id).limit(200)).all())


def cancel_run(db: Session, run: WorkflowRun) -> None:
    engine.cancel_run(db, run.id)
    db.commit()


def retry_run(db: Session, run: WorkflowRun, *, send_again: bool) -> None:
    lock_row(db, User, run.user_id)
    _enforce_run_limits(db, run.user_id, new=False)
    engine.retry_run(db, run.id, send_again=send_again)
    db.commit()


def confirm_delivery(db: Session, run: WorkflowRun, step_run_id: uuid.UUID, *, by: str) -> None:
    engine.confirm_delivery(db, run.id, step_run_id, by=by)
    db.commit()


def delete_run(db: Session, run: WorkflowRun) -> None:
    if run.status in ACTIVE_RUN_STATUSES:
        raise ConflictError("Cancel the run before deleting it.", code="run_active")
    db.delete(run)
    db.commit()


# ---------------------------------------------------------------- approvals


def list_approvals(db: Session, user_id: uuid.UUID, *, limit: int, offset: int) -> tuple[list[ApprovalOut], int]:
    """The approvals that wait for an answer, the oldest first."""
    waiting = (
        StepRun.user_id == user_id,
        StepRun.type == "approval",
        StepRun.status == StepStatus.WAITING.value,
    )
    rows = db.execute(
        select(StepRun, WorkflowRun)
        .join(WorkflowRun, WorkflowRun.id == StepRun.run_id)
        .where(*waiting)
        .order_by(StepRun.started_at, StepRun.id)
        .limit(limit)
        .offset(offset)
    ).all()
    items = [
        ApprovalOut(
            id=step.id,
            run_id=run.id,
            workflow_id=run.workflow_id,
            workflow_name=run.workflow_name,
            is_test=run.is_test,
            name=step.name,
            message=StepOutput.model_validate(step.output or {}).message or "",
            waiting_since=step.started_at or run.created_at,
        )
        for step, run in rows
    ]
    return items, count_rows(db, StepRun, *waiting)


def decide(db: Session, user: User, approval_id: uuid.UUID, *, approve: bool, comment: str) -> uuid.UUID:
    """Answer an approval of the user. Returns the id of its run."""
    run_id = db.scalar(
        select(StepRun.run_id).where(StepRun.id == approval_id, StepRun.user_id == user.id, StepRun.type == "approval")
    )
    if run_id is None:
        raise NotFoundError("Approval not found.")
    engine.decide(db, run_id, approval_id, approve=approve, by=user.name, comment=comment)
    db.commit()
    return run_id
