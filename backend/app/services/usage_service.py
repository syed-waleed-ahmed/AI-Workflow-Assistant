"""What an account has used, measured against its limits."""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.db import count_rows, utcnow
from app.models import Analysis, ModelCall, Report, UsageRecord
from app.models.analysis import ACTIVE_STATUSES
from app.schemas.auth import UsageOut
from app.services import dataset_service

WINDOW = timedelta(hours=24)


def account_usage(db: Session, user_id: uuid.UUID) -> UsageOut:
    settings = get_settings()
    model_available_at = model_available_from(db)
    return UsageOut(
        analyses_available=model_available_at is None,
        analyses_available_at=model_available_at,
        analyses_today=analyses_in_window(db, user_id),
        daily_analysis_limit=settings.daily_analysis_limit,
        analyses_total=count_rows(db, UsageRecord, UsageRecord.user_id == user_id),
        datasets=dataset_service.dataset_count(db, user_id),
        max_datasets=settings.max_datasets_per_user,
        storage_used_bytes=dataset_service.storage_used_bytes(db, user_id),
        storage_used_by_runs_bytes=dataset_service.storage_used_by_runs(db, user_id),
        storage_quota_bytes=settings.user_storage_quota_bytes,
        reports=count_rows(db, Report, Report.user_id == user_id),
        max_upload_bytes=settings.max_upload_bytes,
        max_rows=settings.max_rows,
        max_columns=settings.max_columns,
    )


def model_available_from(db: Session) -> datetime | None:
    """When the site has model calls left for one more analysis, or None if it has them now.

    Turns that are queued or running count with all the calls they may still make, so that the last
    one admitted can finish.
    """
    settings = get_settings()
    if not settings.daily_model_call_limit:
        return None
    since = utcnow() - WINDOW
    used = count_rows(db, ModelCall, ModelCall.created_at >= since)
    waiting = count_rows(db, Analysis, Analysis.status.in_(ACTIVE_STATUSES))
    missing = used + (waiting + 1) * settings.model_calls_per_analysis - settings.daily_model_call_limit
    if missing <= 0:
        return None
    # The window is a rolling one: each call is available again 24 hours after it was made.
    freed = db.scalar(
        select(ModelCall.created_at)
        .where(ModelCall.created_at >= since)
        .order_by(ModelCall.created_at)
        .offset(missing - 1)
        .limit(1)
    )
    # Without enough calls to wait for, it is the turns in progress that have to finish first.
    return freed + WINDOW if freed else utcnow() + timedelta(minutes=10)


def active_analyses(db: Session, user_id: uuid.UUID) -> int:
    """Analysis turns that are queued or running."""
    return count_rows(db, Analysis, Analysis.user_id == user_id, Analysis.status.in_(ACTIVE_STATUSES))


def analyses_in_window(db: Session, user_id: uuid.UUID) -> int:
    """Analysis turns started in the last 24 hours: finished ones plus those still in progress."""
    since = utcnow() - WINDOW
    # Turns that never reached the model (cancelled while queued, dataset missing) are free.
    finished = count_rows(
        db, UsageRecord, UsageRecord.user_id == user_id, UsageRecord.created_at >= since, UsageRecord.llm_calls > 0
    )
    return finished + active_analyses(db, user_id)
