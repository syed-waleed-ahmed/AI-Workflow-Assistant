"""Connections in the database, encrypted."""

from __future__ import annotations

import uuid

from sqlalchemy.orm import Session

from app.connections.details import Details
from app.workflows.definition import ConnectionKind


def open_connection(db: Session, user_id: uuid.UUID, connection_id: uuid.UUID | None, kind: ConnectionKind) -> Details:
    """The details of a connection the user owns. Raises `StepError` when there is no such one."""
    raise NotImplementedError
