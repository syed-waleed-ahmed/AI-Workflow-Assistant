"""A worker's hold on one queued row, proven by a token and kept alive by a timer.

A row counts as abandoned when its heartbeat stops, for example because the host restarted, and
another worker may then take it. The first worker can still be alive, though: paused, or cut off from
the database for a while. Each claim therefore gets a token of its own, and everything the holder
writes has to match it. Whoever lost the row finds out at the next write and leaves it alone.
"""

from __future__ import annotations

import logging
import threading
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

from sqlalchemy import and_, update
from sqlalchemy.orm import Session

from app.core.db import session_scope, utcnow

logger = logging.getLogger(__name__)

HEARTBEAT_SECONDS = 20.0
# Six missed heartbeats: long enough for a slow moment on a shared CPU.
STALE_AFTER_SECONDS = 120


class LeaseLost(RuntimeError):
    """Another worker owns the row now, or it is gone. Nothing more may be written for it."""


class Lease:
    """`table` needs the columns `id`, `claim_token` and `heartbeat_at`."""

    def __init__(self, table: Any, row_id: uuid.UUID, token: uuid.UUID):
        self.row_id = row_id
        self._table = table
        self._token = token
        self._lost = threading.Event()

    def write(self, db: Session, **values: Any) -> None:
        """Update the row in this transaction, provided that it is still held."""
        table = self._table
        written = db.execute(
            update(table)
            .where(and_(table.id == self.row_id, table.claim_token == self._token))
            .values(**values)
            .execution_options(synchronize_session=False)
        )
        if not written.rowcount:  # type: ignore[attr-defined]
            self._lost.set()
            raise LeaseLost(str(self.row_id))

    def check(self) -> None:
        if self._lost.is_set():
            raise LeaseLost(str(self.row_id))

    def _beat(self, done: threading.Event) -> None:
        while not done.wait(HEARTBEAT_SECONDS):
            try:
                with session_scope() as db:
                    self.write(db, heartbeat_at=utcnow())
            except LeaseLost:
                return
            except Exception:
                # A database that is away for a moment is no reason to stop; the next beat may get through.
                logger.warning("heartbeat failed", exc_info=True)

    @contextmanager
    def kept_alive(self) -> Iterator[None]:
        """Refresh the heartbeat for as long as the block runs, whatever it is waiting for."""
        done = threading.Event()
        timer = threading.Thread(target=self._beat, args=(done,), name=f"heartbeat-{self.row_id}", daemon=True)
        timer.start()
        try:
            yield
        finally:
            done.set()
            timer.join(5)
