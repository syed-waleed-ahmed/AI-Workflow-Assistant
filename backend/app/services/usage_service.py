"""What an account has used, measured against its limits."""

from __future__ import annotations

import uuid
from datetime import timedelta

from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.db import count_rows, utcnow
from app.models import Analysis, Report, UsageRecord
from app.models.analysis import ACTIVE_STATUSES
from app.schemas.auth import UsageOut
from app.services import dataset_service


def account_usage(db: Session, user_id: uuid.UUID) -> UsageOut:
    settings = get_settings()
    return UsageOut(
        analyses_today=analyses_in_window(db, user_id),
        daily_analysis_limit=settings.daily_analysis_limit,
        analyses_total=count_rows(db, UsageRecord, UsageRecord.user_id == user_id),
        datasets=dataset_service.dataset_count(db, user_id),
        max_datasets=settings.max_datasets_per_user,
        storage_used_bytes=dataset_service.storage_used_bytes(db, user_id),
        storage_quota_bytes=settings.user_storage_quota_bytes,
        reports=count_rows(db, Report, Report.user_id == user_id),
        max_upload_bytes=settings.max_upload_bytes,
        max_rows=settings.max_rows,
        max_columns=settings.max_columns,
    )


def active_analyses(db: Session, user_id: uuid.UUID) -> int:
    """Analysis turns that are queued or running."""
    return count_rows(db, Analysis, Analysis.user_id == user_id, Analysis.status.in_(ACTIVE_STATUSES))


def analyses_in_window(db: Session, user_id: uuid.UUID) -> int:
    """Analysis turns started in the last 24 hours: finished ones plus those still in progress."""
    since = utcnow() - timedelta(hours=24)
    # Turns that never reached the model (cancelled while queued, dataset missing) are free.
    finished = count_rows(
        db, UsageRecord, UsageRecord.user_id == user_id, UsageRecord.created_at >= since, UsageRecord.llm_calls > 0
    )
    return finished + active_analyses(db, user_id)
