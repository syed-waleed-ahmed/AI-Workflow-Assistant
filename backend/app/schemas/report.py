"""Structured report schemas.

`ReportDraft` is what the model writes: prose plus references to evidence ids. `ReportContent`
is what is stored and served: the draft combined with material the server attaches itself —
dataset facts from the profile, the values of the key metrics, charts and tables from tool
results, and the verification outcome. The model never supplies chart, table or key metric values.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.tools.types import Chart, Scalar, Table

Level = Literal["high", "medium", "low"]


class _Strict(BaseModel):
    # Groq's strict JSON-schema mode needs every object closed and every field required.
    model_config = ConfigDict(extra="forbid")


class MetricReference(_Strict):
    """A key metric as the model writes it: where the value stands, not the value."""

    label: str = Field(description="Short name with its group and period, e.g. 'Total revenue, Europe'.")
    evidence_id: str = Field(description="Id of the tool result, or 'dataset' for the dataset description.")
    field: str = Field(description="Name of the value or of the table column, exactly as shown.")
    row: str = Field(description="Label of the table row, e.g. 'Europe'. Empty when there is only one.")
    context: str = Field(description="One short clause of context, or an empty string.")


class Finding(_Strict):
    title: str
    detail: str = Field(description="2-4 sentences. Every number must come from the cited evidence.")
    significance: Level
    evidence_ids: list[str]


class Anomaly(_Strict):
    title: str
    detail: str
    evidence_ids: list[str]


class Recommendation(_Strict):
    action: str
    rationale: str = Field(description="Why, tied to a finding. Do not introduce new statistics here.")
    priority: Level


class ReportDraft(_Strict):
    title: str
    executive_summary: str = Field(description="3-5 sentences answering the user's question directly.")
    key_metrics: list[MetricReference]
    findings: list[Finding]
    anomalies: list[Anomaly]
    data_quality: list[str] = Field(description="Data-quality observations that affect the conclusions.")
    chart_evidence_ids: list[str] = Field(description="Ids of the evidence charts worth showing, most useful first.")
    recommendations: list[Recommendation]
    limitations: list[str] = Field(description="What the data cannot support, e.g. small samples or missing fields.")


CheckResult = Literal["checked", "not_checked", "mismatch"]


class KeyMetric(BaseModel):
    label: str
    value: str
    context: str
    evidence_ids: list[str]
    check: CheckResult | None = Field(default=None, description="Absent in reports written before version 1.3.")
    check_reason: str | None = Field(default=None, description="Why the label does not fit the value, or may not.")


class EvidenceRecord(BaseModel):
    """One executed tool call: the provenance for the numbers in a report."""

    id: str
    tool: str
    label: str
    arguments: dict[str, Any]
    ok: bool
    summary: str
    scalars: dict[str, Scalar] = Field(default_factory=dict)
    table: Table | None = None
    notes: list[str] = Field(default_factory=list)


class Visualization(BaseModel):
    evidence_id: str
    chart: Chart


class DatasetOverview(BaseModel):
    name: str
    rows: int
    columns: int
    column_kinds: dict[str, int]
    quality_score: int
    missing_cells_pct: float
    duplicate_rows: int


class FigureCheck(BaseModel):
    """What came of comparing one stated figure with the results."""

    text: str = Field(description="The figure as written.")
    place: str = Field(description="Where it stands, such as 'findings[0].detail'.")
    result: CheckResult
    evidence_id: str | None = Field(default=None, description="The result it agrees with, or 'dataset'.")
    reason: str | None = Field(default=None, description="Why it was not checked or does not agree.")


class Verification(BaseModel):
    status: Literal["verified", "partially_verified"] = Field(
        description="`verified` when no figure contradicts the results it cites."
    )
    numbers_checked: int = Field(description="Figures that were compared, including those that do not agree.")
    unverified_numbers: list[str] = Field(default_factory=list, description="Figures that do not agree.")
    figures: list[FigureCheck] = Field(
        default_factory=list, description="Every figure. Empty in reports written before version 1.3."
    )
    notes: list[str] = Field(default_factory=list)


class ReportSetup(BaseModel):
    """The set-up an analysis ran with, kept in the report so that it says what the analyst was told."""

    name: str
    instructions: str = ""
    tools: list[str] | None = None  # None: every tool
    max_rounds: int | None = None  # None: the limit of the server
    max_tool_calls: int | None = None


class ReportContent(BaseModel):
    title: str
    question: str
    executive_summary: str
    dataset_overview: DatasetOverview
    key_metrics: list[KeyMetric]
    findings: list[Finding]
    anomalies: list[Anomaly]
    data_quality: list[str]
    visualizations: list[Visualization]
    recommendations: list[Recommendation]
    limitations: list[str]
    plan: list[str]
    methodology: list[EvidenceRecord]
    verification: Verification
    model: str
    generated_at: datetime
    setup: ReportSetup | None = None


class ReportSummary(BaseModel):
    id: str
    analysis_id: str
    turn: int
    title: str
    dataset_name: str
    question: str
    executive_summary: str
    created_at: datetime


class ReportOut(ReportSummary):
    content: ReportContent


class ReportList(BaseModel):
    items: list[ReportSummary]
    total: int
