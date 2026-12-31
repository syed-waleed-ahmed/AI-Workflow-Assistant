"""Dataset ingestion, retrieval and deletion. Every query is scoped to the owning user."""

from __future__ import annotations

import io
import logging
import threading
import uuid
from collections import OrderedDict
from collections.abc import Collection, Iterable
from datetime import datetime
from typing import Any, BinaryIO

import pandas as pd
from sqlalchemy import Select, func, select
from sqlalchemy.orm import Session

from app.core import capacity
from app.core.config import get_settings
from app.core.db import count_rows, lock_row, session_scope, utcnow
from app.core.exceptions import (
    NotFoundError,
    PayloadTooLargeError,
    QuotaExceededError,
    ServiceUnavailableError,
)
from app.models import Dataset, User, WorkflowRun
from app.models.workflow import ACTIVE_RUN_STATUSES
from app.services.storage_service import ObjectNotFoundError, StorageError, get_storage
from app.tools.dataset_overview import profile_dataframe
from app.utils.dataframe_utils import frame_to_table
from app.utils.file_validation import ParsedFile, dataset_label, parse_upload, safe_display_name

logger = logging.getLogger(__name__)


class _FrameCache:
    """Small LRU cache of parsed datasets so consecutive tool calls do not re-read storage.

    Bounded by total in-memory size. Cached frames are shared and must be treated as read-only;
    every tool that needs to change data works on a copy.
    """

    def __init__(self) -> None:
        self._items: OrderedDict[str, tuple[pd.DataFrame, int]] = OrderedDict()
        self._lock = threading.Lock()

    def get(self, key: str) -> pd.DataFrame | None:
        with self._lock:
            item = self._items.get(key)
            if item is None:
                return None
            self._items.move_to_end(key)
            return item[0]

    def put(self, key: str, frame: pd.DataFrame) -> None:
        size = int(frame.memory_usage(deep=True).sum())
        max_bytes = get_settings().frame_cache_mb * 1024 * 1024
        if size > max_bytes:
            return
        with self._lock:
            self._items[key] = (frame, size)
            self._items.move_to_end(key)
            while sum(item[1] for item in self._items.values()) > max_bytes:
                self._items.popitem(last=False)

    def evict(self, key: str) -> None:
        with self._lock:
            self._items.pop(key, None)

    def clear(self) -> None:
        with self._lock:
            self._items.clear()


frame_cache = _FrameCache()


def storage_used_bytes(db: Session, user_id: uuid.UUID) -> int:
    used = db.scalar(select(func.coalesce(func.sum(Dataset.stored_size_bytes), 0)).where(Dataset.user_id == user_id))
    return int(used or 0)


def storage_used_by_runs(db: Session, user_id: uuid.UUID) -> int:
    """The part of the storage that tables of workflow runs take. Deleting the runs frees it."""
    tables = (Dataset.user_id == user_id, Dataset.expires_at.is_not(None))
    return int(db.scalar(select(func.coalesce(func.sum(Dataset.stored_size_bytes), 0)).where(*tables)) or 0)


def _what_to_delete(db: Session, user_id: uuid.UUID) -> str:
    """Runs are named only to those who have some that take space."""
    return "a dataset or old runs of your workflows" if storage_used_by_runs(db, user_id) else "a dataset"


def dataset_count(db: Session, user_id: uuid.UUID) -> int:
    """The user's own datasets, without the tables of workflow runs."""
    return count_rows(db, Dataset, Dataset.user_id == user_id, Dataset.expires_at.is_(None))


def get_dataset(db: Session, user_id: uuid.UUID, dataset_id: uuid.UUID) -> Dataset:
    """Fetch a dataset the user owns. Someone else's dataset is reported as not found."""
    dataset = db.scalar(select(Dataset).where(Dataset.id == dataset_id, Dataset.user_id == user_id))
    if dataset is None:
        raise NotFoundError("Dataset not found.")
    return dataset


def list_datasets(db: Session, user_id: uuid.UUID, limit: int, offset: int) -> tuple[list[Dataset], int]:
    total = dataset_count(db, user_id)
    rows = db.scalars(
        select(Dataset)
        .where(Dataset.user_id == user_id, Dataset.expires_at.is_(None))
        .order_by(Dataset.created_at.desc())
        .limit(limit)
        .offset(offset)
    ).all()
    return list(rows), total


def _enforce_dataset_limit(db: Session, user_id: uuid.UUID) -> None:
    limit = get_settings().max_datasets_per_user
    if dataset_count(db, user_id) >= limit:
        raise QuotaExceededError(
            f"You have reached the limit of {limit} datasets. Delete one to upload another.",
            code="dataset_limit_reached",
        )


def create_dataset(
    db: Session,
    user_id: uuid.UUID,
    *,
    filename: str | None,
    source: BinaryIO,
    sheet: str | None = None,
    name: str | None = None,
) -> Dataset:
    """Validate, parse, profile and store an uploaded file as a new dataset."""
    settings = get_settings()
    size = source.seek(0, io.SEEK_END)
    if size > settings.max_upload_bytes:
        raise PayloadTooLargeError(f"Files are limited to {settings.max_upload_mb} MB.", code="file_too_large")
    _enforce_dataset_limit(db, user_id)  # before the file is parsed, to save the work
    db.commit()  # parsing can take a while; do not keep a database connection for it

    display_name = safe_display_name(filename)
    with capacity.parsing.hold():
        # Read here and not before: a file that waits for its turn stays on disk.
        source.seek(0)
        parsed = parse_upload(
            display_name,
            source.read(),
            sheet=sheet,
            max_rows=settings.max_rows,
            max_columns=settings.max_columns,
            max_cells=settings.max_cells,
        )
        buffer = io.BytesIO()
        parsed.frame.to_parquet(buffer, engine="pyarrow", compression="zstd", index=False)
        payload = buffer.getvalue()
        profile = profile_dataframe(parsed.frame, parsed.notes)

    # Again with the account locked: another upload may have finished in the meantime.
    lock_row(db, User, user_id)
    _enforce_dataset_limit(db, user_id)
    if storage_used_bytes(db, user_id) + len(payload) > settings.user_storage_quota_bytes:
        raise QuotaExceededError(
            f"This upload would exceed your {settings.user_storage_quota_mb} MB storage quota. "
            f"Delete {_what_to_delete(db, user_id)} to free space.",
            code="storage_quota_exceeded",
        )

    dataset_id = uuid.uuid4()
    storage_key = f"datasets/{user_id}/{dataset_id}.parquet"
    try:
        get_storage().put(storage_key, payload)
    except StorageError as exc:
        logger.exception("dataset upload could not be stored")
        raise ServiceUnavailableError("File storage is temporarily unavailable. Please try again.") from exc

    if name and name.strip():
        label = dataset_label(name)
    else:
        label = display_name.rsplit(".", 1)[0] or display_name
        if parsed.sheet_name:
            label += f" — {parsed.sheet_name}"
    dataset = Dataset(
        id=dataset_id,
        user_id=user_id,
        name=label[:200],
        original_filename=display_name,
        file_format=parsed.file_format,
        sheet_name=parsed.sheet_name,
        storage_key=storage_key,
        original_size_bytes=size,
        stored_size_bytes=len(payload),
        row_count=len(parsed.frame),
        column_count=int(parsed.frame.shape[1]),
        profile=profile,
    )
    db.add(dataset)
    try:
        db.commit()
    except Exception:
        db.rollback()
        _delete_object(storage_key)
        raise
    frame_cache.put(storage_key, parsed.frame)
    logger.info(
        "dataset created",
        extra={"dataset_id": str(dataset_id), "rows": dataset.row_count, "columns": dataset.column_count},
    )
    return dataset


def parse_file(filename: str, content: bytes, *, sheet: str | None, wait_seconds: float) -> ParsedFile:
    """Parse a file that a workflow has fetched, by the rules for an upload."""
    settings = get_settings()
    with capacity.parsing.hold(wait_seconds=wait_seconds):
        return parse_upload(
            safe_display_name(filename),
            content,
            sheet=sheet,
            max_rows=settings.max_rows,
            max_columns=settings.max_columns,
            max_cells=settings.max_cells,
        )


def prepare_run_table(
    user_id: uuid.UUID, run_id: uuid.UUID, *, name: str, frame: pd.DataFrame, expires_at: datetime
) -> Dataset:
    """Store a table that a step of a workflow made, and return its row for the caller to save.

    The file comes first, so that a saved row always has one. A caller that cannot save the row
    removes the file with `delete_objects`; only a crash in between leaves one without a row,
    which wastes space and nothing else. The profile is made when somebody asks for it.
    """
    settings = get_settings()
    buffer = io.BytesIO()
    frame.to_parquet(buffer, engine="pyarrow", compression="zstd", index=False)
    payload = buffer.getvalue()
    with session_scope() as db:
        used, what = storage_used_bytes(db, user_id), _what_to_delete(db, user_id)
    if used + len(payload) > settings.user_storage_quota_bytes:
        raise QuotaExceededError(
            f"The result does not fit into your {settings.user_storage_quota_mb} MB of storage. "
            f"Delete {what}, or keep fewer rows and columns.",
            code="storage_quota_exceeded",
        )
    table_id = uuid.uuid4()
    storage_key = f"datasets/{user_id}/{table_id}.parquet"
    try:
        get_storage().put(storage_key, payload)
    except StorageError as exc:
        raise ServiceUnavailableError("File storage is temporarily unavailable. Please try again.") from exc
    frame_cache.put(storage_key, frame)
    return Dataset(
        id=table_id,
        user_id=user_id,
        name=name[:200],
        original_filename=name[:255],
        file_format="run",
        storage_key=storage_key,
        original_size_bytes=len(payload),
        stored_size_bytes=len(payload),
        row_count=len(frame),
        column_count=int(frame.shape[1]),
        profile={},
        expires_at=expires_at,
        run_id=run_id,
    )


def ensure_profile(db: Session, dataset: Dataset, *, wait_seconds: float | None = None) -> Dataset:
    """Profile the table of a run the first time that its profile is needed."""
    if not dataset.profile:
        dataset.profile = profile_dataframe(load_frame(dataset, wait_seconds=wait_seconds), [])
        db.commit()
    return dataset


def delete_expired(db: Session) -> int:
    """Delete the tables of runs that have expired. Returns how many.

    A run that is still going on keeps its tables, however long it waits for an approval.
    """
    in_use = select(WorkflowRun.id).where(WorkflowRun.id == Dataset.run_id, WorkflowRun.status.in_(ACTIVE_RUN_STATUSES))
    expired = db.scalars(select(Dataset).where(Dataset.expires_at < utcnow(), ~in_use.exists()).limit(500)).all()
    for dataset in expired:
        delete_dataset(db, dataset)
    return len(expired)


def forget_run_tables(db: Session, run_ids: Collection[uuid.UUID] | Select[Any]) -> list[str]:
    """Delete the rows of the tables that these runs made, for the caller to commit with the runs.

    Returns the keys of their files, which `delete_objects` removes after the commit.
    """
    tables = db.scalars(select(Dataset).where(Dataset.run_id.in_(run_ids))).all()
    for table in tables:
        db.delete(table)
    return [table.storage_key for table in tables]


def delete_objects(storage_keys: Iterable[str]) -> None:
    for key in storage_keys:
        _delete_object(key)


def load_frame(dataset: Dataset, *, wait_seconds: float | None = None) -> pd.DataFrame:
    """Load a dataset's rows. The returned frame is shared: do not modify it in place."""
    cached = frame_cache.get(dataset.storage_key)
    if cached is not None:
        return cached
    with capacity.parsing.hold(wait_seconds=wait_seconds):
        # Another request may have loaded it while this one waited.
        cached = frame_cache.get(dataset.storage_key)
        if cached is not None:
            return cached
        try:
            payload = get_storage().get(dataset.storage_key)
        except ObjectNotFoundError as exc:
            raise NotFoundError("The file for this dataset is no longer available.") from exc
        except StorageError as exc:
            raise ServiceUnavailableError("File storage is temporarily unavailable. Please try again.") from exc
        frame = pd.read_parquet(io.BytesIO(payload), engine="pyarrow")
        frame_cache.put(dataset.storage_key, frame)
        return frame


def preview(dataset: Dataset, limit: int, offset: int) -> dict[str, Any]:
    frame = load_frame(dataset)
    window = frame.iloc[offset : offset + limit]
    table = frame_to_table(window, max_rows=limit, total_rows=len(frame))
    return {"columns": table.columns, "rows": table.rows, "total_rows": len(frame), "offset": offset}


def rename_dataset(db: Session, dataset: Dataset, name: str) -> Dataset:
    dataset.name = dataset_label(name)
    db.commit()
    return dataset


def _delete_object(storage_key: str) -> None:
    frame_cache.evict(storage_key)
    try:
        get_storage().delete(storage_key)
    except StorageError:
        # The database row is the source of truth; an orphaned object only wastes space.
        logger.warning("could not delete stored object", extra={"storage_key": storage_key})


def delete_dataset(db: Session, dataset: Dataset) -> None:
    storage_key = dataset.storage_key
    db.delete(dataset)
    db.commit()
    _delete_object(storage_key)


def delete_all_for_user(db: Session, user_id: uuid.UUID) -> None:
    """Remove every stored object belonging to a user (rows are removed by cascade)."""
    keys = db.scalars(select(Dataset.storage_key).where(Dataset.user_id == user_id)).all()
    for key in keys:
        _delete_object(key)
