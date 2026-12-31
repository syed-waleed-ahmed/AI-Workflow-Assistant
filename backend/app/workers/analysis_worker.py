"""Background execution of analysis turns.

The job queue is the `analyses` table itself: a turn is queued by setting `status = 'queued'`,
claimed with a conditional UPDATE (so two workers can never take the same job), and reports
progress by inserting `analysis_events` rows that the client polls. While it runs, the worker holds
it with a lease (see `lease.py`). On shutdown it hands the turn back, so that a deploy costs the
user a restart of the analysis and not a wait for the lease to expire.

Worker threads run inside the API process. That is deliberate for the free-tier deployment
target, which offers a single small instance and no separate worker service or message broker.
Because all coordination goes through the database, the same class can run in a dedicated
process, or in several, without changes.
"""

from __future__ import annotations

import logging
import threading
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import timedelta
from typing import Any

from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from app.agents.llm import (
    CallRecord,
    DeadlineExceeded,
    GroqGateway,
    LLMError,
    ModelGateway,
    RunCancelled,
    RunControl,
)
from app.agents.runner import RunResult, run_analysis
from app.agents.state import AnalysisFailed, EventKind, RunDeps, RunLimits
from app.core.config import Settings, get_settings
from app.core.db import session_scope, utcnow
from app.core.exceptions import AppError
from app.core.logging import analysis_id_var
from app.models import (
    Analysis,
    AnalysisEvent,
    AnalysisMessage,
    AnalysisStatus,
    Dataset,
    ModelCall,
    Report,
    UsageRecord,
    User,
)
from app.schemas.report import ReportContent, ReportSetup
from app.services import dataset_service
from app.utils.plain_text import without_control_characters
from app.workers.lease import STALE_AFTER_SECONDS, Lease, LeaseLost

logger = logging.getLogger(__name__)

POLL_SECONDS = 5.0
MAX_ATTEMPTS = 2
CANCEL_CHECK_SECONDS = 1.5
# Hosts give a process about 30 seconds between the request to stop and the end.
STOP_SECONDS = 8.0
CLEAN_UP_EVERY_SECONDS = 6 * 3600
# Progress is only interesting while it is recent; the report keeps every computation.
KEEP_EVENTS_DAYS = 30


class WorkerStopping(RuntimeError):
    """The process is shutting down; the turn goes back into the queue."""


def _no_job() -> bool:
    return False


def _nothing() -> None:
    pass


def _default_gateway() -> ModelGateway:
    return GroqGateway(get_settings())


@dataclass(frozen=True)
class _Job:
    """What the worker needs to know about one queued turn."""

    lease: Lease
    analysis_id: uuid.UUID
    user_id: uuid.UUID
    turn: int
    question: str
    history: list[dict[str, str]]
    dataset: Dataset | None
    dataset_name: str
    setup: dict[str, Any] | None  # the copy that the analysis took when it started

    def emit(self, kind: EventKind, label: str, detail: dict[str, Any] | None) -> None:
        """Record a progress event, which also shows that the worker is alive."""
        with session_scope() as db:
            self.lease.write(db, heartbeat_at=utcnow())
            db.add(
                AnalysisEvent(analysis_id=self.analysis_id, turn=self.turn, kind=kind, label=label[:300], detail=detail)
            )

    def record_call(self, call: CallRecord) -> None:
        """Record a request to the model at once: it is spent even when this run comes to nothing."""
        with session_scope() as db:
            db.add(
                ModelCall(
                    # None when the account was deleted during the run.
                    user_id=db.scalar(select(User.id).where(User.id == self.user_id)),
                    analysis_id=self.analysis_id,
                    model=call.model[:100],
                    outcome=call.outcome,
                    prompt_tokens=call.prompt_tokens,
                    cached_tokens=call.cached_tokens,
                    completion_tokens=call.completion_tokens,
                    duration_ms=call.duration_ms,
                )
            )


@dataclass
class _Outcome:
    """How a turn ended. The gateway and the dependencies carry what it used until then."""

    status: AnalysisStatus
    error: str | None
    result: RunResult | None = None
    gateway: ModelGateway | None = None
    deps: RunDeps | None = None

    def usage(self) -> dict[str, int]:
        return {
            "llm_calls": self.gateway.usage.llm_calls if self.gateway else 0,
            "tool_calls": self.deps.tool_calls if self.deps else 0,
            "total_tokens": self.gateway.usage.total_tokens if self.gateway else 0,
        }


class _Interruption:
    """Whether the user cancelled the turn, asked of the database at most every `CANCEL_CHECK_SECONDS`.

    Also where a run notices that it has to end for another reason, which it raises.
    """

    def __init__(self, lease: Lease, stopping: threading.Event):
        self._analysis_id = lease.row_id
        self._lease = lease
        self._stopping = stopping
        self._last_check = 0.0
        self._cancelled = False

    def __call__(self) -> bool:
        self._lease.check()
        if self._stopping.is_set():
            raise WorkerStopping()
        if self._cancelled or time.monotonic() - self._last_check < CANCEL_CHECK_SECONDS:
            return self._cancelled
        self._last_check = time.monotonic()
        with session_scope() as db:
            requested = db.scalar(select(Analysis.cancel_requested).where(Analysis.id == self._analysis_id))
        self._cancelled = bool(requested)
        return self._cancelled


def _limits(settings: Settings, setup: ReportSetup | None) -> RunLimits:
    """The limits of the server, lowered where the set-up asks for less. A set-up cannot raise them."""
    rounds, calls = settings.max_agent_rounds, settings.max_tool_calls
    if setup is not None:
        rounds = min(rounds, setup.max_rounds or rounds)
        calls = min(calls, setup.max_tool_calls or calls)
    return RunLimits(
        max_tool_calls=calls, max_agent_rounds=rounds, request_token_budget=settings.llm_request_token_budget
    )


def _load_job(db: Session, lease: Lease) -> _Job:
    analysis_id = lease.row_id
    analysis = db.get(Analysis, analysis_id)
    if analysis is None:
        raise LeaseLost(str(analysis_id))  # deleted together with the account
    messages = db.scalars(
        select(AnalysisMessage).where(AnalysisMessage.analysis_id == analysis_id).order_by(AnalysisMessage.created_at)
    ).all()
    questions = {message.turn: message.content for message in messages if message.role == "user"}
    answers = {message.turn: message.content for message in messages if message.role == "assistant"}
    return _Job(
        lease=lease,
        analysis_id=analysis_id,
        user_id=analysis.user_id,
        turn=analysis.turn,
        question=questions.get(analysis.turn, ""),
        history=[
            {"question": question, "answer": answers[turn]}
            for turn, question in questions.items()
            if turn < analysis.turn and turn in answers
        ],
        dataset=db.get(Dataset, analysis.dataset_id) if analysis.dataset_id else None,
        dataset_name=analysis.dataset_name,
        setup=analysis.setup,
    )


def _save_outcome(db: Session, job: _Job, outcome: _Outcome, duration_ms: int) -> None:
    # First, because it proves that the turn is still ours; the rest is saved with it or not at all.
    title = {}
    if outcome.result is not None and job.turn == 1:
        title = {"title": without_control_characters(outcome.result.report.title)[:200]}
    job.lease.write(
        db,
        status=outcome.status.value,
        finished_at=utcnow(),
        error=outcome.error,
        cancel_requested=False,
        claim_token=None,
        **title,
    )
    if outcome.result is not None:
        _save_report(db, job, outcome.result.report)
    db.add(
        UsageRecord(
            user_id=job.user_id,
            analysis_id=job.analysis_id,
            outcome=outcome.status.value,
            duration_ms=duration_ms,
            **outcome.usage(),
        )
    )


def _save_report(db: Session, job: _Job, content: ReportContent) -> None:
    report = Report(
        user_id=job.user_id,
        analysis_id=job.analysis_id,
        turn=job.turn,
        title=without_control_characters(content.title),
        dataset_name=job.dataset_name,
        question=job.question[:2000],
        content=content.model_dump(mode="json"),
    )
    db.add(report)
    db.flush()
    db.add(
        AnalysisMessage(
            analysis_id=job.analysis_id,
            turn=job.turn,
            role="assistant",
            content=without_control_characters(content.executive_summary),
            report_id=report.id,
        )
    )


def _hand_back(lease: Lease) -> None:
    """Put a turn that was interrupted by a shutdown back into the queue. The attempt does not count."""
    with session_scope() as db:
        analysis = db.get(Analysis, lease.row_id)
        if analysis is None:
            return
        if analysis.cancel_requested:
            lease.write(
                db,
                status=AnalysisStatus.CANCELLED.value,
                finished_at=utcnow(),
                error="Cancelled.",
                cancel_requested=False,
                claim_token=None,
            )
            return
        lease.write(
            db,
            status=AnalysisStatus.QUEUED.value,
            attempts=Analysis.attempts - 1,
            started_at=None,
            heartbeat_at=None,
            claim_token=None,
        )
        db.add(
            AnalysisEvent(
                analysis_id=analysis.id,
                turn=analysis.turn,
                kind="status",
                label="The server is restarting; the analysis starts again in a moment",
            )
        )
    logger.info("analysis handed back", extra={"analysis_id": str(lease.row_id)})


class AnalysisWorker:
    def __init__(self, gateway_factory: Callable[[], ModelGateway] = _default_gateway):
        self.gateway_factory = gateway_factory
        self._stop = threading.Event()
        self._wake = threading.Event()
        self._threads: list[threading.Thread] = []
        self._held: dict[uuid.UUID, Lease] = {}
        self._cleaned_at = float("-inf")
        # Set by `main` when workflows are on. The heavy steps of workflows run in this thread, one after
        # each turn, so that only one job at a time needs much memory.
        self.other_job: Callable[[], bool] = _no_job
        self.on_turn_ended: Callable[[], None] = _nothing

    # ------------------------------------------------------------------ lifecycle
    def start(self, concurrency: int) -> None:
        if self._threads:
            return
        self._stop.clear()
        for index in range(max(1, concurrency)):
            thread = threading.Thread(target=self._loop, name=f"analysis-worker-{index}", daemon=True)
            thread.start()
            self._threads.append(thread)
        logger.info("analysis worker started", extra={"concurrency": len(self._threads)})

    def stop(self, timeout: float = STOP_SECONDS) -> None:
        """Let every run stop at its next checkpoint, then hand back what is still running.

        A run that waits for the model reaches no checkpoint in time. Its turn is handed back all the
        same: without the lease, it can no longer save anything should it finish after all.
        """
        self._stop.set()
        self._wake.set()
        deadline = time.monotonic() + timeout
        for thread in self._threads:
            thread.join(max(0.0, deadline - time.monotonic()))
        self._threads.clear()
        for lease in list(self._held.values()):
            try:
                _hand_back(lease)
            except LeaseLost:
                pass  # it finished just now
            except Exception:
                logger.exception("could not hand back an analysis")

    def notify(self) -> None:
        """Wake the worker immediately after a job has been queued."""
        self._wake.set()

    def stopping(self) -> bool:
        """Whether the process is shutting down, for the jobs that run in this worker's thread."""
        return self._stop.is_set()

    def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                self.recover_stale()
                self.clean_up()
                analysed = self.process_next()
                if self.other_job() or analysed:
                    continue
            except Exception:
                logger.exception("analysis worker iteration failed")
            self._wake.wait(POLL_SECONDS)
            self._wake.clear()

    # ------------------------------------------------------------------ queue
    def recover_stale(self) -> None:
        """Requeue (once) or fail jobs whose worker died, e.g. when the host restarted."""
        cutoff = utcnow() - timedelta(seconds=STALE_AFTER_SECONDS)
        abandoned = (Analysis.status == AnalysisStatus.RUNNING.value, Analysis.heartbeat_at < cutoff)
        with session_scope() as db:
            for analysis in db.scalars(select(Analysis).where(*abandoned)).all():
                values: dict[str, Any]
                if analysis.cancel_requested:
                    action = "cancelling"
                    values = {"status": AnalysisStatus.CANCELLED.value, "error": "Cancelled."}
                elif analysis.attempts < MAX_ATTEMPTS:
                    action = "requeueing"
                    values = {"status": AnalysisStatus.QUEUED.value}
                else:
                    action = "failing"
                    values = {
                        "status": AnalysisStatus.FAILED.value,
                        "error": "The analysis was interrupted by a server restart. Please run it again.",
                    }
                if values["status"] != AnalysisStatus.QUEUED.value:
                    values |= {"finished_at": utcnow(), "cancel_requested": False}
                # Asked again in the update, because the heartbeat may have come back since.
                taken = db.execute(
                    update(Analysis)
                    .where(Analysis.id == analysis.id, *abandoned)
                    .values(claim_token=None, **values)
                    .execution_options(synchronize_session=False)
                )
                if taken.rowcount:  # type: ignore[attr-defined]
                    logger.warning("%s interrupted analysis", action, extra={"analysis_id": str(analysis.id)})

    def clean_up(self) -> None:
        """Delete old progress events and the expired tables of workflow runs, a few times a day.

        The tables are deleted here and not by the workflow worker, which does not run while
        workflows are switched off: they would stay and fill the storage of their owners.
        """
        if time.monotonic() - self._cleaned_at < CLEAN_UP_EVERY_SECONDS:
            return
        self._cleaned_at = time.monotonic()
        with session_scope() as db:
            db.execute(
                delete(AnalysisEvent).where(AnalysisEvent.created_at < utcnow() - timedelta(days=KEEP_EVENTS_DAYS))
            )
        with session_scope() as db:
            if deleted := dataset_service.delete_expired(db):
                logger.info("expired run tables deleted", extra={"count": deleted})

    def _claim(self) -> Lease | None:
        with session_scope() as db:
            candidate = db.scalar(
                select(Analysis.id)
                .where(Analysis.status == AnalysisStatus.QUEUED.value)
                .order_by(Analysis.queued_at)
                .limit(1)
            )
            if candidate is None:
                return None
            now, token = utcnow(), uuid.uuid4()
            claimed = db.execute(
                update(Analysis)
                .where(Analysis.id == candidate, Analysis.status == AnalysisStatus.QUEUED.value)
                .values(
                    status=AnalysisStatus.RUNNING.value,
                    started_at=now,
                    heartbeat_at=now,
                    claim_token=token,
                    attempts=Analysis.attempts + 1,
                )
            )
            return Lease(Analysis, candidate, token) if claimed.rowcount else None  # type: ignore[attr-defined]

    def process_next(self) -> bool:
        """Claim and run one queued turn. Returns False when the queue is empty."""
        lease = self._claim()
        if lease is None:
            return False
        token = analysis_id_var.set(str(lease.row_id))
        self._held[lease.row_id] = lease
        try:
            with lease.kept_alive():
                self._run(lease)
        except LeaseLost:
            logger.warning("another worker has taken over this analysis, or it was deleted")
        except WorkerStopping:
            _hand_back(lease)
        finally:
            self._held.pop(lease.row_id, None)
            analysis_id_var.reset(token)
            self.on_turn_ended()
        return True

    # ------------------------------------------------------------------ execution
    def _run(self, lease: Lease) -> None:
        started = time.monotonic()
        with session_scope() as db:
            job = _load_job(db, lease)
        outcome = _Outcome(AnalysisStatus.FAILED, "Something went wrong while running the analysis.")
        try:
            self._analyse(job, outcome)
            outcome.status, outcome.error = AnalysisStatus.COMPLETED, None
        except (LeaseLost, WorkerStopping):
            raise
        except RunCancelled:
            outcome.status, outcome.error = AnalysisStatus.CANCELLED, "Cancelled."
        except DeadlineExceeded:
            minutes = get_settings().analysis_timeout_seconds // 60
            outcome.error = f"The analysis exceeded the {minutes}-minute time limit. Try a narrower question."
        except (AnalysisFailed, LLMError) as exc:
            outcome.error = str(exc)
        except AppError as exc:
            outcome.error = exc.message
        except Exception:
            logger.exception("analysis crashed")
        duration_ms = int((time.monotonic() - started) * 1000)
        with session_scope() as db:
            _save_outcome(db, job, outcome, duration_ms)
        logger.info(
            "analysis finished",
            extra={"outcome": outcome.status.value, "turn": job.turn, "duration_ms": duration_ms, **outcome.usage()},
        )

    def _analyse(self, job: _Job, outcome: _Outcome) -> None:
        """Run the agent on a job. What was used is on `outcome` even when the run fails."""
        settings = get_settings()
        if job.dataset is None:
            raise AnalysisFailed("The dataset for this analysis has been deleted.")
        job.emit("status", "Loading the dataset", None)
        frame = dataset_service.load_frame(job.dataset, wait_seconds=settings.analysis_timeout_seconds)
        setup = ReportSetup.model_validate(job.setup) if job.setup else None
        outcome.gateway = self.gateway_factory()
        outcome.deps = RunDeps(
            question=job.question,
            dataset_name=job.dataset_name,
            frame=frame,
            profile=dict(job.dataset.profile),
            history=job.history,
            gateway=outcome.gateway,
            control=RunControl(
                deadline=time.monotonic() + settings.analysis_timeout_seconds,
                is_cancelled=_Interruption(job.lease, self._stop),
                on_call=job.record_call,
                on_wait=lambda seconds: job.emit(
                    "status",
                    f"Waiting about {seconds:.0f}s for AI model capacity",
                    {"wait_seconds": round(seconds)},
                ),
            ),
            limits=_limits(settings, setup),
            emit=job.emit,
            setup=setup,
        )
        outcome.result = run_analysis(outcome.deps)


worker = AnalysisWorker()
