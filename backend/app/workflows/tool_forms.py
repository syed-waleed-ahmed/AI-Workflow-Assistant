"""What the builder has to ask for each tool of a compute step.

The argument schemas of `app.agents.toolkit` are written for the model: they say which values are
valid, not what a field is called on a page or that a text is really the name of a column. This adds
that, and nothing else: names, limits, choices and defaults are read from the schemas, and
`parse_call` stays the only judge of the arguments.
"""

from __future__ import annotations

from functools import lru_cache
from typing import Any, Literal, NamedTuple

from pydantic import BaseModel, JsonValue

from app.agents.toolkit import TOOLS

FieldKind = Literal[
    "column", "columns", "metrics", "filters", "calculations", "choice", "number", "date", "text", "switch"
]


class ToolField(BaseModel):
    name: str
    label: str
    kind: FieldKind
    required: bool
    help: str
    options: list[str]
    default: JsonValue


class ToolForm(BaseModel):
    name: str
    title: str
    description: str
    fields: list[ToolField]


class _Text(NamedTuple):
    label: str
    kind: FieldKind | None = None  # None: read from the schema
    help: str = ""


_TITLES = {
    "aggregate": ("Totals and rankings", "Sum, average or count, overall or per group, with each group's share."),
    "time_series": ("Development over time", "One value per day, week, month, quarter or year, with the change."),
    "compare_periods": ("Compare two periods", "The change of a value from one date range to another."),
    "time_anomalies": ("Unusual periods", "Days, weeks or months with a value far above or below the usual."),
    "pivot": ("Cross table", "One value for every combination of two columns."),
    "rate_metric": ("Rate or ratio", "One sum divided by another, or the share of rows with a certain value."),
    "segment": ("Value tiers", "Rows or customers split into tiers, with each tier's share of the total."),
    "column_statistics": ("Summary statistics", "Average, median, spread, smallest and largest value of columns."),
    "value_counts": ("Count each value", "How often each value of a column occurs."),
    "distribution": ("Distribution", "How the numbers of a column are spread, as a histogram."),
    "correlation": ("Correlation", "How strongly number columns move together."),
    "scatter": ("Relation of two columns", "Two number columns against each other, with a fitted line."),
    "compare_groups": ("Compare two groups", "Whether the average of two groups really differs (Welch t-test)."),
    "outliers": ("Outliers", "Rows with an unusually low or high number."),
    "data_quality": ("Data quality", "Missing values, repeated rows, and columns that are empty or always the same."),
    "filter_rows": ("Pick rows", "Single rows that meet your conditions, for example the ten largest."),
}

_FIELDS = {
    "agg": _Text("Calculation"),
    "bins": _Text("Number of bars", help="Empty: chosen from the data."),
    "column": _Text("Column", "column"),
    "columns": _Text("Columns", "columns"),
    "complete_periods_only": _Text(
        "Leave out unfinished periods",
        help="A first or last period that the data covers only in part. Its value is low because it is short.",
    ),
    "date_column": _Text("Date column", "column"),
    "denominator_column": _Text("Divide by", "column", "Empty: the share of rows with the value below."),
    "derived": _Text("Calculated columns", "calculations", "Added before the calculation."),
    "descending": _Text("Largest first"),
    "entity_column": _Text("One entry per", "column", "Such as the customer. Empty: every row counts on its own."),
    "filters": _Text("Only rows where", "filters"),
    "forecast_periods": _Text("Periods to forecast", help="A straight line through the past values. 0: none."),
    "freq": _Text("Period", help="D: day, W: week, M: month, Q: quarter, Y: year."),
    "group_a": _Text("First group", help="Empty: the largest group."),
    "group_b": _Text("Second group", help="Empty: the second largest group."),
    "group_by": _Text("Per", "columns", "Empty: one overall result."),
    "group_column": _Text("Column with the groups", "column"),
    "limit": _Text("Number of rows"),
    "method": _Text("Method"),
    "metrics": _Text("Calculate", "metrics"),
    "numerator_column": _Text("Column", "column", "The part, or the column with the value below."),
    "period_a_end": _Text("Earlier period, last day", "date"),
    "period_a_start": _Text("Earlier period, first day", "date"),
    "period_b_end": _Text("Later period, last day", "date"),
    "period_b_start": _Text("Later period, first day", "date"),
    "rolling_window": _Text("Average over the last periods", help="Empty: no rolling average."),
    "rows": _Text("Rows", "column"),
    "segments": _Text("Number of tiers"),
    "sort_by": _Text("Sort by", help="The name of a column of the result, such as sum_sales."),
    "success_value": _Text("Value to count", help="Such as won, to get the share of rows that say won."),
    "threshold": _Text("Sensitivity", help="Lower finds more. 3.5 is the usual value."),
    "top_n": _Text("At most", help="The number of groups or values to show."),
    "value": _Text("Value", "column"),
    "value_column": _Text("Value", "column"),
    "x_column": _Text("Horizontal", "column"),
    "y_column": _Text("Vertical", "column"),
}
# The same name means one column in some tools and several in others.
_EXCEPTIONS = {
    ("pivot", "columns"): _Text("Columns", "column"),
    ("time_series", "group_by"): _Text("Per", "column", "One line per value of this column."),
    ("compare_periods", "group_by"): _Text("Per", "column", "Empty: one overall result."),
    ("correlation", "columns"): _Text("Columns", "columns", "Empty: all number columns."),
    ("filter_rows", "columns"): _Text("Columns to show", "columns", "Empty: all."),
    ("filter_rows", "sort_by"): _Text("Sort by", "column"),
}


def _shape(schema: dict[str, Any], definitions: dict[str, Any]) -> dict[str, Any]:
    """The part of a field's schema that says what a value looks like, without "or nothing"."""
    options = [item for item in schema.get("anyOf", []) if item != {"type": "null"}]
    found = options[0] if len(options) == 1 else schema
    reference = found.get("$ref")
    return definitions[reference.rsplit("/", 1)[-1]] if reference else found


def _kind(shape: dict[str, Any]) -> FieldKind:
    if "enum" in shape:
        return "choice"
    kinds: dict[str, FieldKind] = {"boolean": "switch", "integer": "number", "number": "number"}
    return kinds.get(shape.get("type", ""), "text")


def _form(tool: str) -> ToolForm:
    schema = TOOLS[tool].args_schema.model_json_schema()
    required = schema.get("required", [])
    fields = []
    for name, field in schema.get("properties", {}).items():
        text = _EXCEPTIONS.get((tool, name)) or _FIELDS[name]
        shape = _shape(field, schema.get("$defs", {}))
        fields.append(
            ToolField(
                name=name,
                label=text.label,
                kind=text.kind or _kind(shape),
                required=name in required,
                help=text.help,
                options=shape.get("enum", []),
                default=field.get("default"),
            )
        )
    title, description = _TITLES[tool]
    return ToolForm(name=tool, title=title, description=description, fields=fields)


@lru_cache
def tool_forms() -> tuple[ToolForm, ...]:
    return tuple(_form(tool) for tool in TOOLS)
