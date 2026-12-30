"""Gates for work that needs much memory, so that parallel requests cannot exhaust the host.

Argon2 takes 64 MB for every password it hashes, and a large spreadsheet several times its size
while it is parsed. The web server runs up to 40 requests at once; the free host has 512 MB for all
of them. A gate lets a few through and makes the others wait. Only so many may wait, because each
one keeps a thread of the server busy.
"""

from __future__ import annotations

import math
import threading
from collections.abc import Iterator
from contextlib import contextmanager

from app.core.exceptions import ServiceUnavailableError


class Gate:
    def __init__(self, name: str, *, slots: int, waiting: int, wait_seconds: float):
        self.name = name
        self.slots = slots
        self._waiting = waiting
        self._wait_seconds = wait_seconds
        self._free = threading.Semaphore(slots)
        self._queue = threading.Semaphore(waiting) if waiting else None

    @contextmanager
    def hold(self, *, wait_seconds: float | None = None) -> Iterator[None]:
        """Run the block when there is room. Raises `ServiceUnavailableError` when that takes too long."""
        if not self._enter(self._wait_seconds if wait_seconds is None else wait_seconds):
            raise ServiceUnavailableError(
                "The server is busy. Please try again in a moment.",
                code="server_busy",
                headers={"Retry-After": str(max(1, math.ceil(self._wait_seconds)))},
            )
        try:
            yield
        finally:
            self._free.release()

    def _enter(self, wait_seconds: float) -> bool:
        if self._free.acquire(blocking=False):
            return True
        if self._queue is None or not self._queue.acquire(blocking=False):
            return False
        try:
            return self._free.acquire(timeout=wait_seconds)
        finally:
            self._queue.release()


# One at a time each: on a small host two at once would not finish sooner, only need more memory.
hashing = Gate("hashing", slots=1, waiting=12, wait_seconds=15)
parsing = Gate("parsing", slots=1, waiting=8, wait_seconds=60)
