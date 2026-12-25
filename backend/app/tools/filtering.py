"""Structured row filtering and calculated columns.

A condition is data: a column, an operator from a fixed list and a value. It is applied with
ordinary pandas comparisons, so nothing the model writes is ever run as a query or as code.
"""

from __future__ import annotations

import operator
from typing import Any, Literal

import pandas as pd
from pydantic import BaseModel, Field

from app.tools.expressions import evaluate_expression
from app.tools.types import ToolInputError, ToolResult
from app.utils.dataframe_utils import date_span, frame_to_table, pct, require_columns

FilterOp = Literal[
    "eq", "ne", "gt", "gte", "lt", "lte", "in", "not_in", "between",
    "contains", "starts_with", "ends_with", "is_null", "not_null",
]  # fmt: skip
FilterValue = str | float | int | bool | list[str | float | int] | None

_ORDERINGS = {"gt": operator.gt, "gte": operator.ge, "lt": operator.lt, "lte": operator.le}

MAX_FILTERS = 8
MAX_DERIVED = 4


class Filter(BaseModel):
    column: str
    op: FilterOp
    value: FilterValue = Field(
        default=None,
        description="Comparison value. A list for in/not_in, [low, high] for between. Omit for is_null/not_null. "
        "A date such as 2025-03-31 means the whole day, 2025-03 the whole month.",
    )


class Derived(BaseModel):
    name: str = Field(description="Name of the new column.")
    expression: str = Field(
        description="Arithmetic over numeric columns using + - * / and numbers, e.g. `price * quantity`. "
        "Wrap column names containing spaces in backticks."
    )


def _coerce(series: pd.Series, value: Any, column: str) -> Any:
    """Convert a filter value to the column's type, with a readable error when it does not fit."""
    try:
        if pd.api.types.is_bool_dtype(series):
            if isinstance(value, str):
                return value.strip().lower() in ("true", "1", "yes")
            return bool(value)
        if pd.api.types.is_numeric_dtype(series):
            return float(value)
    except (ValueError, TypeError) as exc:
        raise ToolInputError(f"Value {value!r} does not match the type of column '{column}' ({series.dtype}).") from exc
    return str(value).strip().casefold()


def is_text(series: pd.Series) -> bool:
    """Whether a column is compared as text, ignoring case and surrounding whitespace."""
    return not (
        pd.api.types.is_numeric_dtype(series)
        or pd.api.types.is_datetime64_any_dtype(series)
        or pd.api.types.is_bool_dtype(series)
    )


def _date_mask(series: pd.Series, condition: Filter) -> pd.Series:
    """Compare a date column with dates that may stand for a whole day, month, quarter or year.

    Comparing with midnight instead would drop the last day of every range as soon as the column
    has times of day.
    """
    op, value = condition.op, condition.value

    def _span(item: Any) -> tuple[pd.Timestamp, pd.Timestamp]:
        try:
            return date_span(item)
        except (ValueError, TypeError, OverflowError) as exc:
            raise ToolInputError(
                f"Value {item!r} does not match the type of column '{condition.column}' (date). "
                "Use a date such as 2025-03-31."
            ) from exc

    if op == "between" and isinstance(value, list):
        low, high = value
        return (series >= _span(low)[0]) & (series <= _span(high)[1])
    if op in ("eq", "ne", "in", "not_in"):
        inside = pd.Series(False, index=series.index)
        for item in value if isinstance(value, list) else [value]:
            first, last = _span(item)
            inside |= (series >= first) & (series <= last)
        return inside if op in ("eq", "in") else ~inside & series.notna()
    first, last = _span(value)
    return {"gt": series > last, "gte": series >= first, "lt": series < first, "lte": series <= last}[op]


def _text_search_mask(series: pd.Series, condition: Filter) -> pd.Series:
    text = series.astype("string").str.casefold()
    needle = str(condition.value).casefold()
    if condition.op == "contains":
        mask = text.str.contains(needle, regex=False)
    elif condition.op == "starts_with":
        mask = text.str.startswith(needle)
    else:
        mask = text.str.endswith(needle)
    return mask.fillna(False).astype(bool)


def _value_mask(series: pd.Series, condition: Filter) -> pd.Series:
    """Compare a column of numbers, booleans or text with the value or values of a condition."""
    op = condition.op
    textual = is_text(series)
    left = series.astype("string").str.strip().str.casefold() if textual else series
    values = condition.value if isinstance(condition.value, list) else [condition.value]
    targets = [_coerce(series, value, condition.column) for value in values]

    mask: pd.Series
    if op == "in":
        mask = left.isin(targets)
    elif op == "not_in":
        mask = ~left.isin(targets) & series.notna()
    elif op == "between":
        low, high = targets
        mask = (left >= low) & (left <= high)
    elif op == "eq":
        mask = left == targets[0]
    elif op == "ne":
        mask = (left != targets[0]) & series.notna()
    elif textual:
        raise ToolInputError(f"Filter '{op}' is only supported on numeric and date columns.")
    else:
        mask = _ORDERINGS[op](left, targets[0])
    return mask.fillna(False).astype(bool)


def _check_value(condition: Filter) -> None:
    """Reject a value of a shape that the operator cannot use."""
    op, value = condition.op, condition.value
    if value is None:
        raise ToolInputError(f"Filter '{op}' on '{condition.column}' needs a value.")
    if op == "between":
        if not isinstance(value, list) or len(value) != 2:
            raise ToolInputError("Filter 'between' needs a value of [low, high].")
    elif isinstance(value, list) and op not in ("in", "not_in"):
        raise ToolInputError(f"Filter '{op}' takes a single value, not a list.")


def _mask(df: pd.DataFrame, condition: Filter) -> pd.Series:
    require_columns(df, [condition.column])
    series = df[condition.column]
    if condition.op == "is_null":
        return series.isna()
    if condition.op == "not_null":
        return series.notna()
    _check_value(condition)
    if condition.op in ("contains", "starts_with", "ends_with"):
        return _text_search_mask(series, condition)
    if pd.api.types.is_datetime64_any_dtype(series):
        return _date_mask(series, condition)
    return _value_mask(series, condition)


def apply_filters(df: pd.DataFrame, filters: list[Filter] | None) -> pd.DataFrame:
    """Return the rows of `df` matching every condition."""
    if not filters:
        return df
    if len(filters) > MAX_FILTERS:
        raise ToolInputError(f"At most {MAX_FILTERS} filters are supported per call.")
    mask = pd.Series(True, index=df.index)
    for condition in filters:
        mask &= _mask(df, condition)
    return df[mask]


def apply_derived(df: pd.DataFrame, derived: list[Derived] | None) -> pd.DataFrame:
    """Return a copy of `df` with the calculated columns added."""
    if not derived:
        return df
    if len(derived) > MAX_DERIVED:
        raise ToolInputError(f"At most {MAX_DERIVED} calculated columns are supported per call.")
    out = df.copy()
    for item in derived:
        name = item.name.strip()
        if not name or len(name) > 60:
            raise ToolInputError("Calculated column names must be 1-60 characters long.")
        if name in df.columns:
            raise ToolInputError(f"Calculated column '{name}' would overwrite an existing column.")
        out[name] = evaluate_expression(out, item.expression)
    return out


def prepare(df: pd.DataFrame, filters: list[Filter] | None, derived: list[Derived] | None = None) -> pd.DataFrame:
    """Add calculated columns, then filter (so filters may reference calculated columns)."""
    return apply_filters(apply_derived(df, derived), filters)


def describe_filters(filters: list[Filter] | None) -> str:
    if not filters:
        return ""
    parts = [f"{f.column} {f.op}" + ("" if f.op in ("is_null", "not_null") else f" {f.value}") for f in filters]
    return " where " + " and ".join(parts)


def filter_rows(
    df: pd.DataFrame,
    filters: list[Filter] | None = None,
    derived: list[Derived] | None = None,
    columns: list[str] | None = None,
    sort_by: str | None = None,
    descending: bool = True,
    limit: int = 20,
) -> ToolResult:
    """Return the rows matching `filters`, optionally sorted and restricted to some columns."""
    limit = max(1, min(limit, 50))
    matched = prepare(df, filters, derived)
    if sort_by:
        require_columns(matched, [sort_by])
        matched = matched.sort_values(sort_by, ascending=not descending, na_position="last")
    view = matched
    if columns:
        require_columns(matched, columns)
        view = matched[columns]
    elif matched.shape[1] > 12:
        view = matched.iloc[:, :12]
    return ToolResult(
        summary=f"{len(matched)} of {len(df)} rows match{describe_filters(filters)}.",
        scalars={
            "matched_rows": len(matched),
            "total_rows": len(df),
            "matched_pct": pct(len(matched), len(df)),
        },
        table=frame_to_table(view, max_rows=limit, total_rows=len(matched)),
        notes=["Only the first 12 columns are shown."] if view.shape[1] < matched.shape[1] and not columns else [],
    )
