"""Analysis conversations: queueing turns, reading progress, cancelling and deleting.

Creating a turn only writes rows; the background worker picks the turn up and runs it, so HTTP
requests never wait on the model or on pandas.
"""

from __future__ import annotations

import logging
import uuid

from sqlalchemy import select, update
from sqlalchemy.orm import Session, selectinload

from app.core.config import get_settings
from app.core.db import count_rows, lock_row, utcnow
from app.core.exceptions import ConflictError, NotFoundError, QuotaExceededError
from app.models import Analysis, AnalysisEvent, AnalysisMessage, AnalysisStatus, AnalystSetup, Dataset, Report, User
from app.models.analysis import ACTIVE_STATUSES
from app.services import dataset_service, setup_service, usage_service

logger = logging.getLogger(__name__)


def _in_words(seconds: int) -> str:
    hours, minutes = seconds / 3600, max(1, round(seconds / 60))
    if hours >= 1.5:
        return f"{round(hours)} hours"
    return "an hour" if minutes > 45 else f"{minutes} minute{'' if minutes == 1 else 's'}"


def _enforce_limits(db: Session, user_id: uuid.UUID) -> None:
    """Refuse a turn that is over a limit. The account must be locked, or two requests could both pass."""
    settings = get_settings()
    if usage_service.active_analyses(db, user_id) >= settings.max_concurrent_analyses_per_user:
        raise ConflictError(
            "You already have an analysis in progress. Wait for it to finish or cancel it first.",
            code="analysis_in_progress",
        )
    if usage_service.analyses_in_window(db, user_id) >= settings.daily_analysis_limit:
        raise QuotaExceededError(
            f"You have used all {settings.daily_analysis_limit} analyses available in a 24-hour period. "
            "Please try again later.",
            code="daily_limit_reached",
        )
    if available_at := usage_service.model_available_from(db):
        wait = max(60, int((available_at - utcnow()).total_seconds()))
        raise QuotaExceededError(
            "The AI model's daily allowance for this site is used up for now. "
            f"Please try again in about {_in_words(wait)}.",
            code="site_limit_reached",
            headers={"Retry-After": str(wait)},
        )


def get_analysis(db: Session, user_id: uuid.UUID, analysis_id: uuid.UUID, *, with_messages: bool = False) -> Analysis:
    """Fetch an analysis the user owns. Someone else's analysis is reported as not found."""
    statement = select(Analysis).where(Analysis.id == analysis_id, Analysis.user_id == user_id)
    if with_messages:
        statement = statement.options(selectinload(Analysis.messages))
    analysis = db.scalar(statement)
    if analysis is None:
        raise NotFoundError("Analysis not found.")
    return analysis


def add_analysis(
    db: Session, user_id: uuid.UUID, *, dataset: Dataset, question: str, setup: AnalystSetup | None = None
) -> Analysis:
    """Queue a new analysis in the transaction of the caller, provided that the limits allow it.

    With a set-up, the analysis takes a copy of it. Later changes to the set-up do not reach it.
    """
    lock_row(db, User, user_id)
    _enforce_limits(db, user_id)
    analysis = Analysis(
        user_id=user_id,
        dataset_id=dataset.id,
        dataset_name=dataset.name,
        title=question[:120],
        status=AnalysisStatus.QUEUED.value,
        turn=1,
        setup_id=setup.id if setup else None,
        setup=setup_service.snapshot(setup) if setup else None,
    )
    analysis.messages.append(AnalysisMessage(turn=1, role="user", content=question))
    db.add(analysis)
    db.flush()
    return analysis


def create_analysis(
    db: Session, user_id: uuid.UUID, *, dataset_id: uuid.UUID, question: str, setup_id: uuid.UUID | None = None
) -> Analysis:
    dataset = dataset_service.get_dataset(db, user_id, dataset_id)
    setup = setup_service.get_setup(db, user_id, setup_id) if setup_id else None
    analysis = add_analysis(db, user_id, dataset=dataset, question=question, setup=setup)
    db.commit()
    logger.info("analysis queued", extra={"analysis_id": str(analysis.id), "turn": 1})
    return get_analysis(db, user_id, analysis.id, with_messages=True)


def add_follow_up(db: Session, user_id: uuid.UUID, analysis_id: uuid.UUID, *, question: str) -> Analysis:
    lock_row(db, User, user_id)
    analysis = get_analysis(db, user_id, analysis_id)
    if analysis.status in ACTIVE_STATUSES:
        raise ConflictError("This analysis is still running.", code="analysis_in_progress")
    if analysis.dataset_id is None or db.get(Dataset, analysis.dataset_id) is None:
        raise ConflictError(
            "The dataset for this analysis has been deleted, so it cannot be continued.", code="dataset_deleted"
        )
    _enforce_limits(db, user_id)
    analysis.turn += 1
    analysis.status = AnalysisStatus.QUEUED.value
    analysis.error = None
    analysis.cancel_requested = False
    analysis.attempts = 0
    analysis.queued_at = utcnow()
    analysis.started_at = None
    analysis.finished_at = None
    db.add(AnalysisMessage(analysis_id=analysis.id, turn=analysis.turn, role="user", content=question))
    db.commit()
    logger.info("analysis queued", extra={"analysis_id": str(analysis.id), "turn": analysis.turn})
    return get_analysis(db, user_id, analysis.id, with_messages=True)


def list_analyses(
    db: Session, user_id: uuid.UUID, *, limit: int, offset: int, dataset_id: uuid.UUID | None = None
) -> tuple[list[Analysis], int]:
    conditions = [Analysis.user_id == user_id]
    if dataset_id is not None:
        conditions.append(Analysis.dataset_id == dataset_id)
    total = count_rows(db, Analysis, *conditions)
    rows = db.scalars(
        select(Analysis).where(*conditions).order_by(Analysis.created_at.desc()).limit(limit).offset(offset)
    ).all()
    return list(rows), total


def latest_report_ids(db: Session, analysis_ids: list[uuid.UUID]) -> dict[uuid.UUID, uuid.UUID]:
    """The newest report of each listed analysis, in one query. Analyses without one are absent."""
    if not analysis_ids:
        return {}
    rows = db.execute(
        select(Report.analysis_id, Report.id)
        .where(Report.analysis_id.in_(analysis_ids))
        .order_by(Report.analysis_id, Report.turn)
    ).all()
    # Ordered by turn, so the last row seen for an analysis is its newest report.
    return {row.analysis_id: row.id for row in rows}


def list_events(db: Session, analysis: Analysis, *, after: int) -> list[AnalysisEvent]:
    """Progress events of the current turn that are newer than event id `after`."""
    return list(
        db.scalars(
            select(AnalysisEvent)
            .where(
                AnalysisEvent.analysis_id == analysis.id,
                AnalysisEvent.turn == analysis.turn,
                AnalysisEvent.id > after,
            )
            .order_by(AnalysisEvent.id)
            .limit(200)
        ).all()
    )


def request_cancel(db: Session, analysis: Analysis) -> None:
    """Cancel a turn in the transaction of the caller. A running one stops at its next checkpoint."""
    # Not picked up yet: cancel directly. The guard keeps this safe against a worker claiming the
    # job at the same moment.
    db.execute(
        update(Analysis)
        .where(Analysis.id == analysis.id, Analysis.status == AnalysisStatus.QUEUED.value)
        .values(status=AnalysisStatus.CANCELLED.value, finished_at=utcnow(), error="Cancelled.")
        .execution_options(synchronize_session=False)
    )
    db.execute(
        update(Analysis)
        .where(Analysis.id == analysis.id, Analysis.status == AnalysisStatus.RUNNING.value)
        .values(cancel_requested=True)
        .execution_options(synchronize_session=False)
    )


def cancel(db: Session, analysis: Analysis) -> Analysis:
    request_cancel(db, analysis)
    db.commit()
    db.refresh(analysis)
    return analysis


def delete_analysis(db: Session, analysis: Analysis) -> None:
    if analysis.status in ACTIVE_STATUSES:
        raise ConflictError("Cancel the analysis before deleting it.", code="analysis_in_progress")
    db.delete(analysis)
    db.commit()
