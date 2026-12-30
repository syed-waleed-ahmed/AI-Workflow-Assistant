"""A trigger whose runs keep failing is switched off.

Otherwise a schedule with a broken step would use up the runs of its owner day after day, and send
the same error each time. It is looked at whenever a run fails, in the transaction that ends the run.
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import RunStatus, Trigger, WorkflowRun
from app.models.workflow import ACTIVE_RUN_STATUSES

FAILURES_IN_A_ROW = 5
NOTE = f"Switched off: its last {FAILURES_IN_A_ROW} runs failed. Switch it on again when the cause is solved."
SWITCHED_OFF = f"The trigger of this run was switched off, because its last {FAILURES_IN_A_ROW} runs failed."


def pause_if_failing(db: Session, run: WorkflowRun) -> bool:
    """Switch off the trigger of a run that has just failed, if its last runs have all failed.

    Counted are the runs that this trigger started and that have ended, since it was last switched
    on. One that succeeded or was cancelled breaks the row. Runs started by hand, tests and the runs
    of other triggers are not looked at. Returns whether the trigger was switched off.

    The trigger is not waited for. Its owner may be deleting it at this moment, which waits for
    this run in turn. Then nothing happens here, and the next failure looks again.
    """
    if run.trigger_id is None:
        return False
    db.flush()  # the end of this run has to be among the rows that are counted
    trigger = db.scalar(
        select(Trigger)
        .where(Trigger.id == run.trigger_id, Trigger.enabled)
        .with_for_update(skip_locked=True, key_share=True)
        .execution_options(populate_existing=True)
    )
    if trigger is None:
        return False
    counted = [WorkflowRun.trigger_id == trigger.id, WorkflowRun.status.not_in(ACTIVE_RUN_STATUSES)]
    if trigger.failures_after is not None:
        counted.append(WorkflowRun.created_at > trigger.failures_after)
    newest_first = (WorkflowRun.created_at.desc(), WorkflowRun.id)
    last = db.scalars(select(WorkflowRun.status).where(*counted).order_by(*newest_first).limit(FAILURES_IN_A_ROW)).all()
    if len(last) < FAILURES_IN_A_ROW or any(status != RunStatus.FAILED.value for status in last):
        return False
    trigger.enabled = False
    trigger.next_at = None
    trigger.note = NOTE
    return True
