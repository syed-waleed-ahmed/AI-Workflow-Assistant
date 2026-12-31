"""What an account did in a stretch of days, counted from the rows that are stored."""

from __future__ import annotations

import uuid
from datetime import date

from pydantic import BaseModel, Field


class AnalysesUsed(BaseModel):
    """Analysis turns that ended in the period, whether a person or a workflow started them."""

    total: int
    completed: int
    failed: int
    cancelled: int
    tool_calls: int
    median_duration_ms: int | None = Field(description="Of the completed turns; null without one.")


class ModelUsed(BaseModel):
    """Requests to one AI model."""

    model: str
    calls: int
    failed: int
    prompt_tokens: int = Field(description="All tokens sent, the cached ones included.")
    cached_tokens: int
    completion_tokens: int
    median_duration_ms: int | None = Field(description="Of the requests that were answered; null without one.")


class RunsUsed(BaseModel):
    """Workflow runs started in the period that are still stored."""

    total: int
    succeeded: int
    failed: int
    cancelled: int
    in_progress: int
    by_trigger: dict[str, int] = Field(description="Runs by what started them: manual, schedule, webhook or dataset.")
    complete: bool = Field(
        description="False when the account has reached the number of runs that are kept, so that older runs "
        "of the period may have been deleted."
    )
    runs_kept: int


class StepsUsed(BaseModel):
    """Steps of one kind that succeeded or failed in the runs of the period."""

    type: str
    ended: int
    failed: int
    further_attempts: int = Field(description="Attempts after the first one, over all these steps.")
    median_duration_ms: int | None = Field(description="From start to end, the time a step waited included.")


class WorkflowUsed(BaseModel):
    workflow_id: uuid.UUID
    name: str = Field(description="As it was at the newest run of the period.")
    runs: int
    succeeded: int
    failed: int
    cancelled: int
    in_progress: int
    median_duration_ms: int | None = Field(description="Of the runs that succeeded, from start to end.")


class DayUsed(BaseModel):
    """One day in UTC. A day without activity is listed with zeros."""

    day: date
    analyses: int
    analyses_failed: int
    runs: int
    runs_failed: int
    model_calls: int
    model_calls_failed: int
    prompt_tokens: int
    cached_tokens: int
    completion_tokens: int


class CostEstimate(BaseModel):
    """Tokens times the prices that the operator configured. Not a bill."""

    amount: float
    input_per_million: float
    cached_input_per_million: float
    output_per_million: float


class UsageHistoryOut(BaseModel):
    days: int
    first_day: date
    last_day: date
    analyses: AnalysesUsed
    models: list[ModelUsed]
    runs: RunsUsed | None = Field(description="Null while this server has no workflows.")
    steps: list[StepsUsed]
    workflows: list[WorkflowUsed]
    daily: list[DayUsed]
    cost: CostEstimate | None = Field(description="Null unless the operator configured the prices of the model.")
