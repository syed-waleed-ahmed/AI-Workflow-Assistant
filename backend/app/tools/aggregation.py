"""Group-by aggregation, pivots, rate metrics and segmentation — the business-analytics core."""

from __future__ import annotations

from typing import Literal, NamedTuple

import pandas as pd
from pydantic import BaseModel, Field

from app.tools.filtering import Derived, Filter, apply_filters, describe_filters, prepare
from app.tools.types import Chart, ChartSeries, Scalar, Table, ToolInputError, ToolResult
from app.utils.dataframe_utils import (
    clean_number,
    frame_to_table,
    free_name,
    pct,
    require_columns,
    require_numeric,
    to_scalar,
)

Agg = Literal["sum", "mean", "median", "min", "max", "count", "nunique", "std"]
NUMERIC_ONLY_AGGS = {"sum", "mean", "median", "std"}
# Any column has these; the others need a number wherever the result is drawn or compared.
COUNT_AGGS = {"count", "nunique"}
MAX_GROUP_COLUMNS = 3
MAX_METRICS = 6


class Metric(BaseModel):
    column: str
    agg: Agg = Field(description="sum, mean, median, min, max, count (non-null), nunique or std.")


def _metric_name(metric: Metric) -> str:
    return f"{metric.agg}_{metric.column}"


def _group_label(frame: pd.DataFrame, group_by: list[str]) -> pd.Series:
    labels = frame[group_by[0]].map(lambda value: str(to_scalar(value)))
    for column in group_by[1:]:
        labels = labels + " / " + frame[column].map(lambda value: str(to_scalar(value)))
    return labels


def _metric_columns(data: pd.DataFrame, metrics: list[Metric], group_by: list[str]) -> list[str]:
    """The name of each metric's column in the result. Raises when the data cannot be aggregated this way."""
    if not metrics:
        raise ToolInputError("Provide at least one metric, e.g. {'column': 'sales', 'agg': 'sum'}.")
    if len(metrics) > MAX_METRICS:
        raise ToolInputError(f"At most {MAX_METRICS} metrics per call.")
    if len(group_by) > MAX_GROUP_COLUMNS:
        raise ToolInputError(f"At most {MAX_GROUP_COLUMNS} group-by columns per call.")
    if len(set(group_by)) != len(group_by):
        raise ToolInputError("Each group-by column may appear only once.")
    require_columns(data, group_by + [metric.column for metric in metrics])
    for metric in metrics:
        if metric.agg in NUMERIC_ONLY_AGGS:
            require_numeric(data, metric.column)
    if len({_metric_name(metric) for metric in metrics}) != len(metrics):
        raise ToolInputError("Each metric (column + aggregation) may appear only once.")
    return [free_name(_metric_name(metric), group_by) for metric in metrics]


def group_rows(data: pd.DataFrame, metrics: list[Metric], group_by: list[str]) -> pd.DataFrame:
    """Every group with its number of rows and its metrics, in the order of the groups."""
    names = _metric_columns(data, metrics, group_by)
    grouped = data.groupby(group_by, dropna=False, observed=True)
    result = grouped.agg(**{name: (metric.column, metric.agg) for name, metric in zip(names, metrics, strict=True)})
    result.insert(0, free_name("rows", group_by), grouped.size())
    return result.reset_index()


def aggregate(
    df: pd.DataFrame,
    metrics: list[Metric],
    group_by: list[str] | None = None,
    filters: list[Filter] | None = None,
    derived: list[Derived] | None = None,
    sort_by: str | None = None,
    descending: bool = True,
    top_n: int = 20,
) -> ToolResult:
    """Aggregate metrics, optionally per group, with each group's share of every summed total."""
    group_by = group_by or []
    top_n = max(1, min(top_n, 50))
    data = prepare(df, filters, derived)
    names = _metric_columns(data, metrics, group_by)
    if group_by and data.empty:
        raise ToolInputError(f"No rows match{describe_filters(filters)}, so there is nothing to group.")

    if not group_by:
        row = [to_scalar(data[metric.column].agg(metric.agg)) for metric in metrics]
        scalars = dict(zip(names, row, strict=True))
        scalars["rows"] = len(data)
        return ToolResult(
            summary=f"Overall metrics over {len(data)} rows{describe_filters(filters)}.",
            scalars=scalars,
            table=Table(columns=["rows", *names], rows=[[len(data), *row]], total_rows=1),
        )

    result = group_rows(data, metrics, group_by)
    for name, metric in zip(names, metrics, strict=True):
        if metric.agg == "sum":
            total = float(result[name].sum())
            if total:
                share = free_name(f"share_pct_{metric.column}", group_by)
                result[share] = (100.0 * result[name] / total).round(2)

    order = sort_by or names[0]
    if order not in result.columns:
        raise ToolInputError(f"Cannot sort by '{order}'. Sortable columns: {list(result.columns)}")
    result = result.sort_values(order, ascending=not descending, na_position="last")
    group_count = len(result)
    shown = result.head(top_n)

    notes: list[str] = []
    if group_count > len(shown):
        direction = "highest" if descending else "lowest"
        notes.append(f"Showing the {len(shown)} {direction} of {group_count} groups by {order}.")
    lead = shown.iloc[0]
    return ToolResult(
        summary=(
            f"{group_count} groups by {' / '.join(group_by)} over {len(data)} rows{describe_filters(filters)}. "
            f"Top by {order}: {_group_label(shown.head(1), group_by).iloc[0]} ({to_scalar(lead[order])})."
        ),
        scalars={"groups": group_count, "rows": len(data)},
        table=frame_to_table(shown, max_rows=top_n, total_rows=group_count),
        chart=_metric_chart(shown, dict(zip(names, metrics, strict=True)), group_by),
        notes=notes,
    )


def _metric_chart(shown: pd.DataFrame, metrics: dict[str, Metric], group_by: list[str]) -> Chart | None:
    """Bars per group for the first metric that is a number, and for others on a similar scale."""
    labels = {name: f"{metric.agg} of {metric.column}" for name, metric in metrics.items()}
    # The latest date or the first name of a group is a result, but nothing to draw.
    drawable = [name for name in labels if pd.api.types.is_numeric_dtype(shown[name])]
    if not drawable:
        return None
    # Metrics share one axis: a total in the millions next to an average in the hundreds would
    # flatten the smaller one to nothing.
    reference = float(shown[drawable[0]].abs().max() or 0)
    charted = [drawable[0]]
    for name in drawable[1:3]:
        peak = float(shown[name].abs().max() or 0)
        if reference and peak and 0.1 <= peak / reference <= 10:
            charted.append(name)
    title = ", ".join(labels[name] for name in charted)
    groups = " / ".join(group_by)
    return Chart(
        type="bar",
        title=f"{title[0].upper()}{title[1:]} by {groups}",
        x_key="group",
        x_label=groups,
        y_label=labels[charted[0]] if len(charted) == 1 else "",
        series=[ChartSeries(key=name, label=labels[name]) for name in charted],
        data=[
            {"group": group, **{name: to_scalar(record[name]) for name in charted}}
            for group, record in zip(_group_label(shown, group_by), shown.to_dict("records"), strict=True)
        ],
    )


def pivot(
    df: pd.DataFrame,
    rows: str,
    columns: str,
    value: str,
    agg: Agg = "sum",
    filters: list[Filter] | None = None,
) -> ToolResult:
    """Cross-tabulate one metric across two dimensions (e.g. sales by region and channel)."""
    data = apply_filters(df, filters)
    require_columns(data, [rows, columns, value])
    if rows == columns:
        raise ToolInputError("'rows' and 'columns' must be different columns.")
    if agg not in COUNT_AGGS:
        require_numeric(data, value)
    if data.empty:
        raise ToolInputError(f"No rows match{describe_filters(filters)}, so there is nothing to tabulate.")

    table = pd.pivot_table(data, index=rows, columns=columns, values=value, aggfunc=agg, observed=True)
    # Keep the largest row and column groups so the result stays readable.
    column_order = table.abs().sum(axis=0).sort_values(ascending=False).index[:8]
    row_order = table.abs().sum(axis=1).sort_values(ascending=False).index[:25]
    trimmed = table.loc[row_order, column_order]
    # The other column's values become column names; one of them may be the name of the first.
    series_keys: list[str] = []
    for column in trimmed.columns:
        series_keys.append(free_name(str(to_scalar(column)), [rows, *series_keys]))
    out = trimmed.set_axis(series_keys, axis=1)
    out.insert(0, rows, [str(to_scalar(item)) for item in trimmed.index])

    notes: list[str] = []
    if table.shape[1] > len(column_order) or table.shape[0] > len(row_order):
        notes.append(
            f"Showing {len(row_order)} of {table.shape[0]} '{rows}' groups and "
            f"{len(column_order)} of {table.shape[1]} '{columns}' groups (largest by total)."
        )
    return ToolResult(
        summary=f"{agg} of {value} by {rows} (rows) and {columns} (columns) over {len(data)} rows{describe_filters(filters)}.",
        scalars={"row_groups": int(table.shape[0]), "column_groups": int(table.shape[1])},
        table=frame_to_table(out, max_rows=25, total_rows=int(table.shape[0])),
        chart=Chart(
            type="bar",
            title=f"{agg} of {value} by {rows} and {columns}",
            x_key=rows,
            x_label=rows,
            y_label=f"{agg} of {value}",
            series=[ChartSeries(key=key, label=key) for key in series_keys],
            data=[{key: to_scalar(item) for key, item in record.items()} for record in out.to_dict("records")],
        ),
        notes=notes,
    )


class _RateKind(NamedTuple):
    """How a rate is calculated and presented."""

    key: str
    label: str
    unit: str
    factor: float
    digits: int

    def value(self, numerator: float, denominator: float) -> float | None:
        return round(self.factor * numerator / denominator, self.digits) if denominator else None


# A share of rows reads naturally as a percentage; a ratio of sums (average order value, revenue
# per unit) is reported as the plain ratio.
_SHARE = _RateKind(key="rate_pct", label="Rate (%)", unit="%", factor=100.0, digits=2)
_RATIO = _RateKind(key="ratio", label="Ratio", unit="", factor=1.0, digits=4)


def _successes(series: pd.Series, success_value: str | float | bool) -> pd.Series:
    """1 for every row of the column that equals the value, else 0."""
    hits: pd.Series
    if pd.api.types.is_numeric_dtype(series) or pd.api.types.is_bool_dtype(series):
        try:
            hits = series.astype("float64") == float(success_value)
        except (TypeError, ValueError) as exc:
            raise ToolInputError(f"'{success_value}' is not a valid value for numeric column '{series.name}'.") from exc
    else:
        hits = series.astype("string").str.strip().str.casefold() == str(success_value).strip().casefold()
    return hits.fillna(False).astype("float64")


def rate_metric(
    df: pd.DataFrame,
    numerator_column: str,
    denominator_column: str | None = None,
    success_value: str | float | int | bool | None = None,
    group_by: list[str] | None = None,
    filters: list[Filter] | None = None,
) -> ToolResult:
    """Ratio KPIs such as conversion rate, margin or average order value.

    Two modes:
    - ratio of sums: sum(numerator_column) / sum(denominator_column), e.g. orders / visits.
    - share of rows: share of rows where numerator_column == success_value, e.g. status == "won".
    """
    group_by = group_by or []
    if len(group_by) > MAX_GROUP_COLUMNS:
        raise ToolInputError(f"At most {MAX_GROUP_COLUMNS} group-by columns per call.")
    if (denominator_column is None) == (success_value is None):
        raise ToolInputError("Provide exactly one of 'denominator_column' or 'success_value'.")
    data = apply_filters(df, filters)
    require_columns(data, [numerator_column, *group_by])

    if denominator_column is not None:
        kind = _RATIO
        numerator = require_numeric(data, numerator_column).astype("float64")
        denominator = require_numeric(data, denominator_column).astype("float64")
        description = f"sum({numerator_column}) / sum({denominator_column})"
    else:
        assert success_value is not None
        kind = _SHARE
        numerator = _successes(data[numerator_column], success_value)
        denominator = data[numerator_column].notna().astype("float64")
        description = f"share of rows where {numerator_column} = {success_value}"

    overall = kind.value(float(numerator.sum()), float(denominator.sum()))
    if not group_by:
        return ToolResult(
            summary=f"{description} = {overall}{kind.unit} over {len(data)} rows{describe_filters(filters)}.",
            scalars={
                kind.key: overall,
                "numerator": clean_number(numerator.sum()),
                "denominator": clean_number(denominator.sum()),
            },
        )

    top, bottom, rate = (free_name(name, group_by) for name in ("numerator", "denominator", kind.key))
    work = data[group_by].assign(**{top: numerator, bottom: denominator})
    grouped = work.groupby(group_by, dropna=False, observed=True)[[top, bottom]].sum().reset_index()
    grouped[rate] = [kind.value(n, d) for n, d in zip(grouped[top], grouped[bottom], strict=True)]
    grouped = grouped.sort_values(rate, ascending=False, na_position="last")
    shown = grouped.head(30)
    groups = " / ".join(group_by)
    return ToolResult(
        summary=f"{description} by {groups}{describe_filters(filters)}. Overall: {overall}{kind.unit}.",
        scalars={f"overall_{kind.key}": overall, "groups": len(grouped)},
        table=frame_to_table(shown, max_rows=30, total_rows=len(grouped)),
        chart=Chart(
            type="bar",
            title=f"{description} by {groups}",
            x_key="group",
            x_label=groups,
            y_label=kind.label,
            series=[ChartSeries(key=kind.key, label=kind.label)],
            data=[
                {"group": group, kind.key: to_scalar(value)}
                for group, value in zip(_group_label(shown, group_by), shown[rate], strict=True)
            ],
        ),
    )


def segment(
    df: pd.DataFrame,
    value_column: str,
    entity_column: str | None = None,
    segments: int = 4,
    filters: list[Filter] | None = None,
) -> ToolResult:
    """Split records (or entities such as customers) into value tiers and compare the tiers.

    With `entity_column`, values are first summed per entity, so the tiers describe entities
    (e.g. customers ranked by total revenue). Tiers are quantile-based: each holds roughly the
    same number of members, which shows how concentrated the value is.
    """
    segments = max(2, min(segments, 10))
    data = apply_filters(df, filters)
    values = require_numeric(data, value_column).astype("float64")
    if entity_column:
        require_columns(data, [entity_column])
        per_member = values.groupby(data[entity_column], observed=True).sum()
        member_label = entity_column
    else:
        per_member = values.dropna()
        member_label = "rows"
    per_member = per_member.dropna()
    if len(per_member) < segments:
        raise ToolInputError(f"Only {len(per_member)} {member_label} available — too few for {segments} segments.")

    ranked = per_member.rank(method="first", ascending=False)
    tier_index = pd.qcut(ranked, q=segments, labels=False)
    total = float(per_member.sum())
    rows: list[list[Scalar]] = []
    chart_data: list[dict[str, Scalar]] = []
    for tier in range(segments):
        members = per_member[tier_index == tier]
        label = f"Tier {tier + 1}" + (" (highest)" if tier == 0 else " (lowest)" if tier == segments - 1 else "")
        tier_total = float(members.sum())
        rows.append(
            [
                label,
                len(members),
                clean_number(tier_total),
                pct(tier_total, total),
                clean_number(members.mean()),
                clean_number(members.min()),
                clean_number(members.max()),
            ]
        )
        chart_data.append({"segment": label, "share_of_value_pct": pct(tier_total, total)})

    top_share = rows[0][3]
    return ToolResult(
        summary=(
            f"{len(per_member)} {member_label} split into {segments} tiers by {value_column}. "
            f"The top tier holds {top_share}% of total {value_column}."
        ),
        scalars={"members": len(per_member), "total_value": clean_number(total), "top_tier_share_pct": top_share},
        table=Table(
            columns=["segment", "members", "total_value", "share_of_value_pct", "mean_value", "min_value", "max_value"],
            rows=rows,
            total_rows=len(rows),
        ),
        chart=Chart(
            type="bar",
            title=f"Share of {value_column} by tier",
            x_key="segment",
            x_label="Tier",
            y_label="Share of value (%)",
            series=[ChartSeries(key="share_of_value_pct", label="Share of value (%)")],
            data=chart_data,
        ),
    )
