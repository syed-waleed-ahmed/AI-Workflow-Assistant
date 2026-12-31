"""The requests to the assistant of the builder, answered one at a time.

The queue is the `assistant_messages` table, like `analyses` is the queue of the analyst: a request
is claimed with a conditional UPDATE and held with a lease while the model answers. There is no
thread for it. The analysis worker calls `process_next` between its turns, so that one job at a
time waits for the model and needs memory for a table. It asks the model of that worker.
"""

from __future__ import annotations

import logging
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.agents.llm import CallRecord, DeadlineExceeded, LLMConfigurationError, LLMError, ModelGateway, RunControl
from app.assistant.propose import AssistantFailed, Proposal, propose
from app.core.config import get_settings
from app.core.db import session_scope, utcnow
from app.core.exceptions import AppError
from app.models import AssistantMessage, AssistantStatus, ModelCall, User
from app.services import assistant_service
from app.workers.analysis_worker import worker as analysis_worker
from app.workers.lease import STALE_AFTER_SECONDS, Lease, LeaseLost
from app.workflows.definition import WorkflowDefinition

logger = logging.getLogger(__name__)

MAX_ATTEMPTS = 2
RECOVER_EVERY_SECONDS = 60.0

_DEFECT = "Something went wrong on our side while answering. Please ask again."
_INTERRUPTED = "The server was restarted while the assistant was answering. Please ask again."
_TOO_SLOW = "The AI model did not answer in time. Please ask again in a moment."
_NO_MODEL = "The AI model is not set up on this server, so the assistant cannot answer."


class _Stopping(RuntimeError):
    """The process is shutting down; the request goes back into the queue."""


def _gateway() -> ModelGateway:
    # Asked for at every request, so that a test can put another model on the analysis worker.
    return analysis_worker.gateway_factory()


@dataclass
class _Job:
    lease: Lease
    user_id: uuid.UUID
    workflow_id: uuid.UUID
    request: str
    draft: dict[str, Any]
    asked_at: datetime
    model_calls: int = 0

    def record_call(self, call: CallRecord) -> None:
        """Record a request to the model at once: it is spent even when this answer comes to nothing."""
        self.model_calls += 1
        with session_scope() as db:
            # Counted on the request as well, where it stays when a restart hands the request back.
            db.execute(
                update(AssistantMessage)
                .where(AssistantMessage.id == self.lease.row_id)
                .values(model_calls=AssistantMessage.model_calls + 1)
                .execution_options(synchronize_session=False)
            )
            db.add(
                ModelCall(
                    # None when the account was deleted while the model answered.
                    user_id=db.scalar(select(User.id).where(User.id == self.user_id)),
                    analysis_id=None,
                    model=call.model[:100],
                    outcome=call.outcome,
                    prompt_tokens=call.prompt_tokens,
                    cached_tokens=call.cached_tokens,
                    completion_tokens=call.completion_tokens,
                    duration_ms=call.duration_ms,
                )
            )


class AssistantWorker:
    def __init__(self) -> None:
        # The model of the analysis worker, and whether that worker, whose thread this runs in, is stopping.
        self.gateway_factory: Callable[[], ModelGateway] = _gateway
        self.is_stopping: Callable[[], bool] = analysis_worker.stopping
        self._held: dict[uuid.UUID, Lease] = {}
        self._recovered_at = float("-inf")

    # ------------------------------------------------------------------ queue
    def recover_stale(self) -> None:
        """Queue once more, or fail, the requests whose worker died, for example because the host restarted."""
        cutoff = utcnow() - timedelta(seconds=STALE_AFTER_SECONDS)
        abandoned = (AssistantMessage.status == AssistantStatus.RUNNING.value, AssistantMessage.heartbeat_at < cutoff)
        with session_scope() as db:
            rows = db.execute(select(AssistantMessage.id, AssistantMessage.attempts).where(*abandoned)).all()
            for message_id, attempts in rows:
                values: dict[str, Any]
                if attempts < MAX_ATTEMPTS:
                    values = {"status": AssistantStatus.QUEUED.value, "started_at": None, "heartbeat_at": None}
                else:
                    values = {
                        "status": AssistantStatus.FAILED.value,
                        "error": _INTERRUPTED,
                        "finished_at": utcnow(),
                        "draft": None,
                    }
                # Asked again in the update, because the heartbeat may have come back since.
                taken = db.execute(
                    update(AssistantMessage)
                    .where(AssistantMessage.id == message_id, *abandoned)
                    .values(claim_token=None, **values)
                    .execution_options(synchronize_session=False)
                )
                if taken.rowcount:  # type: ignore[attr-defined]
                    logger.warning("interrupted request to the assistant", extra={"now": values["status"]})

    def _claim(self) -> Lease | None:
        queued = AssistantMessage.status == AssistantStatus.QUEUED.value
        with session_scope() as db:
            candidate = db.scalar(
                select(AssistantMessage.id).where(queued).order_by(AssistantMessage.created_at).limit(1)
            )
            if candidate is None:
                return None
            now, token = utcnow(), uuid.uuid4()
            claimed = db.execute(
                update(AssistantMessage)
                .where(AssistantMessage.id == candidate, queued)
                .values(
                    status=AssistantStatus.RUNNING.value,
                    started_at=now,
                    heartbeat_at=now,
                    claim_token=token,
                    attempts=AssistantMessage.attempts + 1,
                )
            )
            return Lease(AssistantMessage, candidate, token) if claimed.rowcount else None  # type: ignore[attr-defined]

    def process_next(self) -> bool:
        """Claim and answer one queued request. Returns False when there is none."""
        if self.is_stopping():
            return False
        if time.monotonic() - self._recovered_at >= RECOVER_EVERY_SECONDS:
            self._recovered_at = time.monotonic()
            self.recover_stale()
        lease = self._claim()
        if lease is None:
            return False
        self._held[lease.row_id] = lease
        try:
            with lease.kept_alive():
                self._answer(lease)
        except LeaseLost:
            # Stopped by the person, deleted with its workflow or its account, or taken over.
            logger.info("a request to the assistant is no longer ours")
        except _Stopping:
            _hand_back(lease)
        finally:
            self._held.pop(lease.row_id, None)
        return True

    def stop(self) -> None:
        """Hand back what is still being answered. Without the lease it can no longer save anything."""
        for lease in list(self._held.values()):
            try:
                _hand_back(lease)
            except LeaseLost:
                pass  # it finished just now
            except Exception:
                logger.exception("could not hand back a request to the assistant")

    # ------------------------------------------------------------------ execution
    def _answer(self, lease: Lease) -> None:
        started = time.monotonic()
        with session_scope() as db:
            message = db.get(AssistantMessage, lease.row_id)
            if message is None:
                raise LeaseLost(str(lease.row_id))  # deleted together with its workflow or its account
            job = _Job(
                lease, message.user_id, message.workflow_id, message.request, message.draft or {}, message.created_at
            )
        proposal: Proposal | None = None
        error: str | None = _DEFECT
        try:
            proposal, error = self._propose(job), None
        except (LeaseLost, _Stopping):
            raise
        except DeadlineExceeded:
            error = _TOO_SLOW
        except LLMConfigurationError as exc:
            # What is missing is the operator's to read, in the log and at /ready. The person gets a sentence.
            logger.warning("the assistant has no model to ask", extra={"reason": str(exc)})
            error = _NO_MODEL
        except (AssistantFailed, LLMError) as exc:
            error = str(exc)
        except AppError as exc:
            error = exc.message
        except Exception:
            logger.exception("the assistant crashed")
        with session_scope() as db:
            _save(db, job, proposal, error)
        logger.info(
            "assistant answered",
            extra={
                "outcome": "failed" if error else "answered",
                "model_calls": job.model_calls,
                "duration_ms": int((time.monotonic() - started) * 1000),
            },
        )

    def _propose(self, job: _Job) -> Proposal:
        settings = get_settings()
        draft = WorkflowDefinition.model_validate(job.draft)
        with session_scope() as db:
            context = assistant_service.context_for(db, job.user_id, job.workflow_id, draft, before=job.asked_at)

        def interrupted() -> bool:
            job.lease.check()
            if self.is_stopping():
                raise _Stopping()
            return False

        control = RunControl(
            deadline=time.monotonic() + settings.assistant_timeout_seconds,
            is_cancelled=interrupted,
            on_call=job.record_call,
        )
        return propose(
            job.request,
            draft,
            context,
            self.gateway_factory(),
            control,
            token_budget=settings.llm_request_token_budget,
        )


def _save(db: Session, job: _Job, proposal: Proposal | None, error: str | None) -> None:
    values: dict[str, Any] = {"finished_at": utcnow(), "claim_token": None, "draft": None}
    if proposal is None:
        values |= {"status": AssistantStatus.FAILED.value, "error": error}
    else:
        values |= {
            "status": AssistantStatus.ANSWERED.value,
            "answer": proposal.message,
            "proposal": proposal.definition.model_dump(mode="json") if proposal.definition else None,
            "problems": proposal.problems,
            "for_person": proposal.for_person,
        }
    job.lease.write(db, **values)


def _hand_back(lease: Lease) -> None:
    """Put a request that was interrupted by a shutdown back into the queue. The attempt does not count."""
    with session_scope() as db:
        lease.write(
            db,
            status=AssistantStatus.QUEUED.value,
            attempts=AssistantMessage.attempts - 1,
            started_at=None,
            heartbeat_at=None,
            claim_token=None,
        )
    logger.info("request to the assistant handed back")


assistant_worker = AssistantWorker()
