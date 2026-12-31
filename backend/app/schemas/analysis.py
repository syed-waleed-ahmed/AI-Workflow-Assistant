from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.utils.plain_text import without_control_characters

Status = Literal["queued", "running", "completed", "failed", "cancelled"]


def _clean_question(value: str) -> str:
    cleaned = " ".join(without_control_characters(value).split())
    if len(cleaned) < 3:
        raise ValueError("Ask a question of at least 3 characters.")
    return cleaned


class CreateAnalysisRequest(BaseModel):
    dataset_id: uuid.UUID
    question: str = Field(max_length=2000)
    setup_id: uuid.UUID | None = Field(default=None, description="A saved set-up for the analyst to keep to.")

    _question = field_validator("question")(_clean_question)


class FollowUpRequest(BaseModel):
    question: str = Field(max_length=2000)

    _question = field_validator("question")(_clean_question)


class AnalysisSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    dataset_id: uuid.UUID | None
    dataset_name: str
    title: str
    status: Status
    turn: int
    error: str | None
    created_at: datetime
    started_at: datetime | None
    finished_at: datetime | None
    # The name of the set-up that the analysis keeps a copy of, if it was started with one.
    setup_name: str | None = None
    # The report of the newest completed turn, so a list can export it without opening the
    # conversation. Filled in by the list endpoint only.
    latest_report_id: uuid.UUID | None = None


class MessageOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    turn: int
    role: Literal["user", "assistant"]
    content: str
    report_id: uuid.UUID | None
    created_at: datetime


class AnalysisOut(AnalysisSummary):
    messages: list[MessageOut]


class AnalysisList(BaseModel):
    items: list[AnalysisSummary]
    total: int


class EventOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    turn: int
    kind: str
    label: str
    detail: dict[str, Any] | None
    created_at: datetime


class EventsOut(BaseModel):
    status: Status
    turn: int
    error: str | None
    events: list[EventOut]
