from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, StringConstraints

from app.connections.details import AnyDetails
from app.utils.plain_text import without_control_characters
from app.workflows.definition import ConnectionKind


def _one_line(value: object) -> object:
    return " ".join(without_control_characters(value).split()) if isinstance(value, str) else value


ConnectionName = Annotated[str, BeforeValidator(_one_line), StringConstraints(min_length=1, max_length=80)]


class CreateConnectionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    name: ConnectionName
    details: AnyDetails


class ChangeConnectionRequest(BaseModel):
    """What is left out stays as it is. Details are replaced as a whole, with their secrets."""

    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    name: ConnectionName | None = None
    details: AnyDetails | None = None


class ConnectionOut(BaseModel):
    """A connection without its sign-in details, which never leave the server again."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    kind: ConnectionKind
    summary: str = Field(description="Where it leads, such as a host, a channel or the recipients.")
    tested_at: datetime | None
    test_error: str | None = Field(description="What went wrong in the last test. None: it worked, or was never made.")
    created_at: datetime
    updated_at: datetime


class SavedConnection(ConnectionOut):
    signing_secret: str | None = Field(
        default=None,
        description="Only for a webhook whose secret was made by the server, and only in this answer. Store it now.",
    )


class ConnectionList(BaseModel):
    items: list[ConnectionOut]
    total: int


class ConnectionUse(BaseModel):
    workflow_id: uuid.UUID
    name: str
    in_draft: bool
    in_published: bool = Field(description="Whether the published version, which runs use, has a step with it.")


class ConnectionUses(BaseModel):
    workflows: list[ConnectionUse] = Field(description="The owner's workflows that have a step with this connection.")


class ConnectionTest(BaseModel):
    ok: bool
    message: str = Field(description="What works, or what does not. No message was sent to find out.")
    connection: ConnectionOut
