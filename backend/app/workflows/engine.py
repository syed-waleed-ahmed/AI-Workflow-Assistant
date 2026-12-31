"""Every change of a run and its steps.

All of them follow one pattern, in one transaction: lock the run, change the step, ask `plan_next`
what follows and store that too. So there is no moment in which a step is finished and the next one
is not known, and a crash can only happen before a change or after all of it. Two steps that finish
together wait for each other at the lock.

Nothing here calls a service or computes with data; that is `runners`. The worker connects the two.
"""

from __future__ import annotations

import logging
import uuid
from collections.abc import Collection, Mapping
from datetime import datetime, timedelta
from typing import Any, Literal

from sqlalchemy import or_, select, update
from sqlalchemy.orm import Session, undefer

from app.core.config import get_settings
from app.core.db import lock_row, utcnow
from app.core.exceptions import ConflictError, NotFoundError
from app.models import (
    Analysis,
    AnalysisStatus,
    Dataset,
    Delivery,
    DeliveryStatus,
    Report,
    RunEvent,
    RunStatus,
    StepRun,
    StepStatus,
    WorkflowRun,
)
from app.models.analysis import ACTIVE_STATUSES as ACTIVE_ANALYSIS_STATUSES
from app.models.workflow import ACTIVE_RUN_STATUSES
from app.schemas.report import ReportContent
from app.services import analysis_service
from app.utils.plain_text import without_control_characters
from app.workers.lease import Lease
from app.workflows import pause, planning
from app.workflows.definition import WorkflowDefinition, input_of
from app.workflows.graph import ancestors, in_order, parents
from app.workflows.values import References, StepOutput, report_values

logger = logging.getLogger(__name__)

# By hand, as a test of the draft, or by a trigger of that kind.
StartedBy = Literal["manual", "test", "schedule", "webhook", "dataset"]

# What planning calls each state. For planning, a step that is queued has started.
_PLANNING_STATE: dict[str, planning.StepState] = {
    StepStatus.PENDING.value: "pending",
    StepStatus.QUEUED.value: "running",
    StepStatus.RUNNING.value: "running",
    StepStatus.WAITING.value: "waiting",
    StepStatus.SUCCEEDED.value: "succeeded",
    StepStatus.FAILED.value: "failed",
    StepStatus.SKIPPED.value: "skipped",
    StepStatus.CANCELLED.value: "cancelled",
}
_SKIP_SENTENCES: dict[planning.SkipReason, str] = {
    "branch_not_taken": "skipped, because the condition before it went the other way",
    "earlier_step_failed": "skipped, because a step before it failed",
    "earlier_step_cancelled": "skipped, because a step before it was cancelled or rejected",
}
_RUN_SENTENCES: dict[str, tuple[str, str]] = {
    RunStatus.SUCCEEDED.value: ("info", "The run is finished."),
    RunStatus.FAILED.value: ("error", "The run has failed."),
    RunStatus.CANCELLED.value: ("warning", "The run was cancelled."),
}


# ---------------------------------------------------------------- shared by all changes


def add_event(db: Session, run_id: uuid.UUID, message: str, step_id: str | None = None, level: str = "info") -> None:
    text = without_control_characters(message)
    text = text if len(text) <= 500 else text[:499] + "…"
    db.add(RunEvent(run_id=run_id, step_id=step_id, level=level, message=text))


def lock_run(db: Session, run_id: uuid.UUID) -> WorkflowRun | None:
    """The run as it is now, held until the transaction ends. None when it was deleted."""
    lock_row(db, WorkflowRun, run_id)
    return db.scalar(
        select(WorkflowRun)
        .where(WorkflowRun.id == run_id)
        .options(undefer(WorkflowRun.definition))
        .execution_options(populate_existing=True)
    )


def steps_of(db: Session, run_id: uuid.UUID) -> list[StepRun]:
    db.flush()
    statement = select(StepRun).where(StepRun.run_id == run_id).order_by(StepRun.position)
    return list(db.scalars(statement.execution_options(populate_existing=True)).all())


def definition_of(run: WorkflowRun) -> WorkflowDefinition:
    return WorkflowDefinition.model_validate(run.definition)


def _planning_states(steps: Collection[StepRun]) -> dict[str, planning.StepStatus]:
    return {
        step.step_id: planning.StepStatus(_PLANNING_STATE[step.status], (step.output or {}).get("branch"))
        for step in steps
    }


def advance(db: Session, run: WorkflowRun) -> None:
    """Store what follows from the present state of the steps. The run must be locked."""
    steps = {step.step_id: step for step in steps_of(db, run.id)}
    following = planning.plan_next(definition_of(run), _planning_states(steps.values()))
    now = utcnow()
    for name in following.start:
        steps[name].status = StepStatus.QUEUED.value
        steps[name].available_at = now
    for name, reason in following.skip.items():
        steps[name].status = StepStatus.SKIPPED.value
        steps[name].skip_reason = reason
        steps[name].finished_at = now
        add_event(db, run.id, f"'{steps[name].name}' was {_SKIP_SENTENCES[reason]}.", name)
    run.status = following.run
    if following.run in _RUN_SENTENCES:
        run.finished_at = now
        _keep_tables_from(db, run.id, now)
        level, sentence = _RUN_SENTENCES[following.run]
        add_event(db, run.id, sentence, level=level)
        if following.run == RunStatus.FAILED.value and pause.pause_if_failing(db, run):
            add_event(db, run.id, pause.SWITCHED_OFF, level="warning")


def _keep_tables_from(db: Session, run_id: uuid.UUID, ended: datetime) -> None:
    """The tables of a run stay for some days after its end, to look at and for another try.

    Until then nothing deletes them, however long the run waits for an approval.
    """
    until = ended + timedelta(days=get_settings().run_data_days)
    db.flush()
    db.execute(
        update(Dataset)
        .where(Dataset.run_id == run_id)
        .values(expires_at=until)
        .execution_options(synchronize_session=False)
    )


def _cancel_analysis(db: Session, analysis_id: uuid.UUID | None) -> None:
    """Stop the analysis of a step, unless its owner has gone on with a question of their own."""
    analysis = db.get(Analysis, analysis_id) if analysis_id else None
    if analysis is not None and analysis.turn == 1:
        analysis_service.request_cancel(db, analysis)


# ---------------------------------------------------------------- changes by the worker


def finish_step(
    db: Session,
    run_id: uuid.UUID,
    step_name: str,
    lease: Lease,
    status: StepStatus,
    *,
    message: str,
    output: StepOutput | None = None,
    error: str | None = None,
    delivery: DeliveryStatus | None = None,
    table: Dataset | None = None,
) -> None:
    """Save how a step that a worker holds has ended, and what follows. Raises `LeaseLost`, too late to save."""
    run = lock_run(db, run_id)
    values: dict[str, Any] = {"status": status.value, "error": error, "finished_at": utcnow(), "claim_token": None}
    if table is not None:
        db.add(table)
        db.flush()
    if output is not None:
        values["output"] = output.model_dump(mode="json")
    lease.write(db, **values)
    if delivery is not None:
        settle_delivery(db, lease.row_id, delivery, error or (output.summary if output else ""))
    if run is None:  # pragma: no cover - its steps are deleted with it, so the lease is lost first
        return
    level = "error" if status is StepStatus.FAILED else "info"
    add_event(db, run.id, message, step_name, level)
    advance(db, run)


def put_back(
    db: Session, run_id: uuid.UUID, step_name: str, lease: Lease, *, seconds: float, message: str, counts: bool
) -> None:
    """Queue a held step again after a pause. When the run is being cancelled, the step ends instead."""
    run = lock_run(db, run_id)
    if run is not None and run.cancel_requested:
        lease.write(db, status=StepStatus.CANCELLED.value, error="Cancelled.", finished_at=utcnow(), claim_token=None)
        advance(db, run)
        return
    values: dict[str, Any] = {} if counts else {"attempts": StepRun.attempts - 1}
    lease.write(
        db,
        status=StepStatus.QUEUED.value,
        available_at=utcnow() + timedelta(seconds=seconds),
        heartbeat_at=None,
        claim_token=None,
        **values,
    )
    add_event(db, run_id, message, step_name, "warning" if counts else "info")


def wait_for_answer(
    db: Session, run_id: uuid.UUID, step_name: str, lease: Lease, *, message: str, **values: Any
) -> None:
    """Leave a held step waiting for a person or an analysis, which frees the worker.

    When the run is being cancelled, the step ends instead, and so does the analysis it has just
    asked for: nobody waits for that one any more.
    """
    run = lock_run(db, run_id)
    if run is not None and run.cancel_requested:
        lease.write(db, status=StepStatus.CANCELLED.value, error="Cancelled.", finished_at=utcnow(), claim_token=None)
        _cancel_analysis(db, values.get("analysis_id"))
    else:
        lease.write(db, status=StepStatus.WAITING.value, claim_token=None, heartbeat_at=None, **values)
        add_event(db, run_id, message, step_name)
    if run is not None:
        advance(db, run)


def settle_delivery(db: Session, step_run_id: uuid.UUID, status: DeliveryStatus, detail: str) -> None:
    db.execute(
        update(Delivery)
        .where(Delivery.step_run_id == step_run_id)
        .values(status=status.value, detail=detail[:500] or None, finished_at=utcnow())
        .execution_options(synchronize_session=False)
    )


def is_sending(db: Session, step_run_id: uuid.UUID) -> bool:
    status = db.scalar(select(Delivery.status).where(Delivery.step_run_id == step_run_id))
    return status == DeliveryStatus.SENDING.value


def answered_analyses(db: Session) -> list[tuple[uuid.UUID, uuid.UUID]]:
    """The run and step ids of analyse steps whose analysis has ended."""
    rows = db.execute(
        select(StepRun.run_id, StepRun.id)
        .outerjoin(Analysis, Analysis.id == StepRun.analysis_id)
        .where(
            StepRun.status == StepStatus.WAITING.value,
            StepRun.type == "analyse",
            or_(
                Analysis.id.is_(None),
                Analysis.status.not_in(ACTIVE_ANALYSIS_STATUSES),
                Analysis.turn > 1,  # the user already asks the next question
            ),
        )
    ).all()
    return [(row.run_id, row.id) for row in rows]


def take_analysis_result(db: Session, run_id: uuid.UUID, step_run_id: uuid.UUID) -> None:
    """End an analyse step with the first report of its analysis, or with the reason that there is none."""
    run = lock_run(db, run_id)
    step = db.get(StepRun, step_run_id, populate_existing=True)
    if run is None or step is None or step.status != StepStatus.WAITING.value:
        return
    analysis = db.get(Analysis, step.analysis_id, populate_existing=True) if step.analysis_id else None
    report = None
    if analysis is not None:
        report = db.scalar(select(Report).where(Report.analysis_id == analysis.id, Report.turn == 1))
    step.finished_at = utcnow()
    if report is not None:
        content = ReportContent.model_validate(report.content)
        output = StepOutput(
            summary=content.executive_summary,
            values=report_values(content),
            references=References(analysis_id=report.analysis_id, report_id=report.id, dataset_id=_dataset_of(step)),
        )
        step.status, step.output = StepStatus.SUCCEEDED.value, output.model_dump(mode="json")
        add_event(db, run.id, f"'{step.name}' has its report.", step.step_id)
    elif analysis is not None and analysis.status == AnalysisStatus.CANCELLED.value:
        step.status, step.error = StepStatus.CANCELLED.value, "The analysis was cancelled."
        add_event(db, run.id, f"The analysis of '{step.name}' was cancelled.", step.step_id, "warning")
    else:
        step.status = StepStatus.FAILED.value
        step.error = (analysis.error if analysis else None) or "The analysis was deleted before it had a report."
        add_event(db, run.id, f"'{step.name}' failed: {step.error}", step.step_id, "error")
    advance(db, run)


def _dataset_of(step: StepRun) -> uuid.UUID | None:
    return StepOutput.model_validate(step.output).references.dataset_id if step.output else None


# ---------------------------------------------------------------- changes by a person


def create_run(
    db: Session,
    *,
    user_id: uuid.UUID,
    workflow_id: uuid.UUID,
    workflow_name: str,
    definition: WorkflowDefinition,
    version: int | None,
    trigger: StartedBy,
    trigger_id: uuid.UUID | None = None,
    first_event: str | None = None,
) -> WorkflowRun:
    """Store a new run with its steps. A trigger passes its id and the sentence that says who started the run."""
    run = WorkflowRun(
        user_id=user_id,
        workflow_id=workflow_id,
        workflow_name=workflow_name,
        version=version,
        definition=definition.model_dump(mode="json"),
        trigger=trigger,
        trigger_id=trigger_id,
    )
    db.add(run)
    db.flush()
    # Listed in the order in which they run, whatever the order in which they were added.
    for position, step in enumerate(in_order(definition.steps)):
        db.add(
            StepRun(run_id=run.id, user_id=user_id, step_id=step.id, position=position, name=step.name, type=step.type)
        )
    started = "The run has started." if version else "The test has started. Nothing will be sent."
    add_event(db, run.id, first_event or started)
    advance(db, run)
    return run


def _locked(db: Session, run_id: uuid.UUID) -> WorkflowRun:
    run = lock_run(db, run_id)
    if run is None:
        raise NotFoundError("Run not found.")
    return run


def cancel_run(db: Session, run_id: uuid.UUID) -> WorkflowRun:
    """Stop everything that has not started. A step that is running now still ends, with its real result."""
    run = _locked(db, run_id)
    if run.status not in ACTIVE_RUN_STATUSES:
        raise ConflictError("This run has already ended.", code="run_finished")
    run.cancel_requested = True
    stoppable = (StepStatus.PENDING.value, StepStatus.QUEUED.value, StepStatus.WAITING.value)
    # Conditional, because a worker takes a queued step without the lock of the run.
    db.execute(
        update(StepRun)
        .where(StepRun.run_id == run.id, StepRun.status.in_(stoppable))
        .values(status=StepStatus.CANCELLED.value, error="Cancelled.", finished_at=utcnow())
        .execution_options(synchronize_session=False)
    )
    for step in steps_of(db, run.id):
        if step.status == StepStatus.CANCELLED.value:
            _cancel_analysis(db, step.analysis_id)
    advance(db, run)
    return run


def decide(db: Session, run_id: uuid.UUID, step_run_id: uuid.UUID, *, approve: bool, by: str, comment: str) -> None:
    """Answer an approval. The first answer counts; a second one is refused."""
    run = _locked(db, run_id)
    step = db.get(StepRun, step_run_id, populate_existing=True)
    if step is None or step.type != "approval":
        raise NotFoundError("Approval not found.")
    if step.status != StepStatus.WAITING.value:
        raise ConflictError("This approval has already been answered or cancelled.", code="already_decided")
    output = StepOutput.model_validate(step.output or {})
    verb = "Approved" if approve else "Rejected"
    output.summary = f"{verb} by {by}." + (f" {comment}" if comment else "")
    output.values = {"decided_by": by, "comment": comment}
    step.output = output.model_dump(mode="json")
    step.status = StepStatus.SUCCEEDED.value if approve else StepStatus.CANCELLED.value
    step.finished_at = utcnow()
    add_event(db, run.id, f"'{step.name}': {output.summary}", step.step_id, "info" if approve else "warning")
    advance(db, run)


def _reset(step: StepRun) -> None:
    step.status = StepStatus.PENDING.value
    step.attempts = 0
    step.error = step.skip_reason = step.output = step.analysis_id = None
    step.started_at = step.finished_at = step.heartbeat_at = step.claim_token = None


def _reopen(run: WorkflowRun) -> None:
    run.status = RunStatus.RUNNING.value
    run.cancel_requested = False
    run.finished_at = None


def unknown_deliveries(db: Session, run_id: uuid.UUID) -> Mapping[uuid.UUID, Delivery]:
    """The deliveries of a run that may have arrived or not, by the id of their step run."""
    rows = db.scalars(
        select(Delivery)
        .join(StepRun, StepRun.id == Delivery.step_run_id)
        .where(StepRun.run_id == run_id, Delivery.status == DeliveryStatus.UNKNOWN.value)
    ).all()
    return {row.step_run_id: row for row in rows}


def retry_run(db: Session, run_id: uuid.UUID, *, send_again: bool = False) -> WorkflowRun:
    """Run the failed steps and everything below them again. All other results are kept."""
    run = _locked(db, run_id)
    if run.status != RunStatus.FAILED.value:
        raise ConflictError("Only a run that has failed can be tried again.", code="run_not_failed")
    steps = steps_of(db, run.id)
    definition = definition_of(run)
    again = set(planning.steps_to_retry(definition, _planning_states(steps)))
    if _has_lost_its_data(db, definition, steps, again):
        days = get_settings().run_data_days
        raise ConflictError(
            "The data that this run worked on is no longer there: it was deleted, or the "
            f"{days} days for which it is kept after a run have passed. Start a new run.",
            code="run_data_gone",
        )
    unknown = unknown_deliveries(db, run.id)
    if not send_again and any(step.id in unknown for step in steps if step.step_id in again):
        raise ConflictError(
            "A message of this run may already have arrived. Confirm that it should be sent again, or mark it as sent.",
            code="delivery_outcome_unknown",
        )
    for step in steps:
        if step.step_id in again:
            _reset(step)
    _reopen(run)
    add_event(db, run.id, "Trying again from the failed step.")
    advance(db, run)
    return run


def _has_lost_its_data(
    db: Session, definition: WorkflowDefinition, steps: Collection[StepRun], again: Collection[str]
) -> bool:
    """Whether a step that is to run again works on the table of a step that is kept, and that table is gone.

    Such a step would fail in the same way at every try.
    """
    kept = {step.step_id: step for step in steps if step.step_id not in again}
    sources = {input_of(step) for step in definition.steps if step.id in again}
    needed = {_dataset_of(kept[source]) for source in sources if source in kept} - {None}
    if not needed:
        return False
    return len(db.scalars(select(Dataset.id).where(Dataset.id.in_(needed))).all()) < len(needed)


def confirm_delivery(db: Session, run_id: uuid.UUID, step_run_id: uuid.UUID, *, by: str) -> WorkflowRun:
    """A person has checked that a message with an unknown outcome arrived. The run goes on after it."""
    run = _locked(db, run_id)
    delivery = unknown_deliveries(db, run.id).get(step_run_id)
    if delivery is None:
        raise ConflictError("There is no message with an unknown outcome in this step.", code="outcome_known")
    if run.status in ACTIVE_RUN_STATUSES:
        raise ConflictError("Wait until the other steps of this run have ended.", code="run_active")
    settle_delivery(db, step_run_id, DeliveryStatus.SENT, f"Marked as sent by {by}.")
    above = ancestors(parents(definition_of(run).steps))
    steps = steps_of(db, run.id)
    confirmed = next(step for step in steps if step.id == step_run_id)
    for step in steps:
        if confirmed.step_id in above[step.step_id] and step.status == StepStatus.SKIPPED.value:
            _reset(step)
    confirmed.status, confirmed.error = StepStatus.SUCCEEDED.value, None
    confirmed.output = StepOutput(summary=f"Marked as sent by {by}.").model_dump(mode="json")
    _reopen(run)
    add_event(db, run.id, f"'{confirmed.name}' was marked as sent by {by}.", confirmed.step_id)
    advance(db, run)
    return run
