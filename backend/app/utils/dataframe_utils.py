"""Helpers for turning pandas/numpy values into JSON-safe, consistently rounded Python values."""

from __future__ import annotations

import math
from collections.abc import Iterable
from datetime import date, datetime
from typing import Any

import numpy as np
import pandas as pd

from app.tools.types import Scalar, Table, ToolInputError

Number = float | np.integer[Any] | np.floating[Any]

MAX_CELL_CHARS = 120


def clean_number(value: Number, digits: int = 4) -> int | float | None:
    """Round floats for display; NaN/inf become None so results stay valid JSON."""
    if isinstance(value, bool):
        return int(value)
    if isinstance(value, int | np.integer):
        return int(value)
    number = float(value)
    if math.isnan(number) or math.isinf(number):
        return None
    if number.is_integer() and abs(number) < 1e15:
        return int(number)
    if 1e-8 <= abs(number) < 1e-3:
        # Four decimals would turn a small rate or concentration into 0. Anything below the lower
        # bound is what floating-point arithmetic leaves over, not a measurement.
        return float(f"{number:.4g}")
    return round(number, digits)


def plain_number(value: float) -> str:
    """A number without an exponent: 0.00001235 rather than 1.235e-05."""
    if isinstance(value, float) and 0 < abs(value) < 1e-3:
        return np.format_float_positional(value, trim="-")
    return repr(value)


def date_span(value: Any) -> tuple[pd.Timestamp, pd.Timestamp]:
    """The first and last moment that a date names. Raises `ValueError` when it is not a date.

    `2025-03-31` is the whole day, `2025-03` the whole month, `2025Q1` the quarter and `2025` the
    year. A value with a time of day is exactly that moment.
    """
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    text = str(value).strip()
    period = pd.Period(text)
    if pd.isna(period):
        raise ValueError(f"{text!r} is not a date")
    if period.freqstr.split("-")[0] not in ("Y", "Q", "M", "D"):
        moment = pd.Timestamp(text)
        if moment.tz is not None:
            # Uploaded columns with a time zone are converted to UTC as well.
            moment = moment.tz_convert("UTC").tz_localize(None)
        return moment, moment
    start, end = period.asfreq("D", "start"), period.asfreq("D", "end")
    return (
        pd.Timestamp(start.year, start.month, start.day),
        pd.Timestamp(end.year, end.month, end.day, 23, 59, 59, 999999),
    )


def to_scalar(value: Any, digits: int = 4) -> Scalar:
    """Convert one cell to a JSON-safe scalar."""
    if value is None or value is pd.NA or value is pd.NaT:
        return None
    if isinstance(value, bool | np.bool_):
        return bool(value)
    if isinstance(value, int | float | np.integer | np.floating):
        return clean_number(value, digits)
    if isinstance(value, pd.Timestamp | datetime):
        stamp = pd.Timestamp(value)
        if pd.isna(stamp):
            return None
        if stamp.hour == stamp.minute == stamp.second == 0:
            return stamp.strftime("%Y-%m-%d")
        return stamp.strftime("%Y-%m-%d %H:%M:%S")
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, pd.Period):
        return str(value)
    try:
        if pd.isna(value):
            return None
    except (TypeError, ValueError):
        pass
    text = str(value).replace("\x00", "")
    return text if len(text) <= MAX_CELL_CHARS else text[: MAX_CELL_CHARS - 1] + "…"


def frame_to_table(df: pd.DataFrame, max_rows: int = 50, total_rows: int | None = None) -> Table:
    """Convert a DataFrame to a `Table`, keeping at most `max_rows` rows.

    When `df` is the whole table, its last row is kept as well. With `total_rows`, `df` is a part that
    the caller chose, and its last row is not the last of the table.
    """
    total = len(df) if total_rows is None else total_rows
    head = df.head(max_rows)
    rows = [[to_scalar(value) for value in record] for record in head.itertuples(index=False, name=None)]
    last_row: list[Scalar] | None = None
    if total_rows is None and len(df) > len(rows):
        # Read like the rows above, column by column: a row taken out on its own turns whole numbers into decimals.
        (record,) = df.tail(1).itertuples(index=False, name=None)
        last_row = [to_scalar(value) for value in record]
    return Table(
        columns=[str(column) for column in df.columns],
        rows=rows,
        total_rows=total,
        truncated=total > len(rows),
        last_row=last_row,
    )


def free_name(name: str, taken: Iterable[str]) -> str:
    """A name for a column that a tool adds, changed when the file already uses it.

    Without this, a file with a column called "rate_pct" would get the rate in place of its groups.
    """
    used, candidate, number = set(taken), name, 2
    while candidate in used:
        candidate = f"{name} (calculated)" if number == 2 else f"{name} (calculated {number - 1})"
        number += 1
    return candidate


def require_columns(df: pd.DataFrame, columns: list[str]) -> None:
    """Raise a model-readable error naming the valid columns when one is unknown."""
    missing = [column for column in columns if column not in df.columns]
    if missing:
        available = ", ".join(str(column) for column in list(df.columns)[:40])
        raise ToolInputError(f"Unknown column(s) {missing}. Available columns: {available}")


def require_numeric(df: pd.DataFrame, column: str) -> pd.Series:
    require_columns(df, [column])
    series = df[column]
    if pd.api.types.is_bool_dtype(series):
        return series.astype("float64")
    if not pd.api.types.is_numeric_dtype(series):
        raise ToolInputError(f"Column '{column}' is not numeric (type: {series.dtype}). Choose a numeric column.")
    return series


def require_datetime(df: pd.DataFrame, column: str) -> pd.Series:
    require_columns(df, [column])
    series = df[column]
    if not pd.api.types.is_datetime64_any_dtype(series):
        raise ToolInputError(f"Column '{column}' is not a date column (type: {series.dtype}). Choose a date column.")
    return series


def is_text(series: pd.Series) -> bool:
    """Whether a column holds text (or a mix of types, which is treated as text)."""
    return not (
        pd.api.types.is_numeric_dtype(series)
        or pd.api.types.is_datetime64_any_dtype(series)
        or pd.api.types.is_bool_dtype(series)
    )


def text_values(df: pd.DataFrame, column: str) -> list[str] | None:
    """The different values of a text column, or None for any other column."""
    if column not in df.columns or not is_text(df[column]):
        return None
    return [str(value).strip() for value in df[column].dropna().unique()]


def numeric_columns(df: pd.DataFrame) -> list[str]:
    return [
        str(column)
        for column in df.columns
        if pd.api.types.is_numeric_dtype(df[column]) and not pd.api.types.is_bool_dtype(df[column])
    ]


def pct(part: float, whole: float) -> float | None:
    if not whole:
        return None
    return round(100.0 * part / whole, 2)
