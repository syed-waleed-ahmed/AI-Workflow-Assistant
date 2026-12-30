"""Files from web addresses."""

from __future__ import annotations

from app.connections.base import FetchedFile
from app.connections.details import Details


def fetch_file(url: str, details: Details | None, *, max_bytes: int) -> FetchedFile:
    raise NotImplementedError
