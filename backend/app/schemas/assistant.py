"""What the API takes and gives for the assistant of the builder."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, StringConstraints

from app.assistant.prompt import MAX_REQUEST_CHARS
from app.utils.plain_text import without_control_characters
from app.workflows.definition import WorkflowDefinition

MIN_REQUEST_CHARS = 3


def _clean(value: object) -> object:
    return " ".join(without_control_characters(value).split()) if isinstance(value, str) else value


class AskAssistantRequest(BaseModel):
    request: Annotated[
        str, BeforeValidator(_clean), StringConstraints(min_length=MIN_REQUEST_CHARS, max_length=MAX_REQUEST_CHARS)
    ]
    definition: WorkflowDefinition = Field(description="The draft as the builder has it now, saved or not.")


class AssistantDecision(BaseModel):
    decision: Literal["accepted", "rejected"]


class AssistantMessageOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    request: str
    status: Literal["queued", "running", "answered", "failed"]
    answer: str | None = Field(description="What the assistant says: what it changed, or the answer to a question.")
    proposal: WorkflowDefinition | None = Field(
        description="The draft with the edits of the assistant. Nothing is changed until the builder saves it."
    )
    problems: list[str] = Field(description="What the edits leave wrong.")
    for_person: list[str] = Field(description="What the person still has to choose in the steps of the proposal.")
    error: str | None = Field(description="Why there is no answer.")
    decision: Literal["accepted", "rejected"] | None
    created_at: datetime
    finished_at: datetime | None


class AssistantConversation(BaseModel):
    items: list[AssistantMessageOut] = Field(description="The oldest first. The newest 20 are kept.")
    requests_today: int
    daily_limit: int
    available_at: datetime | None = Field(
        description="When the site has requests to the AI model left again. None: it has them now."
    )
