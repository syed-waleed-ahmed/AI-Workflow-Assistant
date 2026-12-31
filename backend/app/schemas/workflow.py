from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, StringConstraints

from app.utils.plain_text import without_control_characters
from app.workflows.definition import StepId, StepType, WorkflowDefinition
from app.workflows.planning import RunState, SkipReason
from app.workflows.templates import Template
from app.workflows.tool_forms import ToolForm
from app.workflows.validation import ValidationResult
from app.workflows.values import StepOutput

StepRunStatus = Literal["pending", "queued", "running", "waiting", "succeeded", "failed", "skipped", "cancelled"]
DeliveryState = Literal["sending", "sent", "failed", "unknown"]


def _one_line(value: object) -> object:
    return " ".join(without_control_characters(value).split()) if isinstance(value, str) else value


def _text(value: object) -> object:
    return without_control_characters(value).strip() if isinstance(value, str) else value


WorkflowName = Annotated[str, BeforeValidator(_one_line), StringConstraints(min_length=1, max_length=120)]
Description = Annotated[str, BeforeValidator(_text), StringConstraints(max_length=500)]
Comment = Annotated[str, BeforeValidator(_text), StringConstraints(max_length=1000)]


# ---------------------------------------------------------------- workflows


class CreateWorkflowRequest(BaseModel):
    name: WorkflowName
    description: Description = ""
    definition: WorkflowDefinition = Field(default_factory=WorkflowDefinition)


class SaveWorkflowRequest(BaseModel):
    """What is left out stays as it is."""

    revision: int = Field(description="The revision these changes are based on.")
    name: WorkflowName | None = None
    description: Description | None = None
    definition: WorkflowDefinition | None = None


class RevisionRequest(BaseModel):
    revision: int = Field(description="The revision that you have seen.")


class TestRequest(RevisionRequest):
    until: StepId | None = Field(
        default=None, description="Run only this step and those before it. The steps after it may be unfinished."
    )


class LastRun(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    status: RunState
    created_at: datetime


class WorkflowSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    description: str
    revision: int
    published_version: int | None = Field(description="The version that runs use. None: not published yet.")
    has_unpublished_changes: bool
    created_at: datetime
    updated_at: datetime
    last_run: LastRun | None = None


class WorkflowOut(WorkflowSummary):
    definition: WorkflowDefinition
    problems: ValidationResult


class ToolList(BaseModel):
    items: list[ToolForm]


class TemplateList(BaseModel):
    items: list[Template]


class WorkflowList(BaseModel):
    items: list[WorkflowSummary]
    total: int


class VersionOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    number: int
    created_at: datetime


class VersionList(BaseModel):
    items: list[VersionOut]


class VersionDetail(VersionOut):
    definition: WorkflowDefinition


# ---------------------------------------------------------------- runs


class DeliveryOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    target: str
    status: DeliveryState
    detail: str | None
    finished_at: datetime | None


class StepProgress(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    step_id: str
    status: StepRunStatus
    attempts: int
    available_at: datetime = Field(description="When a queued step may start: later than now while it waits to retry.")
    started_at: datetime | None
    finished_at: datetime | None


class StepRunOut(StepProgress):
    name: str
    type: StepType
    error: str | None
    skip_reason: SkipReason | None
    output: StepOutput | None
    delivery: DeliveryOut | None = None
    data_gone: bool = Field(default=False, description="The table that the step made or used has been deleted.")
    data_until: datetime | None = Field(
        default=None, description="When the table that the step made is deleted. Known once the run has ended."
    )


class RunSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    workflow_id: uuid.UUID
    workflow_name: str
    version: int | None
    is_test: bool
    trigger: str
    status: RunState
    cancel_requested: bool
    created_at: datetime
    finished_at: datetime | None


class RunOut(RunSummary):
    definition: WorkflowDefinition
    steps: list[StepRunOut]


class RunList(BaseModel):
    items: list[RunSummary]
    total: int


class RunEventOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    step_id: str | None
    level: Literal["info", "warning", "error"]
    message: str
    created_at: datetime


class RunEventsOut(BaseModel):
    """What the page of a run polls: the events after the last one it has, and how far each step is.

    The results of the steps are not in it. They are read once, when a step has ended.
    """

    status: RunState
    cancel_requested: bool
    steps: list[StepProgress]
    events: list[RunEventOut]


class RetryRequest(BaseModel):
    send_again: bool = Field(
        default=False, description="Also send a message again that may already have arrived the last time."
    )


# ---------------------------------------------------------------- approvals


class ApprovalOut(BaseModel):
    id: uuid.UUID
    run_id: uuid.UUID
    workflow_id: uuid.UUID
    workflow_name: str
    is_test: bool
    name: str
    message: str
    waiting_since: datetime


class ApprovalList(BaseModel):
    items: list[ApprovalOut]
    total: int


class DecisionRequest(BaseModel):
    decision: Literal["approve", "reject"]
    comment: Comment = ""
