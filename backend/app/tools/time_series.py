"""Time-series analysis: trends, period-over-period change, rolling averages, anomalies."""

from __future__ import annotations

from typing import Literal, NamedTuple

import numpy as np
import pandas as pd

from app.tools.aggregation import COUNT_AGGS, NUMERIC_ONLY_AGGS, Agg
from app.tools.filtering import Derived, Filter, apply_filters, describe_filters, prepare
from app.tools.types import Chart, ChartSeries, Scalar, Table, ToolInputError, ToolResult
from app.utils.dataframe_utils import (
    clean_number,
    date_span,
    frame_to_table,
    free_name,
    require_columns,
    require_datetime,
    require_numeric,
    to_scalar,
)

Freq = Literal["D", "W", "M", "Q", "Y"]
FREQ_NAMES = {"D": "day", "W": "week", "M": "month", "Q": "quarter", "Y": "year"}
MAX_PERIODS = 400
MAX_SERIES_GROUPS = 6
MIN_FORECAST_PERIODS = 8
MAX_FORECAST_PERIODS = 6
MIN_FORECAST_R2 = 0.5
# Without rows these are zero; an average or a maximum of nothing is undefined.
ZERO_WHEN_EMPTY = {"sum", *COUNT_AGGS}


def _period_label(period: pd.Period, freq: Freq) -> str:
    if freq == "W":
        return period.start_time.strftime("%Y-%m-%d")
    return str(period)


def _resample(data: pd.DataFrame, date_column: str, value_column: str, agg: Agg, freq: Freq) -> pd.Series:
    """Aggregate `value_column` per period, with empty periods filled in so gaps are visible."""
    dates = require_datetime(data, date_column)
    if agg not in COUNT_AGGS:
        require_numeric(data, value_column)
    valid = data[dates.notna()]
    if valid.empty:
        raise ToolInputError(f"Column '{date_column}' has no valid dates in the selected rows.")
    periods = valid[date_column].dt.to_period(freq)
    series = valid.groupby(periods)[value_column].agg(agg)
    full_index = pd.period_range(series.index.min(), series.index.max(), freq=freq)
    if len(full_index) > MAX_PERIODS:
        raise ToolInputError(
            f"That produces {len(full_index)} periods; use a coarser frequency (max {MAX_PERIODS} periods)."
        )
    fill = 0 if agg in ZERO_WHEN_EMPTY else np.nan
    return series.reindex(full_index, fill_value=fill).astype("float64")


def _date_unit(days: pd.DatetimeIndex) -> Freq:
    """The unit that one date stands for in this data.

    Monthly figures usually carry a single date, such as the first of the month. That date means
    the whole month, not a month that stopped after one day.
    """
    month_ends = bool(days.is_month_end.all())
    boundary = month_ends or bool((days.day == 1).all())
    if len(days) < 2 or (len(days) == 2 and not boundary):
        return "D"
    if month_ends or days.day.nunique() == 1:
        if days.month.nunique() == 1:
            return "Y"
        return "Q" if (days.month % 3).nunique() == 1 else "M"
    return "W" if days.day_of_week.nunique() == 1 else "D"


def _covered(df: pd.DataFrame, date_column: str, filters: list[Filter] | None) -> pd.Series:
    """The dates that the data covers: those of every row that the conditions on the date itself leave.

    A condition on another column chooses what is counted, not when. A product that was last sold in
    April sold nothing in May: its April is a whole month, although its own rows stop in the middle.
    """
    on_dates = [condition for condition in filters or [] if condition.column == date_column]
    dates: pd.Series = apply_filters(df, on_dates)[date_column]
    return dates


_Ends = tuple[pd.Timestamp | None, pd.Timestamp | None]


def _unfinished_ends(covered: pd.Series, index: pd.PeriodIndex, freq: Freq) -> _Ends:
    """The day the data starts on when it covers the first period only in part, and the day it ends on
    for the last period. None for an end that is covered.

    A fifth of a period may be missing: data that stops on the last working day covers the month.
    """
    valid = covered.dropna()
    if freq == "D" or len(index) < 2 or valid.empty:
        return None, None
    first, last = index[0], index[-1]
    earliest, latest = valid.min().normalize(), valid.max().normalize()
    unit = _date_unit(pd.DatetimeIndex(valid.dt.normalize().unique()))
    covered_from = earliest.to_period(unit).start_time.normalize()
    covered_to = latest.to_period(unit).end_time.normalize()

    def _days(period: pd.Period) -> int:
        return max((period.end_time.normalize() - period.start_time.normalize()).days + 1, 1)

    starts_late = (covered_from - first.start_time.normalize()).days > 0.2 * _days(first)
    ends_early = (last.end_time.normalize() - covered_to).days > 0.2 * _days(last)
    return (earliest if starts_late else None), (latest if ends_early else None)


def _unfinished_notes(unfinished: _Ends, index: pd.PeriodIndex, freq: Freq, consequence: str) -> list[str]:
    """One sentence for each end that the data covers only in part, followed by what that means here."""
    starts, ends = unfinished
    notes: list[str] = []
    if starts is not None:
        notes.append(
            f"The first {FREQ_NAMES[freq]} ({_period_label(index[0], freq)}) is incomplete: data starts on "
            f"{starts:%Y-%m-%d}. {consequence}"
        )
    if ends is not None:
        notes.append(
            f"The last {FREQ_NAMES[freq]} ({_period_label(index[-1], freq)}) is incomplete: data ends on "
            f"{ends:%Y-%m-%d}. {consequence}"
        )
    return notes


def _partial_period_notes(covered: pd.Series, index: pd.PeriodIndex, freq: Freq) -> list[str]:
    """Warn when the first or last period is only partly covered by the data.

    A half-finished month looks like a collapse in a trend line; saying so up front prevents
    the most common misreading of time-series results.
    """
    unfinished = _unfinished_ends(covered, index, freq)
    return _unfinished_notes(unfinished, index, freq, "Its value understates a full period.")


def _whole_periods(series: pd.Series, covered: pd.Series, freq: Freq) -> tuple[pd.Series, list[str]]:
    """The series without a first or last period that the data covers only in part, and a note for each.

    Such a period is low because it is short. Judged with the whole ones, it would be reported as unusual.
    """
    index = pd.PeriodIndex(series.index)
    starts, ends = unfinished = _unfinished_ends(covered, index, freq)
    name = FREQ_NAMES[freq]
    notes = _unfinished_notes(
        unfinished, index, freq, f"It is not judged: part of a {name} cannot be compared with whole {name}s."
    )
    return series.iloc[int(starts is not None) : len(series) - int(ends is not None)], notes


def _whole_part(index: pd.PeriodIndex, covered: pd.Series, freq: Freq) -> tuple[slice, list[str]]:
    """Where the whole periods are, and a note for each unfinished end that is left out."""
    starts, ends = unfinished = _unfinished_ends(covered, index, freq)
    whole = slice(int(starts is not None), len(index) - int(ends is not None))
    if starts is not None and ends is not None and whole.start >= whole.stop:
        raise ToolInputError(
            f"There is no whole {FREQ_NAMES[freq]} in the data: it starts on {starts:%Y-%m-%d} and ends on "
            f"{ends:%Y-%m-%d}. Choose a shorter period, or include the unfinished ones."
        )
    return whole, _unfinished_notes(unfinished, index, freq, "It is left out.")


class _Trend(NamedTuple):
    """A least-squares line through a series."""

    slope: float  # per period
    intercept: float
    r_squared: float

    def direction(self, mean: float) -> str:
        """The trend in words. A poor fit, or a slope that is tiny next to the mean, is none."""
        relative = abs(self.slope) / abs(mean) if mean else 0.0
        if self.r_squared < 0.2 or relative < 0.005:
            return "no clear trend"
        return "upward" if self.slope > 0 else "downward"


def _linear_trend(values: np.ndarray) -> _Trend | None:
    mask = ~np.isnan(values)
    if mask.sum() < 3:
        return None
    x = np.arange(len(values))[mask].astype("float64")
    y = values[mask]
    slope, intercept = np.polyfit(x, y, 1)
    fitted = slope * x + intercept
    total = float(((y - y.mean()) ** 2).sum())
    r_squared = 0.0 if total == 0 else 1.0 - float(((y - fitted) ** 2).sum()) / total
    return _Trend(float(slope), float(intercept), r_squared)


def _pct_change(current: float, previous: float) -> float | None:
    if previous is None or np.isnan(previous) or np.isnan(current) or previous == 0:
        return None
    return round(100.0 * (current - previous) / abs(previous), 2)


def _describe_levels(values: np.ndarray, labels: list[str]) -> dict[str, Scalar]:
    """The first, last, average and extreme values of a series, and how much it grew."""
    present = np.flatnonzero(~np.isnan(values))
    if not len(present):
        return {}
    first, last = float(values[present[0]]), float(values[present[-1]])
    best, worst = int(np.nanargmax(values)), int(np.nanargmin(values))
    scalars: dict[str, Scalar] = {
        "first_value": clean_number(first),
        "last_value": clean_number(last),
        "change_pct_first_to_last_period": _pct_change(last, first),
        "mean_per_period": clean_number(values[present].mean()),
        "highest_period": labels[best],
        "highest_value": clean_number(values[best]),
        "lowest_period": labels[worst],
        "lowest_value": clean_number(values[worst]),
    }
    if len(present) >= 2 and first > 0 and last > 0:
        # Compound growth rate per period between the first and last observation. Periods without
        # data in between still count: the growth took that long.
        elapsed = int(present[-1] - present[0])
        scalars["compound_growth_pct_per_period"] = round(100.0 * ((last / first) ** (1.0 / elapsed) - 1.0), 2)
    return scalars


def _forecast(series: pd.Series, trend: _Trend, periods: int, freq: Freq) -> pd.DataFrame:
    """Extend the fitted line by some periods."""
    future = pd.period_range(series.index[-1] + 1, periods=periods, freq=freq)
    return pd.DataFrame(
        {
            "period": [_period_label(period, freq) for period in future],
            "forecast": [trend.slope * (len(series) + step) + trend.intercept for step in range(periods)],
        }
    )


def time_series(
    df: pd.DataFrame,
    date_column: str,
    value_column: str,
    agg: Agg = "sum",
    freq: Freq = "M",
    group_by: str | None = None,
    rolling_window: int | None = None,
    forecast_periods: int = 0,
    filters: list[Filter] | None = None,
    derived: list[Derived] | None = None,
    complete_periods_only: bool = False,
) -> ToolResult:
    """Aggregate a metric over time and describe its trend.

    Without `group_by`: one row per period with period-over-period change, an optional rolling
    average, overall growth and a fitted linear trend. A linear forecast is produced only when
    the history is long and regular enough to justify one.
    With `group_by`: one column per group (largest groups first) plus growth per group.

    A first or last period that the data covers only in part is kept and named in a note. With
    `complete_periods_only` it is left out: every figure then compares whole periods, which is what a
    step that acts on the last change needs.
    """
    data = prepare(df, filters, derived)
    require_columns(data, [date_column, value_column])
    if group_by:
        return _grouped_series(df, data, date_column, value_column, agg, freq, group_by, filters, complete_periods_only)

    period_name = FREQ_NAMES[freq]
    metric = f"{agg}_{value_column}"
    metric_label = metric.replace("_", " ")
    series = _resample(data, date_column, value_column, agg, freq)
    left_out: list[str] = []
    if complete_periods_only:
        whole, left_out = _whole_part(pd.PeriodIndex(series.index), _covered(df, date_column, filters), freq)
        series = series.iloc[whole]
    values = series.to_numpy()
    observed = int((~np.isnan(values)).sum())
    labels = [_period_label(period, freq) for period in series.index]
    frame = pd.DataFrame({"period": labels, metric: values})
    frame["change_pct"] = [None] + [_pct_change(values[i], values[i - 1]) for i in range(1, len(values))]

    chart_series = [ChartSeries(key=metric, label=metric_label)]
    if rolling_window and rolling_window >= 2:
        window = min(rolling_window, len(values))
        rolling_key = f"rolling_mean_{window}"
        frame[rolling_key] = series.rolling(window, min_periods=window).mean().to_numpy()
        chart_series.append(ChartSeries(key=rolling_key, label=f"{window}-{period_name} rolling average"))

    notes = _partial_period_notes(_covered(df, date_column, filters), pd.PeriodIndex(series.index), freq)
    scalars: dict[str, Scalar] = {
        "periods": len(values),
        "first_period": labels[0],
        "last_period": labels[-1],
        **_describe_levels(values, labels),
    }
    direction = "undetermined (fewer than 3 periods)"
    if trend := _linear_trend(values):
        direction = trend.direction(float(np.nanmean(values)))
        scalars["trend_direction"] = direction
        scalars["trend_slope_per_period"] = clean_number(trend.slope)
        scalars["trend_r_squared"] = round(trend.r_squared, 3)
    if trend and forecast_periods > 0:
        if observed >= MIN_FORECAST_PERIODS and trend.r_squared >= MIN_FORECAST_R2:
            forecast = _forecast(series, trend, min(forecast_periods, MAX_FORECAST_PERIODS), freq)
            frame = pd.concat([frame, forecast], ignore_index=True)
            chart_series.append(ChartSeries(key="forecast", label="Linear forecast"))
            for label, value in forecast.itertuples(index=False, name=None):
                scalars[f"forecast_{label}"] = clean_number(value)
            notes.append(
                f"Forecast is a straight-line extrapolation of the fitted trend (R² = {trend.r_squared:.2f}). "
                "It ignores seasonality and external factors; treat it as indicative only."
            )
        else:
            notes.append(
                f"No forecast produced: it needs at least {MIN_FORECAST_PERIODS} periods and a trend fit "
                f"of R² ≥ {MIN_FORECAST_R2} (found {observed} periods, R² = {trend.r_squared:.2f})."
            )
    if observed < 4:
        notes.append(f"Only {observed} {period_name}s of data: too few to call any change a trend.")

    return ToolResult(
        summary=(
            f"{metric} per {period_name} from {labels[0]} to {labels[-1]} ({len(values)} periods)"
            f"{describe_filters(filters)}. Trend: {direction}."
        ),
        scalars=scalars,
        table=frame_to_table(frame, max_rows=60),
        chart=Chart(
            type="line",
            title=f"{metric_label} per {period_name}",
            x_key="period",
            x_label=period_name.capitalize(),
            y_label=metric_label,
            series=chart_series,
            data=[
                {key: to_scalar(value) for key, value in record.items() if key != "change_pct"}
                for record in frame.to_dict("records")
            ],
        ),
        notes=[*left_out, *notes],
    )


def _grouped_series(
    df: pd.DataFrame,
    data: pd.DataFrame,
    date_column: str,
    value_column: str,
    agg: Agg,
    freq: Freq,
    group_by: str,
    filters: list[Filter] | None,
    complete_periods_only: bool,
) -> ToolResult:
    require_columns(data, [group_by])
    if agg not in COUNT_AGGS:
        require_numeric(data, value_column)
    if agg in NUMERIC_ONLY_AGGS:
        sizes = data.groupby(group_by, observed=True)[value_column].sum().abs()
    else:
        sizes = data.groupby(group_by, observed=True).size()
    groups = list(sizes.sort_values(ascending=False).index[:MAX_SERIES_GROUPS])
    if not groups:
        raise ToolInputError(f"Column '{group_by}' has no values in the selected rows.")

    columns: dict[str, pd.Series] = {}
    for group in groups:
        name = free_name(str(to_scalar(group)), columns)
        columns[name] = _resample(data[data[group_by] == group], date_column, value_column, agg, freq)
    period_key = free_name("period", columns)
    wide = pd.DataFrame(columns)
    full_index = pd.period_range(wide.index.min(), wide.index.max(), freq=freq)
    wide = wide.reindex(full_index)
    left_out: list[str] = []
    if complete_periods_only:
        whole, left_out = _whole_part(full_index, _covered(df, date_column, filters), freq)
        wide, full_index = wide.iloc[whole], full_index[whole]
    if agg in ZERO_WHEN_EMPTY:
        # A group that starts late or stops early had no sales in the other periods. Taking its own
        # first and last period instead would report a discontinued product as growing.
        wide = wide.fillna(0)
    frame = wide.reset_index(drop=True)
    frame.insert(0, period_key, [_period_label(period, freq) for period in full_index])

    first_label, last_label = str(frame[period_key].iloc[0]), str(frame[period_key].iloc[-1])
    growth_rows: list[str] = []
    scalars: dict[str, Scalar] = {
        "periods": len(frame),
        "groups_shown": len(groups),
        "first_period": first_label,
        "last_period": last_label,
    }
    for name in columns if len(frame) >= 2 else ():
        start, end = float(wide[name].iloc[0]), float(wide[name].iloc[-1])
        empty = [label for label, value in ((first_label, start), (last_label, end)) if np.isnan(value)]
        if empty:
            growth_rows.append(f"{name}: no data in {' and '.join(empty)}")
            continue
        change = _pct_change(end, start)
        scalars[f"change_pct_first_to_last_period[{name}]"] = change
        scalars[f"first_period_value[{name}]"] = clean_number(start)
        scalars[f"last_period_value[{name}]"] = clean_number(end)
        growth_rows.append(
            f"{name}: from {clean_number(start)} to {clean_number(end)}" if change is None else f"{name}: {change}%"
        )

    notes = _partial_period_notes(_covered(df, date_column, filters), full_index, freq)
    if len(sizes) > len(groups):
        notes.append(f"Showing the {len(groups)} largest of {len(sizes)} '{group_by}' groups.")
    period_name = FREQ_NAMES[freq]
    notes.append(
        f"The change figures compare only the single first {period_name} ({first_label}) with the single "
        f"last {period_name} ({last_label}); individual periods can be noisy. Use compare_periods for "
        "growth between longer ranges."
    )
    return ToolResult(
        summary=(
            f"{agg}_{value_column} per {period_name} by {group_by} ({len(frame)} periods){describe_filters(filters)}. "
            f"Change from the first {period_name} ({first_label}) to the last {period_name} ({last_label}): "
            f"{'; '.join(growth_rows) or 'not enough periods'}."
        ),
        scalars=scalars,
        table=frame_to_table(frame, max_rows=60),
        chart=Chart(
            type="line",
            title=f"{agg} of {value_column} per {period_name} by {group_by}",
            x_key=period_key,
            x_label=period_name.capitalize(),
            y_label=f"{agg} of {value_column}",
            series=[ChartSeries(key=name, label=name) for name in columns],
            data=[{key: to_scalar(value) for key, value in record.items()} for record in frame.to_dict("records")],
        ),
        notes=[*left_out, *notes],
    )


class _DateRange(NamedTuple):
    """Whole days, from the first to the last one inclusive."""

    start: pd.Timestamp
    end: pd.Timestamp

    @classmethod
    def parse(cls, start: str, end: str) -> _DateRange:
        """A boundary may name a whole month (2025-03): its first day starts a range, its last one ends it."""
        try:
            return cls(date_span(start)[0].normalize(), date_span(end)[1].normalize())
        except (ValueError, TypeError, OverflowError) as exc:
            raise ToolInputError("Period boundaries must be dates such as 2025-01-31.") from exc

    @property
    def days(self) -> int:
        return (self.end - self.start).days + 1

    def rows(self, data: pd.DataFrame, dates: pd.Series) -> pd.DataFrame:
        within: pd.DataFrame = data[dates.dt.normalize().between(self.start, self.end)]
        return within

    def __str__(self) -> str:
        return f"{self.start:%Y-%m-%d} to {self.end:%Y-%m-%d}"


def compare_periods(
    df: pd.DataFrame,
    date_column: str,
    value_column: str,
    period_a_start: str,
    period_a_end: str,
    period_b_start: str,
    period_b_end: str,
    agg: Agg = "sum",
    group_by: str | None = None,
    filters: list[Filter] | None = None,
) -> ToolResult:
    """Compare a metric between two date ranges, overall or per group.

    The two ranges may be given in either order: the result always measures the change from the
    chronologically earlier range to the later one, and labels its columns `earlier` and `later`,
    so the direction of a change cannot be misread.
    """
    data = apply_filters(df, filters)
    dates = require_datetime(data, date_column)
    require_columns(data, [value_column] + ([group_by] if group_by else []))
    if agg not in COUNT_AGGS:
        require_numeric(data, value_column)
    ranges = [_DateRange.parse(period_a_start, period_a_end), _DateRange.parse(period_b_start, period_b_end)]
    if any(period.start > period.end for period in ranges):
        raise ToolInputError("Each period needs a valid start date that is not after its end date.")
    early, late = sorted(ranges, key=lambda period: period.start)
    earlier, later = early.rows(data, dates), late.rows(data, dates)

    notes = [f"Earlier period: {early} ({len(earlier)} rows). Later period: {late} ({len(later)} rows)."]
    if late.start <= early.end:
        notes.append("The two periods overlap, so some rows are counted in both.")
    if earlier.empty or later.empty:
        notes.append("One of the periods contains no rows, so the comparison is not meaningful.")
    if agg in ("sum", "count") and abs(early.days - late.days) > 0.1 * max(early.days, late.days):
        notes.append(
            f"The periods differ in length ({early.days} vs {late.days} days), which by itself changes a {agg}."
        )

    metric = f"{agg} of {value_column}"
    if group_by:
        first, second = free_name("earlier", [group_by]), free_name("later", [group_by])
        table = _change_per_group(
            earlier[value_column].groupby(earlier[group_by], observed=True).agg(agg).rename(first),
            later[value_column].groupby(later[group_by], observed=True).agg(agg).rename(second),
            group_by,
            zero_when_absent=agg in ZERO_WHEN_EMPTY,
        )
        return ToolResult(
            summary=(
                f"{metric} by {group_by}, change from the earlier period ({early}) to the later period "
                f"({late}). Positive change_pct means growth over time."
            ),
            scalars={"groups": len(table), "earlier_period": str(early), "later_period": str(late)},
            table=frame_to_table(table, max_rows=30),
            chart=Chart(
                type="bar",
                title=f"{metric} by {group_by}: earlier vs later period",
                x_key=group_by,
                x_label=group_by,
                y_label=metric,
                series=[
                    ChartSeries(key=first, label=f"Earlier: {early}"),
                    ChartSeries(key=second, label=f"Later: {late}"),
                ],
                data=[
                    {key: to_scalar(record[key]) for key in (group_by, first, second)}
                    for record in table.head(30).to_dict("records")
                ],
            ),
            notes=notes,
        )

    early_value, late_value = (
        float(rows[value_column].agg(agg)) if len(rows) else float("nan") for rows in (earlier, later)
    )
    change = _pct_change(late_value, early_value)
    return ToolResult(
        summary=(
            f"{metric} went from {clean_number(early_value)} in the earlier period ({early}) to "
            f"{clean_number(late_value)} in the later period ({late}): {change}% change."
        ),
        scalars={
            "earlier_period": str(early),
            "later_period": str(late),
            "earlier_value": clean_number(early_value),
            "later_value": clean_number(late_value),
            "absolute_change": clean_number(late_value - early_value),
            "change_pct": change,
        },
        notes=notes,
    )


def _change_per_group(earlier: pd.Series, later: pd.Series, group_by: str, *, zero_when_absent: bool) -> pd.DataFrame:
    """One row per group with both values and the change, the fastest growing group first."""
    table = pd.concat([earlier, later], axis=1)
    if zero_when_absent:
        # Without rows in one of the periods a group sold nothing there; it is not unknown.
        table = table.fillna(0)
    before, after = table.iloc[:, 0], table.iloc[:, 1]
    change = free_name("change_pct", [group_by])
    table[free_name("absolute_change", [group_by])] = after - before
    table[change] = [
        _pct_change(float(new), float(old)) if pd.notna(old) and pd.notna(new) else None
        for old, new in zip(before, after, strict=True)
    ]
    table.insert(0, group_by, [str(to_scalar(item)) for item in table.index])
    return table.sort_values(change, ascending=False, na_position="last")


def time_anomalies(
    df: pd.DataFrame,
    date_column: str,
    value_column: str,
    agg: Agg = "sum",
    freq: Freq = "D",
    threshold: float = 3.5,
    filters: list[Filter] | None = None,
) -> ToolResult:
    """Flag periods whose value is unusually far from the typical level.

    Uses the modified z-score (median and median absolute deviation), which stays reliable when
    the anomalies themselves would distort a mean and standard deviation.
    """
    data = apply_filters(df, filters)
    series, notes = _whole_periods(
        _resample(data, date_column, value_column, agg, freq), _covered(df, date_column, filters), freq
    )
    values = series.dropna()
    period_name = FREQ_NAMES[freq]
    metric = f"{agg}_{value_column}"
    if len(values) < 8:
        return ToolResult(
            summary=f"Only {len(values)} {period_name}s of data — too few to detect anomalies reliably.",
            scalars={"periods": len(values), "anomalies": 0},
            notes=[*notes, "Anomaly detection needs at least 8 periods."],
        )
    threshold = max(2.0, min(float(threshold), 10.0))
    median = float(values.median())
    mad = float((values - median).abs().median())
    if mad == 0:
        return ToolResult(
            summary=f"{metric} per {period_name} is constant for most periods; no anomaly score can be computed.",
            scalars={"periods": len(values), "anomalies": 0, "median": clean_number(median)},
            notes=[*notes, "More than half of the periods share the same value, so the spread (MAD) is zero."],
        )
    observed = pd.DataFrame({"value": values, "score": 0.6745 * (values - median) / mad})
    observed.insert(0, "label", [_period_label(period, freq) for period in pd.PeriodIndex(values.index)])
    flagged = observed[observed["score"].abs() > threshold].sort_values(
        "score", key=lambda scores: scores.abs(), ascending=False
    )
    rows: list[list[Scalar]] = [
        [
            label,
            clean_number(value),
            clean_number(median),
            round(100.0 * (value - median) / abs(median), 2) if median else None,
            round(float(score), 2),
            "high" if score > 0 else "low",
        ]
        for label, value, score in flagged.head(25).itertuples(index=False, name=None)
    ]
    flagged_labels = {row[0] for row in rows}
    return ToolResult(
        summary=(
            f"{len(flagged)} anomalous {period_name}{'' if len(flagged) == 1 else 's'} out of {len(values)} "
            f"for {metric}"
            f"{describe_filters(filters)} (modified z-score > {threshold})."
        ),
        scalars={
            "periods": len(values),
            "anomalies": len(flagged),
            "median": clean_number(median),
            "threshold": threshold,
        },
        table=Table(
            columns=["period", metric, "typical_value", "deviation_pct", "modified_z", "direction"],
            rows=rows,
            total_rows=len(flagged),
            truncated=len(flagged) > len(rows),
        )
        if rows
        else None,
        chart=Chart(
            type="line",
            title=f"{metric.replace('_', ' ')} per {period_name} with anomalies",
            x_key="period",
            x_label=period_name.capitalize(),
            y_label=metric.replace("_", " "),
            series=[
                ChartSeries(key=metric, label=metric.replace("_", " ")),
                ChartSeries(key="anomaly", label="Anomaly"),
            ],
            data=[
                {
                    "period": label,
                    metric: clean_number(value),
                    "anomaly": clean_number(value) if label in flagged_labels else None,
                }
                for label, value in zip(observed["label"], observed["value"], strict=True)
            ],
        ),
        notes=notes,
    )
