"""Triggers as the API takes and shows them."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from app.schemas.workflow import LastRun
from app.workflows.schedule import Schedule

# Compared exactly with the name of an upload, as a step does that gets the newest dataset with a name.
DatasetName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ScheduleTrigger(_Strict):
    kind: Literal["schedule"]
    schedule: Schedule


class WebhookTrigger(_Strict):
    kind: Literal["webhook"]
    require_signature: bool = Field(
        default=True, description="Whether a request must be signed with the signing secret of this webhook."
    )


class DatasetTrigger(_Strict):
    kind: Literal["dataset"]
    dataset_name: DatasetName = Field(description="A run starts when a dataset with exactly this name is uploaded.")


# What a new trigger can be. Its `kind` says which of the three it is.
NewTrigger = ScheduleTrigger | WebhookTrigger | DatasetTrigger


class ChangeTriggerRequest(_Strict):
    """What is left out stays as it is. A field that belongs to another kind of trigger is refused."""

    enabled: bool | None = Field(default=None, description="Switching it on again starts the count of failures anew.")
    schedule: Schedule | None = None
    dataset_name: DatasetName | None = None
    require_signature: bool | None = None


class TriggerOut(BaseModel):
    id: uuid.UUID
    workflow_id: uuid.UUID
    kind: Literal["schedule", "webhook", "dataset"]
    enabled: bool
    created_at: datetime
    note: str | None = Field(description="The last time that was skipped, or why the trigger was switched off.")
    schedule: Schedule | None
    schedule_text: str | None = Field(description="The schedule in words: 'every Monday at 09:00 (Europe/Rome)'.")
    next_at: datetime | None = Field(description="When the schedule is due next.")
    dataset_name: str | None
    require_signature: bool | None
    address_hint: str | None = Field(description="The last 4 characters of the address of the webhook.")
    last_run: LastRun | None = Field(description="The newest run that this trigger has started.")
    schedules_exact: bool = Field(
        description="Whether this server is awake at every minute. If not, a schedule that falls into its sleep "
        "runs when the server wakes up."
    )


class TriggerList(BaseModel):
    items: list[TriggerOut]


class TriggerCreated(TriggerOut):
    """A trigger with the two secrets of a webhook. No later answer contains them again."""

    address: str | None = Field(default=None, description="The path that requests go to. It ends in the token.")
    signing_secret: str | None = Field(
        default=None, description="The key of the signature. Empty when the server cannot store one."
    )


class HookAnswer(BaseModel):
    status: Literal["accepted", "duplicate"] = Field(description="`duplicate`: this request has started a run before.")
    run_id: uuid.UUID | None = None
