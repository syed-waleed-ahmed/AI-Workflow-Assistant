"""Workflows to start from.

Each one is a whole definition that runs on the sample sales, which the Datasets page loads with one
click. A person then changes the dataset, the columns and the texts to their own. Where a message is
sent, the connection is left open on purpose: a template cannot know where a message should go, and
the builder asks for the connection before the workflow can be published.

A template is checked like any other definition, and the tests run every one on the sample file.
"""

from __future__ import annotations

from functools import lru_cache
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from app.workflows.definition import WorkflowDefinition
from app.workflows.validation import ValidationResult, validate

# The name that an upload of `sample_sales.csv` gets. A step takes the newest dataset with this name.
SAMPLE_DATASET = "sample_sales"


class Template(BaseModel):
    model_config = ConfigDict(frozen=True)

    id: str
    name: str
    description: str
    definition: WorkflowDefinition
    problems: ValidationResult = Field(description="What is left to set before it can be published.")


def _step(kind: str, step_id: str, title: str, *needs: str, **config: Any) -> dict[str, Any]:
    """A step as JSON. A need is written as `"other"`, or as `"other:yes"` after a condition."""
    parts = [need.partition(":") for need in needs]
    return {
        "id": step_id,
        "name": title,
        "type": kind,
        "needs": [{"step": other, "branch": branch or None} for other, _, branch in parts],
        "config": config,
    }


def _sales() -> dict[str, Any]:
    return _step("get_data", "sales", "Sales", source="newest_dataset", name=SAMPLE_DATASET)


def _slack(step_id: str, title: str, *needs: str, message: str) -> dict[str, Any]:
    return _step("deliver", step_id, title, *needs, channel="slack", connection_id=None, message=message)


_REVENUE = {"column": "revenue", "agg": "sum"}

_TEMPLATES: tuple[dict[str, Any], ...] = (
    {
        "id": "revenue_drop_alert",
        "name": "Alert when monthly revenue drops",
        "description": (
            "Adds up revenue per month and compares the last whole month with the one before. "
            "When it fell by more than 10%, a person approves the alert before it is sent."
        ),
        "steps": [
            _sales(),
            _step(
                "compute",
                "by_month",
                "Revenue per month",
                "sales",
                input="sales",
                tool="time_series",
                # A month that is not over would look like a drop on every day but its last.
                args={
                    "date_column": "order_date",
                    "value_column": "revenue",
                    "freq": "M",
                    "complete_periods_only": True,
                },
            ),
            _step(
                "condition",
                "big_drop",
                "Fell by more than 10%?",
                "by_month",
                check="value",
                path="by_month.table[last].change_pct",
                operator="lt",
                value=-10,
            ),
            _step(
                "approval",
                "approve",
                "Approve the alert",
                "big_drop:yes",
                message=(
                    "Revenue in {{ by_month.values.last_period }} was {{ by_month.values.last_value }}, "
                    "a change of {{ by_month.table[last].change_pct }}% against the month before. Send the alert?"
                ),
            ),
            _slack(
                "alert",
                "Send the alert",
                "approve",
                message=(
                    "Revenue alert: {{ by_month.values.last_period }} closed at {{ by_month.values.last_value }}, "
                    "a change of {{ by_month.table[last].change_pct }}% against the month before. "
                    "Approved by {{ approve.values.decided_by }}."
                ),
            ),
        ],
    },
    {
        "id": "checked_report",
        "name": "Send a report only when its figures are checked",
        "description": (
            "The AI analyst answers a question about the data. Its summary goes out by itself only when every "
            "figure in the report agrees with the computed results. Otherwise a person reads the report first."
        ),
        "steps": [
            _sales(),
            _step(
                "analyse",
                "report",
                "Write the report",
                "sales",
                input="sales",
                question="How did revenue develop per month, and which regions and products drove the change?",
            ),
            _step(
                "condition", "all_checked", "Every figure checked?", "report", check="figures_checked", step="report"
            ),
            _step(
                "approval",
                "review",
                "Read the report first",
                "all_checked:no",
                message=(
                    "Not every figure of the report '{{ report.values.title }}' is confirmed. "
                    "Checked: {{ report.values.figures_checked }}. "
                    "Could not be checked: {{ report.values.figures_not_checked }}. "
                    "Do not agree with the computed results: {{ report.values.figures_mismatch }}. "
                    "Open the analysis of this run, then decide whether its summary is sent."
                ),
            ),
            _slack(
                "send",
                "Send the summary",
                "all_checked:yes",
                "review",
                message="{{ report.values.title }}: {{ report.values.summary }}",
            ),
        ],
    },
    {
        "id": "quality_gate",
        "name": "Check new data before it is used",
        "description": (
            "Counts the rows with a missing value. Clean data goes straight on to the totals per region. "
            "Otherwise a person decides whether it is used. It sends nothing, so it needs no connection."
        ),
        "steps": [
            _sales(),
            _step("compute", "quality", "Check the data", "sales", input="sales", tool="data_quality", args={}),
            _step(
                "condition",
                "has_gaps",
                "Rows with a missing value?",
                "quality",
                check="value",
                path="quality.values.rows_with_missing",
                operator="gt",
                value=0,
            ),
            _step(
                "approval",
                "decide",
                "Use it anyway?",
                "has_gaps:yes",
                message=(
                    "Rows with a missing value: {{ quality.values.rows_with_missing }} of {{ quality.values.rows }} "
                    "({{ quality.values.rows_with_missing_pct }}%). Repeated rows: "
                    "{{ quality.values.duplicate_rows }}. Use the data anyway?"
                ),
            ),
            _step(
                "compute",
                "by_region",
                "Revenue per region",
                "has_gaps:no",
                "decide",
                input="sales",
                tool="aggregate",
                args={"metrics": [_REVENUE], "group_by": ["region"]},
            ),
        ],
    },
    {
        "id": "totals_per_group",
        "name": "Send the totals per region",
        "description": (
            "Adds up revenue per region and sends the largest region with its share of the total. "
            "With a schedule as its trigger, the message comes every week or month."
        ),
        "steps": [
            _sales(),
            _step(
                "compute",
                "by_region",
                "Revenue per region",
                "sales",
                input="sales",
                tool="aggregate",
                args={"metrics": [_REVENUE], "group_by": ["region"]},
            ),
            _slack(
                "send",
                "Send the totals",
                "by_region",
                message=(
                    "Revenue per region, from {{ by_region.values.rows }} rows: "
                    "{{ by_region.table[first].region }} leads with {{ by_region.table[first].sum_revenue }}, "
                    "{{ by_region.table[first].share_pct_revenue }}% of the total. "
                    "Regions: {{ by_region.values.groups }}."
                ),
            ),
        ],
    },
    {
        "id": "rule_check",
        "name": "Find the orders that break a rule",
        "description": (
            "Keeps the orders with a discount of 20% or more and says how many there are. "
            "When there is none, nothing is sent. The rule is a filter that you change to your own."
        ),
        "steps": [
            _sales(),
            _step(
                "transform",
                "high_discounts",
                "Discount of 20% or more",
                "sales",
                input="sales",
                operations=[
                    {"op": "filter", "filters": [{"column": "discount_pct", "op": "gte", "value": 20}]},
                    {
                        "op": "select",
                        "columns": ["order_id", "order_date", "region", "product", "discount_pct", "revenue"],
                    },
                ],
            ),
            _step(
                "condition",
                "any_found",
                "Any such order?",
                "high_discounts",
                check="value",
                path="high_discounts.values.rows",
                operator="gt",
                value=0,
            ),
            _slack(
                "tell",
                "Send the count",
                "any_found:yes",
                message=(
                    "Orders with a discount of 20% or more: {{ high_discounts.values.rows }} of "
                    "{{ sales.values.rows }}. The first one in the file is "
                    "{{ high_discounts.table[first].order_id }}: {{ high_discounts.table[first].product }} at "
                    "{{ high_discounts.table[first].discount_pct }}%."
                ),
            ),
        ],
    },
    {
        "id": "unusual_weeks",
        "name": "Look for unusual weeks in new data",
        "description": (
            "Looks for weeks whose revenue is far above or below the usual level, and names the one that stands "
            "out most. It reads the whole file each time, so a week that stood out before is named again."
        ),
        "steps": [
            _sales(),
            _step(
                "compute",
                "weeks",
                "Unusual weeks",
                "sales",
                input="sales",
                tool="time_anomalies",
                args={"date_column": "order_date", "value_column": "revenue", "freq": "W"},
            ),
            _step(
                "condition",
                "any_found",
                "Any unusual week?",
                "weeks",
                check="value",
                path="weeks.values.anomalies",
                operator="gt",
                value=0,
            ),
            _slack(
                "tell",
                "Name the week",
                "any_found:yes",
                message=(
                    "Unusual weeks: {{ weeks.values.anomalies }} of {{ weeks.values.periods }}. The one that stands "
                    "out most starts on {{ weeks.table[first].period }}: revenue of "
                    "{{ weeks.table[first].sum_revenue }}, a deviation of {{ weeks.table[first].deviation_pct }}% "
                    "from the usual {{ weeks.table[first].typical_value }}."
                ),
            ),
        ],
    },
)


@lru_cache
def templates() -> tuple[Template, ...]:
    found = []
    for item in _TEMPLATES:
        definition = WorkflowDefinition.model_validate({"steps": item["steps"]})
        found.append(
            Template(
                id=item["id"],
                name=item["name"],
                description=item["description"],
                definition=definition,
                problems=validate(definition),
            )
        )
    return tuple(found)
