"""Connections in the database. Everything is scoped to the owner, and only `summary` is readable."""

from __future__ import annotations

import logging
import uuid
from collections.abc import Mapping
from typing import Any, NamedTuple

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.connections import checks
from app.connections.details import Details
from app.connections.encryption import NoKeys, Unreadable, keys_problem, read_by, seal, seal_again, unseal
from app.connections.network import INTERNET, Network
from app.core.capacity import Gate
from app.core.config import get_settings
from app.core.db import count_rows, lock_row, utcnow
from app.core.exceptions import NotFoundError, QuotaExceededError, ServiceUnavailableError, UnprocessableError
from app.models import Connection, Trigger, User, Workflow, WorkflowVersion
from app.workflows.definition import ConnectionKind
from app.workflows.errors import StepError, TransientError

logger = logging.getLogger(__name__)

_MAX_TEST_ERROR = 500  # the size of the column

# Each trial keeps a thread of the web server busy while it waits for another server.
_trials = Gate("connection trials", slots=4, waiting=0, wait_seconds=checks.SECONDS)


def _seal(details: Details, connection_id: uuid.UUID, user_id: uuid.UUID) -> str:
    try:
        return seal(details, connection_id, user_id)
    except NoKeys:
        raise ServiceUnavailableError(
            "Connections are not set up on this server, so sign-in details cannot be stored.",
            code="connections_not_configured",
        ) from None


def _unseal(connection: Connection) -> Details:
    try:
        return unseal(connection.encrypted, connection.id, connection.user_id)
    except NoKeys:
        raise StepError("Connections are not set up on this server.") from None
    except Unreadable:
        text = f"The sign-in details of '{connection.name}' cannot be read any more. Enter them again."
        raise StepError(text) from None


def open_connection(db: Session, user_id: uuid.UUID, connection_id: uuid.UUID | None, kind: ConnectionKind) -> Details:
    """The details of a connection the user owns. Raises `StepError` when there is no such one."""
    if connection_id is None:
        raise StepError("The step has no connection. Choose one and publish the workflow again.")
    connection = db.scalar(select(Connection).where(Connection.id == connection_id, Connection.user_id == user_id))
    if connection is None:
        raise StepError("The connection of this step was deleted. Choose another one and publish the workflow again.")
    if connection.kind != kind:
        raise StepError(f"The connection '{connection.name}' is of another kind than the step needs.")
    return _unseal(connection)


def get_connection(db: Session, user_id: uuid.UUID, connection_id: uuid.UUID) -> Connection:
    """Fetch a connection the user owns. Someone else's connection is reported as not found."""
    connection = db.scalar(select(Connection).where(Connection.id == connection_id, Connection.user_id == user_id))
    if connection is None:
        raise NotFoundError("Connection not found.")
    return connection


def list_connections(db: Session, user_id: uuid.UUID, *, limit: int, offset: int) -> tuple[list[Connection], int]:
    rows = db.scalars(
        select(Connection)
        .where(Connection.user_id == user_id)
        .order_by(Connection.created_at.desc(), Connection.id)
        .limit(limit)
        .offset(offset)
    ).all()
    return list(rows), count_rows(db, Connection, Connection.user_id == user_id)


def create_connection(db: Session, user_id: uuid.UUID, *, name: str, details: Details) -> Connection:
    connection_id = uuid.uuid4()
    encrypted = _seal(details, connection_id, user_id)
    lock_row(db, User, user_id)
    limit = get_settings().max_connections_per_user
    if count_rows(db, Connection, Connection.user_id == user_id) >= limit:
        raise QuotaExceededError(
            f"You have reached the limit of {limit} connections. Delete one to create another.",
            code="connection_limit_reached",
        )
    connection = Connection(
        id=connection_id,
        user_id=user_id,
        name=name,
        kind=details.kind,
        summary=details.target,
        encrypted=encrypted,
    )
    db.add(connection)
    db.commit()
    logger.info("connection created", extra={"connection_id": str(connection.id), "kind": connection.kind})
    return connection


def change_connection(db: Session, connection: Connection, *, name: str | None, details: Details | None) -> Connection:
    """Rename it, or replace the details as a whole.

    The secret has to be entered again with every change of the details. If the old one stayed, a
    stolen session could change the host and have the password sent there.
    """
    if details is not None:
        if details.kind != connection.kind:
            raise UnprocessableError(
                "A connection keeps its kind. Create a new one instead.", code="connection_kind_fixed"
            )
        connection.encrypted = _seal(details, connection.id, connection.user_id)
        connection.summary = details.target
        connection.tested_at = connection.test_error = None
        logger.info("connection details replaced", extra={"connection_id": str(connection.id)})
    if name is not None:
        connection.name = name
    connection.updated_at = utcnow()
    db.commit()
    return connection


class Use(NamedTuple):
    workflow: Workflow
    in_draft: bool
    in_published: bool


def _names(definition: object, connection_id: uuid.UUID) -> bool:
    """Whether a stored definition has a step with this connection. A draft is stored as it was sent."""
    steps = definition.get("steps") if isinstance(definition, Mapping) else None
    for step in steps if isinstance(steps, list) else []:
        config: Any = step.get("config") if isinstance(step, Mapping) else None
        if isinstance(config, Mapping) and str(config.get("connection_id", "")).lower() == str(connection_id):
            return True
    return False


def workflows_using(db: Session, connection: Connection) -> list[Use]:
    """The owner's workflows that have a step with this connection, in the draft or in what runs use."""
    owned = Workflow.user_id == connection.user_id
    running = (Workflow.id == WorkflowVersion.workflow_id) & (Workflow.published_version == WorkflowVersion.number)
    published = {
        row.workflow_id: row.definition
        for row in db.execute(
            select(WorkflowVersion.workflow_id, WorkflowVersion.definition).join(Workflow, running).where(owned)
        )
    }
    uses = []
    for workflow in db.scalars(select(Workflow).where(owned).order_by(Workflow.name, Workflow.id)):
        use = Use(workflow, _names(workflow.draft, connection.id), _names(published.get(workflow.id), connection.id))
        if use.in_draft or use.in_published:
            uses.append(use)
    return uses


def delete_connection(db: Session, connection: Connection) -> None:
    """Delete it, also when a published workflow uses it. That step then fails and says why."""
    db.delete(connection)
    db.commit()
    logger.info("connection deleted", extra={"connection_id": str(connection.id)})


class Trial(NamedTuple):
    ok: bool
    message: str


def try_connection(db: Session, connection: Connection, *, network: Network = INTERNET) -> Trial:
    """Try it out as far as that is possible without sending a message, and keep the result.

    Raises `ServiceUnavailableError` when too many are being tried out already.
    """
    if keys_problem():
        # A fault of this server, which must not be kept as the result of trying the connection.
        raise ServiceUnavailableError(
            "Connections are not set up on this server, so none can be tried out.",
            code="connections_not_configured",
        )
    connection_id, tested = connection.id, connection.encrypted
    db.commit()  # the network may take its time; the database connection goes back until then
    with _trials.hold():
        try:
            result = Trial(True, checks.check(_unseal(connection), network=network))
        except (StepError, TransientError) as exc:
            result = Trial(False, str(exc)[:_MAX_TEST_ERROR])
    # Only if the details are still the ones that were tried out.
    db.execute(
        update(Connection)
        .where(Connection.id == connection_id, Connection.encrypted == tested)
        .values(tested_at=utcnow(), test_error=None if result.ok else result.message)
    )
    db.commit()
    return result


class Reencrypted(NamedTuple):
    done: int  # the first key reads them
    unreadable: int
    behind: int  # stored meanwhile by a server that still has the older list of keys


def reencrypt_all(db: Session) -> Reencrypted:
    """Encrypt every connection with the first key, so that the older ones can be taken away.

    A connection that a user changes meanwhile is left alone. Whether it has the first key depends
    on the server that stored it, so the result is counted from what is in the database afterwards.
    """
    return _reencrypt(db, Connection, "encrypted")


def reencrypt_signing_secrets(db: Session) -> Reencrypted:
    """The same for the signing secrets of webhook triggers, which the same keys encrypt."""
    return _reencrypt(db, Trigger, "signing_secret")


def _reencrypt(db: Session, model: type[Connection] | type[Trigger], name: str) -> Reencrypted:
    column = getattr(model, name)
    stored = column.is_not(None)
    for row_id, encrypted in db.execute(select(model.id, column).where(stored)).all():
        try:
            renewed = seal_again(encrypted)
        except Unreadable:
            logger.warning("%s %s cannot be read with any of the keys.", model.__name__, row_id)
            continue
        db.execute(update(model).where(model.id == row_id, column == encrypted).values({name: renewed}))
    db.commit()
    readers = [read_by(encrypted) for encrypted in db.scalars(select(column).where(stored)).all()]
    return Reencrypted(readers.count("first"), readers.count("none"), readers.count("older"))
