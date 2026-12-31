"""Background execution of workflow steps.

`step_runs` is the queue, in the same way as `analyses` is one for the analysis worker: a step is
claimed with a conditional UPDATE and held with a lease. There are two lanes. Steps that load tables
run in the thread of the analysis worker, so that only one job at a time needs much memory. All
others have a thread of their own, so that an analysis of several minutes does not hold up an
approval or a message.
"""

from __future__ import annotations

import logging
import random
import threading
import time
import uuid
from collections.abc import Callable
from datetime import timedelta

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.core.db import session_scope, utcnow
from app.core.exceptions import AppError, ConflictError
from app.models import Dataset, DeliveryStatus, StepRun, StepStatus, WorkflowRun
from app.services import analysis_service, dataset_service, setup_service, trigger_service, workflow_service
from app.workers.lease import STALE_AFTER_SECONDS, Lease, LeaseLost
from app.workflows import engine, runners
from app.workflows.errors import OutcomeUnknown, StepError, TransientError
from app.workflows.values import References, StepOutput

logger = logging.getLogger(__name__)

HEAVY_STEPS = ("get_data", "transform", "compute", "analyse")
LIGHT_STEPS = ("condition", "approval", "deliver")

POLL_SECONDS = 5.0
MAX_ATTEMPTS = 3
# Before the second and the third attempt, each up to half as long again.
RETRY_SECONDS = (10.0, 60.0)
# An account runs one analysis at a time; the next one asks again after this.
ANALYSIS_BUSY_SECONDS = 15.0
STOP_SECONDS = 8.0
CLEAN_UP_EVERY_SECONDS = 6 * 3600

_INTERRUPTED = "The server was restarted while this step was running, several times in a row."
_MAY_HAVE_ARRIVED = (
    "The connection ended before the answer came, so the message may have arrived or not. "
    "Check it there, and then mark it as sent or send it again."
)
_DEFECT = "Something went wrong on our side while running this step."


def _nothing() -> None:
    pass


class WorkflowWorker:
    def __init__(self) -> None:
        self._stop = threading.Event()
        self._wake = threading.Event()
        self._thread: threading.Thread | None = None
        self._held: dict[uuid.UUID, tuple[Lease, uuid.UUID, str, str]] = {}
        self._cleaned_at = float("-inf")
        # When each account that waits had its last turn, for each of the two lanes.
        self._served: dict[tuple[str, ...], dict[uuid.UUID, float]] = {HEAVY_STEPS: {}, LIGHT_STEPS: {}}
        # Set by `main`: wakes the thread that runs analyses and the heavy steps.
        self.wake_heavy_lane: Callable[[], None] = _nothing

    # ------------------------------------------------------------------ lifecycle
    def start(self) -> None:
        if self._thread is None:
            self._stop.clear()
            self._thread = threading.Thread(target=self._loop, name="workflow-worker", daemon=True)
            self._thread.start()
            logger.info("workflow worker started")

    def stop(self, timeout: float = STOP_SECONDS) -> None:
        """Let the light lane finish its step, then hand back every step that is still held."""
        self._stop.set()
        self._wake.set()
        if self._thread is not None:
            self._thread.join(timeout)
            self._thread = None
        for held in list(self._held.values()):
            try:
                self._release(*held, counts=False)
            except LeaseLost:
                pass  # it finished just now
            except Exception:
                logger.exception("could not hand back a workflow step")

    def wake(self) -> None:
        """Look for work in the light lane now, for example because an analysis has ended."""
        self._wake.set()

    def notify(self) -> None:
        """Look for work in both lanes now: a run was started or changed."""
        self.wake()
        self.wake_heavy_lane()

    def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                self.recover_stale()
                self.clean_up()
                self.fire_due()
                if self.collect_analyses() or self.process_next(LIGHT_STEPS):
                    continue
            except Exception:
                logger.exception("workflow worker iteration failed")
            self._wake.wait(POLL_SECONDS)
            self._wake.clear()

    def process_heavy(self) -> bool:
        """One step of the heavy lane. Called by the thread of the analysis worker."""
        return not self._stop.is_set() and self.process_next(HEAVY_STEPS)

    # ------------------------------------------------------------------ queue
    def recover_stale(self) -> None:
        """Take back steps whose worker died, for example because the host restarted."""
        cutoff = utcnow() - timedelta(seconds=STALE_AFTER_SECONDS)
        abandoned = (StepRun.status == StepStatus.RUNNING.value, StepRun.heartbeat_at < cutoff)
        with session_scope() as db:
            rows = db.execute(select(StepRun.id, StepRun.run_id, StepRun.step_id, StepRun.name).where(*abandoned)).all()
        for row in rows:
            token = uuid.uuid4()
            with session_scope() as db:
                # Asked again in the update, because the heartbeat may have come back since.
                taken = db.execute(
                    update(StepRun)
                    .where(StepRun.id == row.id, *abandoned)
                    .values(claim_token=token, heartbeat_at=utcnow())
                    .execution_options(synchronize_session=False)
                )
            if taken.rowcount:  # type: ignore[attr-defined]
                logger.warning("taking back an interrupted workflow step", extra={"step_run_id": str(row.id)})
                self._release(Lease(StepRun, row.id, token), row.run_id, row.step_id, row.name, counts=True)

    def _release(self, lease: Lease, run_id: uuid.UUID, step_id: str, name: str, *, counts: bool) -> None:
        """End the hold on a step that was interrupted. Only a message that was on its way is not repeated."""
        with session_scope() as db:
            # Both locks first: the step may still be running, and about to record that it is sending.
            engine.lock_run(db, run_id)
            lease.write(db, heartbeat_at=utcnow())
            attempts = db.scalar(select(StepRun.attempts).where(StepRun.id == lease.row_id)) or 0
            if engine.is_sending(db, lease.row_id):
                self._fail(db, run_id, step_id, name, lease, _MAY_HAVE_ARRIVED, DeliveryStatus.UNKNOWN)
            elif counts and attempts >= MAX_ATTEMPTS:
                self._fail(db, run_id, step_id, name, lease, _INTERRUPTED)
            else:
                message = f"The server restarted during '{name}'; the step starts again."
                engine.put_back(db, run_id, step_id, lease, seconds=0, message=message, counts=counts)
        self.notify()

    def clean_up(self) -> None:
        """Delete the runs that are older than those an account keeps, a few times a day.

        Also what webhook triggers remember of the requests they accepted more than a day ago.
        The tables of runs that have expired are deleted by the analysis worker, which also runs
        while workflows are switched off.
        """
        if time.monotonic() - self._cleaned_at < CLEAN_UP_EVERY_SECONDS:
            return
        self._cleaned_at = time.monotonic()
        with session_scope() as db:
            if deleted := workflow_service.delete_old_runs(db):
                logger.info("old runs deleted", extra={"count": deleted})
            trigger_service.delete_old_events(db, utcnow())

    def fire_due(self) -> None:
        """Start the runs of the schedules whose time has come.

        Whatever goes wrong here is logged and tried again in the next round. The steps of this
        lane are worked on all the same.
        """
        try:
            with session_scope() as db:
                started = trigger_service.fire_due(db, utcnow())
        except Exception:
            logger.exception("could not start the runs that are due")
            return
        if started:
            self.wake_heavy_lane()  # the light steps of the new runs are taken in this round

    def collect_analyses(self) -> bool:
        """Go on with the runs whose analysis has ended."""
        with session_scope() as db:
            ended = engine.answered_analyses(db)
        taken = 0
        for run_id, step_run_id in ended:
            try:
                with session_scope() as db:
                    engine.take_analysis_result(db, run_id, step_run_id)
                taken += 1
            except Exception:  # the other runs go on
                logger.exception("could not take the result of an analysis", extra={"run_id": str(run_id)})
        if taken:
            self.wake_heavy_lane()
        return taken > 0

    def _claim(self, types: tuple[str, ...]) -> Lease | None:
        with session_scope() as db:
            now = utcnow()
            due = (StepRun.status == StepStatus.QUEUED.value, StepRun.available_at <= now, StepRun.type.in_(types))
            # The accounts take turns. In the order of the steps alone, one account with many slow
            # steps would keep the lane, and everybody else's approvals and messages would wait.
            oldest = func.min(StepRun.available_at)
            waiting = dict(db.execute(select(StepRun.user_id, oldest).where(*due).group_by(StepRun.user_id)).all())
            if not waiting:
                return None
            served = self._served.setdefault(types, {})
            user_id = min(waiting, key=lambda user: (served.get(user, float("-inf")), waiting[user]))
            candidate = db.scalar(
                select(StepRun.id)
                .where(*due, StepRun.user_id == user_id)
                .order_by(StepRun.available_at, StepRun.position)
                .limit(1)
            )
            if candidate is None:  # pragma: no cover - taken by another worker a moment ago
                return None
            token = uuid.uuid4()
            claimed = db.execute(
                update(StepRun)
                .where(StepRun.id == candidate, StepRun.status == StepStatus.QUEUED.value)
                .values(
                    status=StepStatus.RUNNING.value,
                    started_at=now,
                    heartbeat_at=now,
                    claim_token=token,
                    attempts=StepRun.attempts + 1,
                )
                .execution_options(synchronize_session=False)
            )
            if not claimed.rowcount:  # type: ignore[attr-defined]
                return None
            # Only those who still wait have to be remembered.
            self._served[types] = {user: at for user, at in served.items() if user in waiting}
            self._served[types][user_id] = time.monotonic()
            return Lease(StepRun, candidate, token)

    # ------------------------------------------------------------------ execution
    def process_next(self, types: tuple[str, ...]) -> bool:
        """Claim and run one step of these types. Returns False when none is due."""
        lease = self._claim(types)
        if lease is None:
            return False
        try:
            task, attempt = self._load(lease)
            step = task.step
            self._held[lease.row_id] = (lease, task.run_id, step.id, step.name)
            with lease.kept_alive():
                self._run(task, attempt)
        except LeaseLost:
            logger.warning("another worker has taken over this step, or its run was deleted")
        finally:
            self._held.pop(lease.row_id, None)
        self.notify()  # for the steps that this one has made ready, which may be of the other lane
        return True

    @staticmethod
    def _load(lease: Lease) -> tuple[runners.Task, int]:
        with session_scope() as db:
            row = db.get(StepRun, lease.row_id)
            run = db.get(WorkflowRun, row.run_id) if row else None
            if row is None or run is None:
                raise LeaseLost(str(lease.row_id))
            definition = engine.definition_of(run)
            outputs = {
                step.step_id: StepOutput.model_validate(step.output)
                for step in engine.steps_of(db, run.id)
                if step.status == StepStatus.SUCCEEDED.value and step.output is not None
            }
            task = runners.Task(
                lease=lease,
                run_id=run.id,
                user_id=run.user_id,
                workflow_name=run.workflow_name,
                is_test=run.is_test,
                step=next(step for step in definition.steps if step.id == row.step_id),
                outputs=outputs,
            )
            return task, row.attempts

    def _run(self, task: runners.Task, attempt: int) -> None:
        started = time.monotonic()
        extra = {"run_id": str(task.run_id), "step": task.step.type, "attempt": attempt}
        try:
            result = runners.run(task)
            self._save(task, result)
            outcome = "done"
        except LeaseLost:
            raise
        except StepError as exc:
            outcome = "failed"
            self._end_failed(task, str(exc), DeliveryStatus.FAILED)
        except OutcomeUnknown:
            outcome = "unknown"
            self._end_failed(task, _MAY_HAVE_ARRIVED, DeliveryStatus.UNKNOWN)
        except TransientError as exc:
            outcome = "again"
            self._try_again(task, attempt, str(exc))
        except Exception:
            outcome = "crashed"
            logger.exception("workflow step crashed", extra=extra)
            self._crashed(task, attempt)
        duration_ms = int((time.monotonic() - started) * 1000)
        logger.info("workflow step", extra={**extra, "outcome": outcome, "duration_ms": duration_ms})

    def _save(self, task: runners.Task, result: runners.Result) -> None:
        step = task.step
        if isinstance(result, runners.AskModel):
            self._ask_model(task, result)
            return
        with session_scope() as db:
            if isinstance(result, runners.AskPerson):
                engine.wait_for_answer(
                    db,
                    task.run_id,
                    step.id,
                    task.lease,
                    message=f"'{step.name}' waits for an answer.",
                    output=result.output.model_dump(mode="json"),
                )
            else:
                try:
                    engine.finish_step(
                        db,
                        task.run_id,
                        step.id,
                        task.lease,
                        StepStatus.SUCCEEDED,
                        message=f"'{step.name}' is done. {result.output.summary}".strip(),
                        output=result.output,
                        delivery=result.delivery,
                        table=result.table,
                    )
                except BaseException:
                    # The row of the table is not saved either, so nothing would ever delete its file.
                    if result.table is not None:
                        dataset_service.delete_objects([result.table.storage_key])
                    raise

    def _ask_model(self, task: runners.Task, result: runners.AskModel) -> None:
        """Queue an analysis like one that the user starts, with the same limits, and wait for it."""
        step = task.step
        with session_scope() as db:
            dataset = db.get(Dataset, result.dataset_id)
            if dataset is None or dataset.user_id != task.user_id:
                raise StepError("The data of this step is no longer there: it was deleted, or it has expired.")
            dataset_service.ensure_profile(db, dataset, wait_seconds=runners.LOAD_WAIT_SECONDS)
        try:
            with session_scope() as db:
                setup = None
                if result.setup_id is not None:
                    setup = setup_service.find_setup(db, task.user_id, result.setup_id)
                    if setup is None:
                        raise StepError(
                            "The set-up of this step was deleted. Choose another one, or none, "
                            "and publish the workflow again."
                        )
                analysis = analysis_service.add_analysis(
                    db, task.user_id, dataset=dataset, question=result.question, setup=setup
                )
                engine.wait_for_answer(
                    db,
                    task.run_id,
                    step.id,
                    task.lease,
                    message=f"'{step.name}' has asked the AI analyst.",
                    analysis_id=analysis.id,
                    output=StepOutput(
                        summary="The analysis is in progress.",
                        references=References(analysis_id=analysis.id, dataset_id=dataset.id),
                    ).model_dump(mode="json"),
                )
        except ConflictError:
            message = f"'{step.name}' waits until your other analysis has ended."
            with session_scope() as db:
                engine.put_back(
                    db, task.run_id, step.id, task.lease, seconds=ANALYSIS_BUSY_SECONDS, message=message, counts=False
                )
        except AppError as exc:
            raise StepError(exc.message) from exc

    @staticmethod
    def _fail(
        db: Session,
        run_id: uuid.UUID,
        step_id: str,
        name: str,
        lease: Lease,
        error: str,
        delivery: DeliveryStatus | None = None,
    ) -> None:
        engine.finish_step(
            db,
            run_id,
            step_id,
            lease,
            StepStatus.FAILED,
            message=f"'{name}' failed: {error}",
            error=error,
            delivery=delivery,
        )

    def _end_failed(self, task: runners.Task, error: str, delivery: DeliveryStatus) -> None:
        with session_scope() as db:
            sending = delivery if engine.is_sending(db, task.lease.row_id) else None
            self._fail(db, task.run_id, task.step.id, task.step.name, task.lease, error, sending)

    def _crashed(self, task: runners.Task, attempt: int) -> None:
        """Nobody knows how far it came. A message may have left, for example when only saving that failed."""
        with session_scope() as db:
            may_have_left = engine.is_sending(db, task.lease.row_id)
        if may_have_left:
            self._end_failed(task, _MAY_HAVE_ARRIVED, DeliveryStatus.UNKNOWN)
        else:
            self._try_again(task, attempt, _DEFECT)

    def _try_again(self, task: runners.Task, attempt: int, error: str) -> None:
        if attempt >= MAX_ATTEMPTS:
            self._end_failed(task, error, DeliveryStatus.FAILED)
            return
        seconds = RETRY_SECONDS[attempt - 1] * random.uniform(1, 1.5)  # noqa: S311 - spreads the load, no secret
        message = f"'{task.step.name}': {error} Trying again in {seconds:.0f} seconds."
        with session_scope() as db:
            if engine.is_sending(db, task.lease.row_id):
                engine.settle_delivery(db, task.lease.row_id, DeliveryStatus.FAILED, error)
            engine.put_back(db, task.run_id, task.step.id, task.lease, seconds=seconds, message=message, counts=True)


workflow_worker = WorkflowWorker()
