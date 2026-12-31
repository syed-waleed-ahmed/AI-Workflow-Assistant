"""The definition of a workflow: its steps, their settings and what each step waits for.

It is stored as JSON and written by people and by the builder, so its shape is strict: unknown
fields are refused and every list and text has a limit. A draft may be unfinished, though. What a
draft can still lack (a dataset that is not chosen, an empty message) has a default here, and
`validation` names it before the workflow is published.
"""

from __future__ import annotations

import math
import uuid
from typing import Annotated, Any, Literal, Self

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, JsonValue, StringConstraints, model_validator

from app.tools.aggregation import MAX_GROUP_COLUMNS, MAX_METRICS, Metric
from app.tools.filtering import MAX_FILTERS, Filter
from app.utils.plain_text import without_control_characters

MAX_STEPS = 50
# Validation looks at every combination of outcomes, which doubles with each condition.
MAX_CONDITIONS = 10
MAX_OPERATIONS = 20
MAX_DEFINITION_CHARS = 200_000
MAX_DEPTH = 20
# Integers above this lose digits as soon as a browser or a comparison reads them as a float.
MAX_INTEGER = 2**53

STEP_ID = r"[a-z][a-z0-9_]{0,39}"

Branch = Literal["yes", "no"]
ConnectionKind = Literal["http", "postgresql", "slack", "webhook", "email"]
StepType = Literal["get_data", "transform", "compute", "analyse", "condition", "approval", "deliver"]
# Ids stand in value paths, so a letter comes first and there is no character that a path uses.
StepId = Annotated[str, StringConstraints(pattern=f"^{STEP_ID}$")]
ColumnName = Annotated[str, StringConstraints(min_length=1, max_length=200)]


def _one_line(value: Any) -> Any:
    return " ".join(value.split()) if isinstance(value, str) else value


Name = Annotated[str, BeforeValidator(_one_line), StringConstraints(min_length=1, max_length=80)]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


# ---------------------------------------------------------------- get data


class SavedDataset(_Strict):
    source: Literal["dataset"]
    dataset_id: uuid.UUID | None = None


class NewestDataset(_Strict):
    """The dataset with this name that was uploaded last, looked up at every run."""

    source: Literal["newest_dataset"]
    name: str = Field(default="", max_length=200)


class UrlData(_Strict):
    """A CSV or Excel file on the web. Sign-in details belong in the connection, never in the address."""

    source: Literal["url"]
    url: str = Field(default="", max_length=2000)
    connection_id: uuid.UUID | None = None
    sheet: str = Field(default="", max_length=200, description="Needed for a workbook with several sheets.")


class PostgresData(_Strict):
    source: Literal["postgresql"]
    connection_id: uuid.UUID | None = None
    sql: str = Field(default="", max_length=10_000)


GetDataConfig = Annotated[SavedDataset | NewestDataset | UrlData | PostgresData, Field(discriminator="source")]


# ---------------------------------------------------------------- transform


class FilterCondition(Filter):
    model_config = ConfigDict(extra="forbid")


class GroupMetric(Metric):
    model_config = ConfigDict(extra="forbid")


class FilterRows(_Strict):
    """Keep the rows that meet every condition."""

    op: Literal["filter"]
    filters: list[FilterCondition] = Field(default_factory=list, max_length=MAX_FILTERS)


class CalculateColumn(_Strict):
    op: Literal["calculate"]
    name: str = Field(default="", max_length=60)
    expression: str = Field(default="", max_length=1000)


class SelectColumns(_Strict):
    """Keep these columns, in this order."""

    op: Literal["select"]
    columns: list[ColumnName] = Field(default_factory=list, max_length=200)


class GroupRows(_Strict):
    """One row per group. An overall figure without groups is a compute step."""

    op: Literal["aggregate"]
    group_by: list[ColumnName] = Field(default_factory=list, max_length=MAX_GROUP_COLUMNS)
    metrics: list[GroupMetric] = Field(default_factory=list, max_length=MAX_METRICS)


Operation = Annotated[FilterRows | CalculateColumn | SelectColumns | GroupRows, Field(discriminator="op")]


class TransformConfig(_Strict):
    input: StepId | None = None
    operations: list[Operation] = Field(default_factory=list, max_length=MAX_OPERATIONS)


# ---------------------------------------------------------------- compute and analyse


class ComputeConfig(_Strict):
    """One of the tools of `app.agents.toolkit`, which checks the arguments."""

    input: StepId | None = None
    tool: str = Field(default="", max_length=60)
    args: dict[str, JsonValue] = Field(default_factory=dict)


class AnalyseConfig(_Strict):
    input: StepId | None = None
    question: str = Field(default="", max_length=2000)
    setup_id: uuid.UUID | None = None  # a saved set-up of the analyst; none: its defaults


# ---------------------------------------------------------------- condition


ComparisonOperator = Literal["eq", "ne", "gt", "gte", "lt", "lte", "is_empty"]


class CompareValue(_Strict):
    """Compare a value of an earlier step with a constant. The operators are those of a filter."""

    check: Literal["value"]
    path: str = Field(default="", max_length=300)
    operator: ComparisonOperator = "eq"
    value: str | float | int | bool | None = None


class FiguresChecked(_Strict):
    """Whether every figure in the report of an analyse step agrees with the computed results."""

    check: Literal["figures_checked"]
    step: StepId | None = None


ConditionConfig = Annotated[CompareValue | FiguresChecked, Field(discriminator="check")]


# ---------------------------------------------------------------- approval and deliver


class ApprovalConfig(_Strict):
    message: str = Field(default="", max_length=4000)


class _Delivery(_Strict):
    """Where it goes (channel, address, recipients) is part of the connection, so no text can change it."""

    connection_id: uuid.UUID | None = None
    message: str = Field(default="", max_length=4000)


class SlackDelivery(_Delivery):
    channel: Literal["slack"]


class WebhookDelivery(_Delivery):
    channel: Literal["webhook"]


class EmailDelivery(_Delivery):
    channel: Literal["email"]
    # One line: a line break in a subject could add a header to the email.
    subject: Annotated[str, BeforeValidator(_one_line)] = Field(
        default="", max_length=200, description="Empty: the name of the step."
    )


DeliverConfig = Annotated[SlackDelivery | WebhookDelivery | EmailDelivery, Field(discriminator="channel")]


# ---------------------------------------------------------------- steps


class Need(_Strict):
    """A step to wait for. After a condition, `branch` says on which outcome this step follows."""

    step: StepId
    branch: Branch | None = None


class _Step(_Strict):
    id: StepId
    name: Name
    needs: list[Need] = Field(default_factory=list, max_length=MAX_STEPS)


class GetDataStep(_Step):
    type: Literal["get_data"]
    config: GetDataConfig


class TransformStep(_Step):
    type: Literal["transform"]
    config: TransformConfig


class ComputeStep(_Step):
    type: Literal["compute"]
    config: ComputeConfig


class AnalyseStep(_Step):
    type: Literal["analyse"]
    config: AnalyseConfig


class ConditionStep(_Step):
    type: Literal["condition"]
    config: ConditionConfig


class ApprovalStep(_Step):
    type: Literal["approval"]
    config: ApprovalConfig


class DeliverStep(_Step):
    type: Literal["deliver"]
    config: DeliverConfig


Step = Annotated[
    GetDataStep | TransformStep | ComputeStep | AnalyseStep | ConditionStep | ApprovalStep | DeliverStep,
    Field(discriminator="type"),
]


def _storable(value: Any, depth: int = 0) -> Any:
    """The same JSON without characters and numbers that the database or the browser cannot hold."""
    if depth > MAX_DEPTH:
        raise ValueError("The definition is nested too deeply.")
    if isinstance(value, str):
        return without_control_characters(value)
    if isinstance(value, dict):
        return {_storable(key, depth + 1): _storable(item, depth + 1) for key, item in value.items()}
    if isinstance(value, list):
        return [_storable(item, depth + 1) for item in value]
    if isinstance(value, float) and not math.isfinite(value):
        raise ValueError("Numbers must be finite.")
    # Also for a float: PostgreSQL gives 1e16 back as the whole number 10000000000000000.
    if isinstance(value, int | float) and abs(value) > MAX_INTEGER:
        raise ValueError(f"Numbers must not be larger than {MAX_INTEGER}.")
    return value


class WorkflowDefinition(_Strict):
    # Raised when the shape changes; a stored definition with another number is converted first.
    format: Literal[1] = 1
    steps: list[Step] = Field(default_factory=list, max_length=MAX_STEPS)

    @model_validator(mode="before")
    @classmethod
    def _clean(cls, data: Any) -> Any:
        return _storable(data)

    @model_validator(mode="after")
    def _within_limits(self) -> Self:
        if sum(step.type == "condition" for step in self.steps) > MAX_CONDITIONS:
            raise ValueError(f"A workflow can have at most {MAX_CONDITIONS} conditions.")
        if len(self.model_dump_json()) > MAX_DEFINITION_CHARS:
            raise ValueError("The workflow is too large. Shorten its texts and lists.")
        return self


def input_of(step: Step) -> str | None:
    """The step whose table this step works on."""
    return step.config.input if isinstance(step, TransformStep | ComputeStep | AnalyseStep) else None
