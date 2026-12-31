from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, status

from app.api.deps import CurrentUser, DbSession, Pagination, workflows_on
from app.connections import store
from app.connections.details import Details, WebhookDetails
from app.core.rate_limit import rate_limiter
from app.models import Connection
from app.schemas.connection import (
    ChangeConnectionRequest,
    ConnectionList,
    ConnectionOut,
    ConnectionTest,
    ConnectionUse,
    ConnectionUses,
    CreateConnectionRequest,
    SavedConnection,
)

router = APIRouter(prefix="/connections", tags=["connections"], dependencies=[Depends(workflows_on)])

TESTS_PER_MINUTE = 10


def _saved(connection: Connection, details: Details | None) -> SavedConnection:
    answer = SavedConnection.model_validate(connection)
    if isinstance(details, WebhookDetails) and "signing_secret" not in details.model_fields_set:
        answer.signing_secret = details.signing_secret.get_secret_value()
    return answer


@router.get("", response_model=ConnectionList)
def list_connections(user: CurrentUser, db: DbSession, page: Pagination) -> ConnectionList:
    rows, total = store.list_connections(db, user.id, limit=page.limit, offset=page.offset)
    return ConnectionList(items=[ConnectionOut.model_validate(row) for row in rows], total=total)


@router.post("", response_model=SavedConnection, status_code=status.HTTP_201_CREATED)
def create_connection(payload: CreateConnectionRequest, user: CurrentUser, db: DbSession) -> SavedConnection:
    """Store sign-in details, encrypted. No answer ever contains them again."""
    connection = store.create_connection(db, user.id, name=payload.name, details=payload.details)
    return _saved(connection, payload.details)


@router.patch("/{connection_id}", response_model=SavedConnection)
def change_connection(
    connection_id: uuid.UUID, payload: ChangeConnectionRequest, user: CurrentUser, db: DbSession
) -> SavedConnection:
    """Rename a connection or replace its details. New details need every secret again."""
    connection = store.get_connection(db, user.id, connection_id)
    store.change_connection(db, connection, name=payload.name, details=payload.details)
    return _saved(connection, payload.details)


@router.get("/{connection_id}/uses", response_model=ConnectionUses)
def connection_uses(connection_id: uuid.UUID, user: CurrentUser, db: DbSession) -> ConnectionUses:
    """The workflows that would lose this connection, so that a person can see them before deleting it."""
    uses = store.workflows_using(db, store.get_connection(db, user.id, connection_id))
    return ConnectionUses(
        workflows=[
            ConnectionUse(
                workflow_id=use.workflow.id,
                name=use.workflow.name,
                in_draft=use.in_draft,
                in_published=use.in_published,
            )
            for use in uses
        ]
    )


@router.delete("/{connection_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_connection(connection_id: uuid.UUID, user: CurrentUser, db: DbSession) -> None:
    """Delete a connection. A workflow that uses it fails at that step until it gets another one."""
    store.delete_connection(db, store.get_connection(db, user.id, connection_id))


@router.post("/{connection_id}/test", response_model=ConnectionTest)
def test_connection(connection_id: uuid.UUID, user: CurrentUser, db: DbSession) -> ConnectionTest:
    """Try a connection out without sending a message to anybody. `ok` tells whether it worked."""
    connection = store.get_connection(db, user.id, connection_id)
    rate_limiter.check(f"connection-test:{user.id}", TESTS_PER_MINUTE)
    result = store.try_connection(db, connection)
    db.expire(connection)  # it may have been changed or deleted while the other server was slow
    connection = store.get_connection(db, user.id, connection_id)
    return ConnectionTest(ok=result.ok, message=result.message, connection=ConnectionOut.model_validate(connection))
