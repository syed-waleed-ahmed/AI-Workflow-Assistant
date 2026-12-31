"""What the tools computed, as single facts: a number with its unit, group, period and measure.

A figure in a report is only right when it is said about the right thing. Most wrong sentences hold
a number that was computed, but for another region, another month or another measure. A plain set of
known numbers cannot notice that, so each number keeps what the tool said about it.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, field, replace
from datetime import date, timedelta
from typing import Any, Literal, get_args

from app.agents.evidence import Evidence, column_labels, sanitize_text
from app.tools.aggregation import Agg
from app.tools.types import Scalar, Table
from app.utils.dataframe_utils import date_span, plain_number

# A "fraction" is written as 0.058 or as 5.8%; a column that may hold either is "either".
Kind = Literal["percent", "amount", "fraction", "either"]
Pair = tuple[str, str]  # (column, value)
DATASET = "dataset"
SETTING, NOTE = "setting", "note"  # names of facts that are no results themselves

_PERCENT_NAME = re.compile(r"(?:^|_)(?:pct|percent|percentage)(?:_|$)|%")
# A user's column with such a name may hold 12.5 for 12.5%, or 0.125 for it.
RATE_WORDS = (
    "rate|ratio|share|margin|discount|growth|yield|conversion|churn|utili[sz]ation|occupancy|efficiency|probability"
)
_RATE_NAME = re.compile(rf"(?:^|_)(?:{RATE_WORDS})(?:_|$)")
_CHANGE_NAME = re.compile(r"(?:^|_)(?:change|growth|difference|deviation|slope)(?:_|$)")
_COUNTS = {
    "rows", "count", "groups", "periods", "missing", "unique", "non_null", "distinct_values", "rows_counted",
    "matched_rows", "total_rows", "outliers", "low_outliers", "high_outliers", "values_checked", "anomalies",
    "members", "row_groups", "column_groups", "groups_shown", "n", "n_a", "n_b", "duplicate_rows",
    "rows_analysed", "columns", "pairs", "missing_cells", "columns_with_missing", "rows_with_missing",
}  # fmt: skip
# Results that belong to one period, and where the tool names it.
_PERIOD_OF = {
    "first_value": "first_period",
    "last_value": "last_period",
    "highest_value": "highest_period",
    "lowest_value": "lowest_period",
    "earlier_value": "earlier_period",
    "later_value": "later_period",
    "first_period_value": "first_period",
    "last_period_value": "last_period",
}
_END_OF: dict[str, Literal["start", "finish"]] = {
    "first_value": "start",
    "earlier_value": "start",
    "first_period_value": "start",
    "earlier": "start",
    "last_value": "finish",
    "later_value": "finish",
    "last_period_value": "finish",
    "later": "finish",
}
# Changes from the first of these periods to the second.
_ENDS = {
    "change_pct_first_to_last_period": ("first_period", "last_period"),
    "compound_growth_pct_per_period": ("first_period", "last_period"),
    "trend_slope_per_period": ("first_period", "last_period"),
    "change_pct": ("earlier_period", "later_period"),
    "absolute_change": ("earlier_period", "later_period"),
}
# Text that a tool adds to a row. It describes the number and is not a value of the user's file.
_ROW_NOTES = {"direction", "strength", "kind", "range", "column_a", "column_b"}
_ROW_LISTS = {"filter_rows", "outliers"}
_NUMBER = re.compile(
    r"(?<![\w.,-])(?P<digits>\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?P<percent>%)?(?!\w|-\d|[.,]\d)"
)
_IN_BRACKETS = re.compile(r"^(?P<name>.+?)\[(?P<group>.+)\]$")
_RANGE = re.compile(r"^(\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})$")
_PERIOD = re.compile(r"^\d{4}(?:-\d{2}(?:-\d{2})?|Q[1-4])?$")


@dataclass(frozen=True)
class Span:
    """Whole days, from the first to the last one."""

    start: date
    end: date

    @property
    def days(self) -> int:
        return (self.end - self.start).days + 1

    def covers(self, other: Span) -> bool:
        return self.start <= other.start and other.end <= self.end

    def overlaps(self, other: Span) -> bool:
        return self.start <= other.end and other.start <= self.end


@dataclass(frozen=True)
class Fact:
    value: float
    kind: Kind
    source: str  # the evidence id, or DATASET
    name: str  # the value or the table column that holds it
    row: tuple[str, ...] = ()  # the labels of its table row
    change: bool = False  # a difference between two values, whose sign is its direction
    groups: tuple[Pair, ...] = ()  # what the number is about
    scope: tuple[Pair, ...] = ()  # filters that applied to the whole result
    outcome: Pair | None = None  # the value whose share was counted, such as ("status", "won")
    spans: tuple[Span, ...] = ()  # its period, or the two periods between which it changed
    measures: tuple[str, ...] = ()  # the columns of the file that were measured
    counted: bool = False  # a number of rows, or their share
    agg: str | None = None
    end: Literal["start", "finish"] | None = None  # which side of a change it is
    versus: tuple[str, str] | None = None  # the first group minus the second one
    listed: bool = False  # a row of the file itself, of which a sentence rarely repeats every column


def statistic(fact: Fact) -> str:
    """What was computed, without the group it was computed for: `change_pct` of `change_pct[Europe]`.

    The two sides of a comparison are one statistic of two groups: `mean` of `mean_a` and `mean_b`.
    """
    match = _IN_BRACKETS.match(fact.name)
    name = match.group("name") if match else fact.name
    return name[:-2] if fact.groups and name.endswith(("_a", "_b")) else name


def parse_period(label: Any, freq: str | None = None) -> Span | None:
    """The days that a period label of the tools stands for."""
    text = str(label).strip()
    if match := _RANGE.match(text):
        return Span(date.fromisoformat(match.group(1)), date.fromisoformat(match.group(2)))
    if not _PERIOD.match(text):
        return None
    try:
        start, end = date_span(text)
    except (ValueError, TypeError, OverflowError):
        return None
    last = end.date()
    # A week is labelled with its first day.
    return Span(start.date(), last + timedelta(days=6) if freq == "W" and start.date() == last else last)


def _snake(name: str) -> str:
    return re.sub(r"[^a-z0-9%]+", "_", name.lower()).strip("_")


def _is_count(plain: str) -> bool:
    return plain in _COUNTS or bool(re.search(r"^pct_of_|^missing|^duplicate|^matched|^outliers|^rows", plain))


def kind_of(name: str, agg: str | None = None) -> Kind:
    plain = _snake(name)
    if plain in _COUNTS or agg in ("count", "nunique"):
        return "amount"
    if _PERCENT_NAME.search(plain):
        return "percent"
    if plain == "ratio" or plain.endswith("r_squared"):
        return "fraction"
    return "either" if agg != "sum" and _RATE_NAME.search(plain) else "amount"


def _is_number(value: Any) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool)


@dataclass
class _Reader:
    """Turns one tool result into facts."""

    evidence: Evidence
    columns: list[str]
    _scope: list[Pair] = field(default_factory=list)
    _scope_span: Span | None = None

    def __post_init__(self) -> None:
        arguments = self.evidence.arguments
        self._freq = arguments.get("freq") or ("M" if self.evidence.tool == "time_series" else None)
        self._names = [*self.columns, *(item.get("name", "") for item in arguments.get("derived") or [])]
        self._scalars = self.evidence.result.scalars if self.evidence.result else {}
        for condition in arguments.get("filters") or []:
            self._read_filter(condition)
        wanted = arguments.get("success_value")
        self._outcome = (str(arguments["numerator_column"]), str(wanted)) if wanted is not None else None
        measured = [arguments.get(key) for key in ("value_column", "x_column", "y_column", "column", "value")]
        if self.evidence.tool == "rate_metric" and wanted is None:
            measured += [arguments.get("numerator_column"), arguments.get("denominator_column")]
        self._measured = tuple(str(name) for name in measured if name)

    def _read_filter(self, condition: dict[str, Any]) -> None:
        """A result computed for one region only is about that region, though it does not repeat its name."""
        column, op, value = condition.get("column", ""), condition.get("op"), condition.get("value")
        if op == "in" and isinstance(value, list) and len(value) == 1:
            op, value = "eq", value[0]
        if op == "eq" and isinstance(value, str):
            if span := parse_period(value):
                self._scope_span = span
            else:
                self._scope.append((column, value))
        elif op == "between" and isinstance(value, list) and len(value) == 2:
            first, last = parse_period(value[0]), parse_period(value[1])
            if first and last and first.start <= last.end:
                self._scope_span = Span(first.start, last.end)

    def _measure(self, name: str) -> tuple[str | None, tuple[str, ...]]:
        """The aggregation and the column in a name such as `sum_revenue`."""
        for agg in get_args(Agg):
            if name.startswith(f"{agg}_") and name[len(agg) + 1 :] in self._names:
                return agg, (name[len(agg) + 1 :],)
        if name.startswith("share_pct_"):
            return None, (name.removeprefix("share_pct_"),)
        if name == "mean_per_period":
            return "mean", self._measured
        if name in ("mean", "median", "mean_a", "mean_b", "median_a", "median_b"):
            return name.removesuffix("_a").removesuffix("_b"), self._measured
        return None, (name,) if name in self._names else self._measured

    def fact(self, value: float, name: str, measured_as: str | None = None) -> Fact:
        measured_as = measured_as or name
        agg, measures = self._measure(measured_as)
        plain = _snake(measured_as)
        return Fact(
            value=float(value),
            kind=kind_of(measured_as, agg),
            source=self.evidence.id,
            name=name,
            change=bool(_CHANGE_NAME.search(plain)),
            scope=tuple(self._scope),
            outcome=self._outcome,
            spans=(self._scope_span,) if self._scope_span else (),
            measures=() if plain in _COUNTS else measures,
            counted=_is_count(plain),
            agg=agg,
        )

    def _span(self, key: str) -> Span | None:
        return parse_period(self._scalars.get(key), self._freq)

    def _between(self, fact: Fact, name: str) -> Fact:
        ends = [self._span(key) for key in _ENDS.get(name, ())]
        return replace(fact, spans=tuple(end for end in ends if end)) if any(ends) else fact

    @staticmethod
    def _about(fact: Fact, column: str, value: str) -> Fact:
        return replace(fact, groups=(*(pair for pair in fact.groups if pair[0] != column), (column, value)))

    def scalars(self) -> Iterator[Fact]:
        arguments = self.evidence.arguments
        for key, value in self._scalars.items():
            if not _is_number(value):
                continue
            match = _IN_BRACKETS.match(key)
            name = match.group("name") if match else key
            fact = replace(self.fact(float(value), name), name=key)  # type: ignore[arg-type]
            if match:
                fact = self._about(fact, str(arguments.get("group_by") or "group"), match.group("group"))
            first, second = self._scalars.get("group_a"), self._scalars.get("group_b")
            if isinstance(first, str) and isinstance(second, str):
                column = str(arguments.get("group_column") or "group")
                if name.endswith(("_a", "_b")):
                    fact = self._about(fact, column, second if name.endswith("_b") else first)
                elif name == "mean_difference":
                    fact = replace(fact, versus=(first, second))
            span = self._span(_PERIOD_OF.get(name, ""))
            if name.startswith("forecast_"):
                span = parse_period(name[9:], self._freq)
            if span:
                # `first_value` is the total, average… of its period, like the rows of the table.
                series = arguments.get("agg", "sum") if name in _PERIOD_OF else fact.agg
                fact = replace(fact, spans=(span,), end=_END_OF.get(name), agg=series)
            yield self._between(fact, name)

    def table(self, table: Table) -> Iterator[Fact]:
        arguments, tool = self.evidence.arguments, self.evidence.tool
        grouped = arguments.get("group_by") or []
        grouped = [grouped] if isinstance(grouped, str) else grouped
        across: str | None = None  # the column whose values are the column names of this table
        if tool == "pivot":
            across = arguments.get("columns")
        elif tool == "time_series" and grouped:
            across = grouped[0]
        ends: dict[int, Literal["start", "finish"]] = {}
        if tool == "time_series" and len(table.rows) > 1:
            ends = {0: "start", len(table.rows) - 1: "finish"}
        for position, row in enumerate(table.rows):
            cells = list(zip(table.columns, row, strict=True))
            about: list[Pair] = []
            span: Span | None = None
            for name, value in cells:
                if not isinstance(value, str) and (name not in grouped or value is None):
                    continue
                if found := parse_period(value, self._freq if name.startswith("period") else None):
                    span = found
                else:
                    about.append((name, str(value)))
            labels = row_labels(table, row, grouped)
            for name, value in cells:
                if _is_number(value) and name not in grouped:
                    fact = self._cell(name, float(value), about, across)  # type: ignore[arg-type]
                    fact = replace(fact, row=labels, listed=tool in _ROW_LISTS)
                    if not fact.change:
                        fact = replace(fact, end=ends.get(position, fact.end))
                    yield replace(fact, spans=(span,)) if span else fact

    def _cell(self, name: str, value: float, about: list[Pair], across: str | None) -> Fact:
        arguments, tool = self.evidence.arguments, self.evidence.tool
        if across and name != "change_pct":
            measured = arguments.get("value") or arguments.get("value_column") or ""
            fact = self.fact(value, name, f"{arguments.get('agg', 'sum')}_{measured}")
            fact = self._about(fact, across, name)
        else:
            fact = self.fact(value, name)
        for column, group in about:
            if column == "column" and tool in ("column_statistics", "data_quality"):
                # One row per column of the file: the row says what was measured, not for whom.
                fact = replace(fact, measures=(group,), kind=kind_of(group) if fact.measures else fact.kind)
            elif column in ("column_a", "column_b"):
                fact = replace(fact, measures=(*fact.measures, group))
            elif column not in _ROW_NOTES:
                fact = self._about(fact, column, group)
        if tool == "compare_periods":
            if name in ("earlier", "later") and (span := self._span(f"{name}_period")):
                fact = replace(fact, agg=arguments.get("agg", "sum"), spans=(span,), end=_END_OF[name])
            return self._between(fact, name)
        return fact

    def settings(self) -> Iterator[Fact]:
        """The limits a computation worked with, such as "orders above 5,000"."""

        def numbers(value: Any) -> Iterator[float]:
            if _is_number(value):
                yield float(value)
            elif isinstance(value, dict | list):
                for item in value.values() if isinstance(value, dict) else value:
                    yield from numbers(item)

        for number in dict.fromkeys(numbers(self.evidence.arguments)):
            yield Fact(number, "either", self.evidence.id, SETTING)

    def notes(self, facts: list[Fact]) -> Iterator[Fact]:
        """Numbers that only the wording of a result has, such as "1.5 × IQR" or the rows behind a change."""
        if self.evidence.result is None:
            return
        known = {round(abs(fact.value), 2) for fact in facts}
        result = self.evidence.result
        ranges = [str(row[0]) for row in result.table.rows] if result.table and "range" in result.table.columns else []
        text = " ".join([result.summary, *result.notes, *ranges])
        for match in _NUMBER.finditer(text):
            value = float(match.group("digits").replace(",", ""))
            if round(value, 2) not in known:
                yield Fact(value, "percent" if match.group("percent") else "amount", self.evidence.id, NOTE)


def row_labels(table: Table, row: list[Scalar], grouped: Iterable[str] = ()) -> tuple[str, ...]:
    """The cells that say what a table row is about."""
    pairs = zip(table.columns, row, strict=True)
    return tuple(
        _text(value) for name, value in pairs if isinstance(value, str) or (name in grouped and value is not None)
    )


def evidence_facts(evidence: Evidence, columns: Iterable[str]) -> list[Fact]:
    """Every number in the values and the table of a result."""
    if evidence.result is None:
        return []
    reader = _Reader(evidence, list(columns))
    facts = [*reader.scalars(), *reader.settings()]
    if evidence.result.table:
        facts += reader.table(evidence.result.table)
    return [*facts, *reader.notes(facts)]


def dataset_facts(profile: dict[str, Any]) -> list[Fact]:
    """What the description of the dataset says, which the model reads as well."""
    quality = profile.get("quality") or {}
    general = {
        "rows": profile.get("row_count"),
        "columns": profile.get("column_count"),
        "duplicate_rows": profile.get("duplicate_rows"),
        "quality_score": quality.get("score"),
        "missing_cells": quality.get("missing_cells"),
        "missing_cells_pct": quality.get("missing_cells_pct"),
    }
    facts = [
        Fact(float(value), kind_of(name), DATASET, name)
        for name, value in general.items()
        if isinstance(value, int | float)
    ]
    for column in profile.get("columns", []):
        name = column["name"]
        found = {key: column.get(key) for key in ("non_null", "missing", "missing_pct", "unique")}
        found |= column.get("stats") or {}
        for key, value in found.items():
            if not _is_number(value):
                continue
            own = key in (*_COUNTS, "missing_pct")
            facts.append(
                Fact(
                    float(value),
                    kind_of(key if own else name, None if own else key),
                    DATASET,
                    key,
                    row=(name,),
                    measures=(name,),
                    counted=own,
                    agg=key if key in ("mean", "median", "sum") else None,
                )
            )
    return facts


# ---------------------------------------------------------------- one cell of a result


@dataclass(frozen=True)
class Cell:
    """One value of a result, which a key metric shows."""

    value: Scalar
    fact: Fact | None  # None when the cell holds text


class CellNotFound(ValueError):
    """The reference names no cell; the message says what there is instead."""


def _text(value: Scalar) -> str:
    return plain_number(value) if _is_number(value) else sanitize_text(str(value))  # type: ignore[arg-type]


def _plain(text: str) -> str:
    return re.sub(r"[\s_\u2010-\u2015-]+", " ", text).strip().casefold()


def _find_row(evidence_id: str, table: Table, row: str, label: str, grouped: Iterable[str]) -> list[int]:
    """The rows that a reference may mean; more than one when it leaves that open."""
    wanted, called = _plain(row), _plain(label)
    labels = [[_plain(text) for text in row_labels(table, cells, grouped)] for cells in table.rows]
    if not wanted:
        # The label of the metric often says it: "Revenue, Europe".
        named = [index for index, texts in enumerate(labels) if any(text and text in called for text in texts)]
        return named if len(named) == 1 else list(range(len(labels)))
    exact = [index for index, texts in enumerate(labels) if wanted == " ".join(texts)]
    found = exact or [index for index, texts in enumerate(labels) if wanted in texts]
    found = found or [index for index, texts in enumerate(labels) if texts and all(text in wanted for text in texts)]
    if not found:
        raise CellNotFound(f"{evidence_id} has no row {row!r}")
    return found


def find_cell(evidence: Evidence, facts: Iterable[Fact], name: str, row: str, label: str = "") -> Cell:
    """The value that a result shows under a name, in the table row with the given text."""
    if evidence.result is None:
        raise CellNotFound(f"{evidence.id} has no result")
    facts = [fact for fact in facts if fact.source == evidence.id]
    scalars, table = evidence.result.scalars, evidence.result.table
    wanted = _plain(name)
    for key, value in scalars.items():
        match = _IN_BRACKETS.match(key)
        if wanted == _plain(sanitize_text(key, 160)) or (
            match and (wanted, _plain(row)) == (_plain(match.group("name")), _plain(match.group("group")))
        ):
            return Cell(value, next((fact for fact in facts if fact.name == key and not fact.row), None))
    if table:
        grouped = evidence.arguments.get("group_by") or []
        grouped = [grouped] if isinstance(grouped, str) else grouped
        for position, shown in enumerate(column_labels(table.columns)):
            column = table.columns[position]
            if wanted not in (_plain(shown), _plain(column)):
                continue
            rows = [table.rows[index] for index in _find_row(evidence.id, table, row, label, grouped)]
            if len({cells[position] for cells in rows}) > 1:
                example = " / ".join(row_labels(table, rows[0], grouped))
                raise CellNotFound(f"{evidence.id} has {len(rows)} rows that may be meant; name one, like {example!r}")
            cells = rows[0]
            labels = row_labels(table, cells, grouped)
            fact = next((fact for fact in facts if fact.name == column and fact.row == labels), None)
            return Cell(cells[position], fact)
    raise CellNotFound(f"{evidence.id} has no value or column {name!r}")


def find_dataset_value(facts: Iterable[Fact], name: str, row: str) -> Cell:
    """A value of the dataset description: `rows`, or `mean` of the column in `row`."""
    wanted = (_plain(name), _plain(row))
    for fact in facts:
        if fact.source == DATASET and wanted == (_plain(fact.name), _plain(" ".join(fact.row))):
            return Cell(fact.value, fact)
    raise CellNotFound(f"the dataset description has no value {name!r}{f' for {row!r}' if row else ''}")


def show(fact: Fact) -> str:
    """The value as a reader wants to see it: 4,793.49 for 4793.4879, and 42.17%."""
    size = abs(fact.value)
    if fact.value.is_integer():
        text = f"{fact.value:,.0f}"
    elif size >= 1:
        text = f"{fact.value:,.2f}"
        text = text.rstrip("0").rstrip(".") if fact.kind == "percent" else text
    else:
        text = f"{fact.value:.4g}" if size >= 0.0001 else f"{fact.value:.2e}"
    return f"{text}%" if fact.kind == "percent" else text
