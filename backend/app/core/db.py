"""Database engine, session factory and shared column types."""

from __future__ import annotations

import json
import re
import sqlite3
import threading
import time
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from typing import Any, ClassVar

from sqlalchemy import JSON, ColumnElement, DateTime, Engine, create_engine, event, func, inspect, select, update
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.engine import Dialect
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker
from sqlalchemy.pool import StaticPool
from sqlalchemy.types import TypeDecorator

from app.core.config import get_settings


def utcnow() -> datetime:
    return datetime.now(UTC)


class UTCDateTime(TypeDecorator[datetime]):
    """Timezone-aware UTC timestamps on every backend (SQLite drops tzinfo)."""

    impl = DateTime(timezone=True)
    cache_ok = True

    def process_bind_param(self, value: datetime | None, dialect: Dialect) -> datetime | None:
        if value is None:
            return None
        if value.tzinfo is None:
            raise ValueError("naive datetime passed to a UTC column")
        return value.astimezone(UTC)

    def process_result_value(self, value: datetime | None, dialect: Dialect) -> datetime | None:
        if value is None:
            return None
        return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


# JSONB on PostgreSQL, plain JSON elsewhere (SQLite in development and tests).
JSONType = JSON().with_variant(JSONB(), "postgresql")


_ESCAPED_NUL = re.compile(r"(?<!\\)((?:\\\\)*)\\u0000")


def _to_json(value: Any) -> str:
    """JSON for a column, without the one character that PostgreSQL cannot store.

    It can come from a cell of an upload or from the model, so it is removed here for all of them. An
    even number of backslashes in front of the escape is text that only looks like one.
    """
    return _ESCAPED_NUL.sub(r"\1", json.dumps(value))


class Base(DeclarativeBase):
    type_annotation_map: ClassVar[dict[Any, Any]] = {dict[str, Any]: JSONType, list[Any]: JSONType}


# How long a connection asks again for its turn to switch a file to write-ahead logging.
_SWITCH_SECONDS = 2.0


def _write_ahead(cursor: Any) -> None:
    """Switch the file to write-ahead logging, in which a reader and a writer do not block each other.

    The migrations leave a new file in the mode it was made with, so the first connections of the
    server switch it. SQLite does that at once or not at all: while another connection writes, it
    refuses without waiting, as it would wait with any other statement. The two workers connect
    together when the server starts, and one of them failed there. So this asks again for a moment.
    """
    deadline = time.monotonic() + _SWITCH_SECONDS
    while True:
        try:
            cursor.execute("PRAGMA journal_mode=WAL")
            return
        except sqlite3.OperationalError as exc:
            if "locked" not in str(exc) or time.monotonic() >= deadline:
                raise
        time.sleep(0.01)


def _build_engine(url: str) -> Engine:
    if url.startswith("sqlite"):
        kwargs: dict[str, Any] = {"connect_args": {"check_same_thread": False}, "json_serializer": _to_json}
        if ":memory:" in url or url == "sqlite://":
            kwargs["poolclass"] = StaticPool
        engine = create_engine(url, **kwargs)

        @event.listens_for(engine, "connect")
        def _sqlite_pragmas(dbapi_connection: Any, _record: Any) -> None:
            cursor = dbapi_connection.cursor()
            cursor.execute("PRAGMA foreign_keys=ON")
            _write_ahead(cursor)
            cursor.close()

        return engine

    settings = get_settings()
    return create_engine(
        url,
        pool_size=settings.db_pool_size,
        max_overflow=5,
        pool_pre_ping=True,
        pool_recycle=300,
        json_serializer=_to_json,
        # Managed Postgres is usually reached through a transaction pooler (Supavisor, PgBouncer),
        # which cannot keep server-side prepared statements between transactions.
        connect_args={"prepare_threshold": None, "connect_timeout": 10},
    )


_engine: Engine | None = None
_session_factory: sessionmaker[Session] | None = None
_building = threading.Lock()


def get_engine() -> Engine:
    """The one engine of the process, made on first use.

    The workers ask for it together when the server starts. Without the lock each of them made an
    engine, and so a pool of connections, of its own.
    """
    global _engine, _session_factory
    if _engine is None:
        with _building:
            if _engine is None:
                engine = _build_engine(get_settings().database_url)
                _session_factory = sessionmaker(bind=engine, expire_on_commit=False, autoflush=False)
                _engine = engine
    return _engine


def get_session_factory() -> sessionmaker[Session]:
    get_engine()
    assert _session_factory is not None
    return _session_factory


def lock_row(db: Session, model: type[Base], row_id: uuid.UUID) -> None:
    """Hold a row until the transaction ends, so that a check and the write after it happen as one.

    A write that changes nothing, because it works on SQLite too, which has no `SELECT ... FOR UPDATE`.
    On PostgreSQL it does not hold up inserts that refer to the row, which that statement would.
    """
    key = inspect(model).primary_key[0]
    db.execute(update(model).where(key == row_id).values({key.name: key}).execution_options(synchronize_session=False))


def count_rows(db: Session, model: type[Base], *conditions: ColumnElement[bool]) -> int:
    return db.scalar(select(func.count()).select_from(model).where(*conditions)) or 0


def get_db() -> Iterator[Session]:
    """FastAPI dependency: one session per request, rolled back on error."""
    session = get_session_factory()()
    try:
        yield session
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()


@contextmanager
def session_scope() -> Iterator[Session]:
    """Transactional scope for background work: commit on success, roll back on error."""
    session = get_session_factory()()
    try:
        yield session
        session.commit()
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()
