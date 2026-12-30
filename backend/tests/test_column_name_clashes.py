"""Tools add columns of their own to a result. A file may already use those names."""

from __future__ import annotations

from typing import Any

import pandas as pd
import pytest

from app.agents.toolkit import execute, parse_call

# Every name a tool gives to a column or a row label of its own.
OWN_NAMES = [
    "rows", "group", "numerator", "denominator", "rate_pct", "ratio", "earlier", "later", "absolute_change",
    "change_pct", "period", "forecast", "anomaly", "sum_amount", "share_pct_amount", "segment", "value", "label",
    "score", "count", "index", "level_0", "column",
]  # fmt: skip


def frame(name: str, values: list[str]) -> pd.DataFrame:
    return pd.DataFrame(
        {
            name: values * 6,
            "when": pd.date_range("2025-01-01", periods=12, freq="MS"),
            "amount": [float(value) for value in range(10, 130, 10)],
            "visits": [20] * 12,
            "won": ["yes", "no", "yes"] * 4,
        }
    )


def calls(name: str) -> list[tuple[str, dict[str, Any]]]:
    halves = {
        "period_a_start": "2025-01-01", "period_a_end": "2025-06-30",
        "period_b_start": "2025-07-01", "period_b_end": "2025-12-31",
    }  # fmt: skip
    amount = {"date_column": "when", "value_column": "amount"}
    return [
        ("aggregate", {"metrics": [{"column": "amount", "agg": "sum"}], "group_by": [name]}),
        ("aggregate", {"metrics": [{"column": "amount", "agg": "sum"}], "group_by": [name], "sort_by": "sum_amount"}),
        ("aggregate", {"metrics": [{"column": name, "agg": "nunique"}, {"column": "amount", "agg": "max"}]}),
        ("pivot", {"rows": name, "columns": "won", "value": "amount"}),
        ("pivot", {"rows": "won", "columns": name, "value": "amount"}),
        ("rate_metric", {"numerator_column": "amount", "denominator_column": "visits", "group_by": [name]}),
        ("rate_metric", {"numerator_column": "won", "success_value": "yes", "group_by": [name]}),
        ("time_series", {**amount, "group_by": name}),
        ("compare_periods", {**amount, **halves, "group_by": name}),
        ("segment", {"value_column": "amount", "entity_column": name, "segments": 2}),
        ("value_counts", {"column": name}),
        ("compare_groups", {"value_column": "amount", "group_column": name}),
        ("data_quality", {}),
        ("filter_rows", {"sort_by": name, "limit": 5}),
    ]


def numbers(result: Any) -> list[Any]:
    """The computed content of a result, whatever its columns are called."""
    table = result.table.rows if result.table else []
    points = [list(point.values()) for point in result.chart.data] if result.chart else []
    return [list(result.scalars.values()), table, points]


@pytest.mark.parametrize("name", OWN_NAMES)
def test_a_column_with_the_name_of_a_result_column_changes_nothing(name):
    plain, clashing = frame("neutral", ["a", "b"]), frame(name, ["a", "b"])
    for (tool, expected_args), (_, args) in zip(calls("neutral"), calls(name), strict=True):
        expected = numbers(execute(parse_call(tool, expected_args), plain))
        result = execute(parse_call(tool, args), clashing)
        if tool == "data_quality":  # lists the columns by name
            for row in result.table.rows if result.table else []:
                row[0] = "neutral" if row[0] == name else row[0]
        assert numbers(result) == expected, f"{tool} with a column called {name!r}"
        if result.table:
            assert len(set(result.table.columns)) == len(result.table.columns), tool


@pytest.mark.parametrize("value", ["period", "won", "group", "neutral", "rows"])
def test_a_group_with_the_name_of_a_result_column_changes_nothing(value):
    plain, clashing = frame("neutral", ["a", "b"]), frame("neutral", ["a", value])
    for tool, args in calls("neutral"):
        expected = execute(parse_call(tool, args), plain)
        result = execute(parse_call(tool, args), clashing)
        renamed = [
            [value if cell == "b" else cell for cell in row] for row in (expected.table.rows if expected.table else [])
        ]
        if result.table:
            assert result.table.rows == renamed, f"{tool} with a group called {value!r}"
            assert len(set(result.table.columns)) == len(result.table.columns), tool
        if result.chart:
            keys = [result.chart.x_key, *(series.key for series in result.chart.series)]
            assert len(set(keys)) == len(keys), tool
