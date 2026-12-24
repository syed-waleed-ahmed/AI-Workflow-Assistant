"""Do the figures stay right when the same data is written the way other countries write it?

    python -m scripts.check_accuracy        # from backend/; about ten seconds, no model, no network

The bundled sales data is written out in several notations: decimal points and commas, day-first
and month-first dates, currency symbols, a Windows code page, Excel workbooks. Each file goes
through the same loader and analytical tools as an upload, and every figure is compared with an
answer computed from the source rows in plain Python, without pandas or the application's code.

What this does not measure: which tool the model picks for a question, and how it words the
answer. Exit code 0 means every figure in every notation was right.
"""

from __future__ import annotations

import csv
import io
import statistics
import sys
from collections import defaultdict
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from pathlib import Path
from typing import Literal

import pandas as pd

from app.core.exceptions import AppError
from app.tools.aggregation import Metric, aggregate, pivot, rate_metric
from app.tools.column_statistics import column_statistics
from app.tools.filtering import Filter, filter_rows
from app.tools.time_series import compare_periods, time_series
from app.tools.types import ToolInputError, ToolResult
from app.utils.file_validation import parse_upload

SOURCE = Path(__file__).resolve().parents[2] / "data" / "sample_sales.csv"
Row = dict[str, str]
Figures = dict[str, float]

FIRST_HALF_2024 = (date(2024, 1, 1), date(2024, 6, 30))
FIRST_HALF_2025 = (date(2025, 1, 1), date(2025, 6, 30))
# Days up to the 12th are the ones a wrong day order moves to another month.
EARLY_MARCH = (date(2025, 3, 1), date(2025, 3, 12))
LARGE_ORDER = 5000


# ---------------------------------------------------------------- the right answers


def expected_figures(rows: list[Row]) -> Figures:
    revenue = [Decimal(row["revenue"]) for row in rows]
    prices = [Decimal(row["unit_price"]) for row in rows if row["unit_price"]]
    days = [date.fromisoformat(row["order_date"]) for row in rows]

    def between(period: tuple[date, date]) -> Decimal:
        return sum(
            (amount for day, amount in zip(days, revenue, strict=True) if period[0] <= day <= period[1]), Decimal()
        )

    earlier, later = between(FIRST_HALF_2024), between(FIRST_HALF_2025)
    figures: dict[str, Decimal | int] = {
        "total revenue": sum(revenue),
        "total units": sum(int(row["units"]) for row in rows),
        "average unit price": sum(prices) / len(prices),
        "median revenue": statistics.median(revenue),
        "largest order": max(revenue),
        "missing unit prices": len(rows) - len(prices),
        "orders of 5,000 or more": sum(amount >= LARGE_ORDER for amount in revenue),
        "orders from 1 to 12 March 2025": sum(EARLY_MARCH[0] <= day <= EARLY_MARCH[1] for day in days),
        "revenue, first half of 2024": earlier,
        "revenue, first half of 2025": later,
        "growth between them, %": 100 * (later - earlier) / earlier,
    }
    groups: dict[str, list[tuple[Row, Decimal]]] = defaultdict(list)
    for row, amount in zip(rows, revenue, strict=True):
        groups[f"revenue, {row['region']}"].append((row, amount))
        groups[f"revenue, {row['region']}, {row['channel']}"].append((row, amount))
        groups[f"revenue, {row['order_date'][:7]}"].append((row, amount))
    figures |= {label: sum((amount for _, amount in members), Decimal()) for label, members in groups.items()}
    for channel in {row["channel"] for row in rows}:
        discounts = [Decimal(row["discount_pct"]) for row in rows if row["channel"] == channel]
        won = [row["status"] == "won" for row in rows if row["channel"] == channel]
        figures[f"average discount, {channel}, %"] = sum(discounts) / len(discounts)
        figures[f"orders won, {channel}, %"] = Decimal(100 * sum(won)) / len(won)
    return {label: float(value) for label, value in figures.items()}


# ---------------------------------------------------------------- the same questions to the tools


def _table(result: ToolResult) -> list[dict[str, object]]:
    assert result.table is not None
    return [dict(zip(result.table.columns, row, strict=True)) for row in result.table.rows]


def _dates(period: tuple[date, date]) -> tuple[str, str]:
    return period[0].isoformat(), period[1].isoformat()


def tool_figures(frame: pd.DataFrame) -> dict[str, object]:
    """Every figure the tools return. A question the misread data cannot answer adds nothing."""
    figures: dict[str, object] = {}

    def totals() -> None:
        metrics = [
            ("revenue", "sum"),
            ("units", "sum"),
            ("unit_price", "mean"),
            ("revenue", "median"),
            ("revenue", "max"),
        ]
        scalars = aggregate(frame, [Metric(column=column, agg=agg) for column, agg in metrics]).scalars
        labels = ["total revenue", "total units", "average unit price", "median revenue", "largest order"]
        figures.update(
            {label: scalars[f"{agg}_{column}"] for label, (column, agg) in zip(labels, metrics, strict=True)}
        )

    def missing() -> None:
        figures["missing unit prices"] = _table(column_statistics(frame, ["unit_price"]))[0]["missing"]

    def filters() -> None:
        large = filter_rows(frame, [Filter(column="revenue", op="gte", value=LARGE_ORDER)])
        figures["orders of 5,000 or more"] = large.scalars["matched_rows"]
        march = filter_rows(frame, [Filter(column="order_date", op="between", value=list(_dates(EARLY_MARCH)))])
        figures["orders from 1 to 12 March 2025"] = march.scalars["matched_rows"]

    def periods() -> None:
        scalars = compare_periods(
            frame, "order_date", "revenue", *_dates(FIRST_HALF_2024), *_dates(FIRST_HALF_2025)
        ).scalars
        figures["revenue, first half of 2024"] = scalars["earlier_value"]
        figures["revenue, first half of 2025"] = scalars["later_value"]
        figures["growth between them, %"] = scalars["change_pct"]

    def months() -> None:
        for row in _table(time_series(frame, "order_date", "revenue")):
            figures[f"revenue, {row['period']}"] = row["sum_revenue"]

    def regions() -> None:
        for row in _table(aggregate(frame, [Metric(column="revenue", agg="sum")], group_by=["region"])):
            figures[f"revenue, {row['region']}"] = row["sum_revenue"]
        for row in _table(pivot(frame, "region", "channel", "revenue")):
            for channel, value in row.items():
                if channel != "region":
                    figures[f"revenue, {row['region']}, {channel}"] = value

    def channels() -> None:
        for row in _table(aggregate(frame, [Metric(column="discount_pct", agg="mean")], group_by=["channel"])):
            figures[f"average discount, {row['channel']}, %"] = row["mean_discount_pct"]
        for row in _table(rate_metric(frame, "status", success_value="won", group_by=["channel"])):
            figures[f"orders won, {row['channel']}, %"] = row["rate_pct"]

    for question in (totals, missing, filters, periods, months, regions, channels):
        try:
            question()
        except (ToolInputError, KeyError):
            continue
    return figures


# ---------------------------------------------------------------- the notations


def _grouped(number: str, separator: str, *, indian: bool = False) -> str:
    whole, _, rest = number.partition(".")
    head, tail = whole[:-3], whole[-3:]
    size = 2 if indian else 3
    while len(head) > size:
        tail = f"{head[-size:]}{separator}{tail}"
        head = head[:-size]
    return (f"{head}{separator}{tail}" if head else tail) + ("." + rest if rest else "")


def _european(number: str, thousands: str) -> str:
    return _grouped(number, "|").replace(".", ",").replace("|", thousands)


@dataclass(frozen=True)
class Notation:
    name: str
    example: str
    day: str = "%Y-%m-%d"
    money: Callable[[str], str] = str
    percent: Callable[[str], str] = str
    delimiter: str = ","
    encoding: str = "utf-8"
    workbook: Literal["", "typed", "text"] = ""

    def write(self, rows: list[Row]) -> tuple[str, bytes]:
        written = [
            row
            | {
                "order_date": date.fromisoformat(row["order_date"]).strftime(self.day),
                "unit_price": self.money(row["unit_price"]) if row["unit_price"] else "",
                "revenue": self.money(row["revenue"]),
                "discount_pct": self.percent(row["discount_pct"]),
            }
            for row in rows
        ]
        if self.workbook:
            frame = pd.DataFrame(written)
            if self.workbook == "typed":
                frame = frame.assign(order_date=pd.to_datetime(frame["order_date"]))
                for column in ("units", "unit_price", "revenue", "discount_pct"):
                    frame[column] = pd.to_numeric(frame[column])
            buffer = io.BytesIO()
            frame.to_excel(buffer, index=False)
            return "sales.xlsx", buffer.getvalue()
        text = io.StringIO()
        writer = csv.DictWriter(text, fieldnames=list(rows[0]), delimiter=self.delimiter)
        writer.writeheader()
        writer.writerows(written)
        return "sales.csv", text.getvalue().encode(self.encoding)


NOTATIONS = [
    Notation("Plain", "2025-03-05, 1234.56"),
    Notation(
        "United States",
        "03/05/2025, $1,234.56, 10%",
        day="%m/%d/%Y",
        money=lambda number: f"${_grouped(number, ',')}",
        percent=lambda number: f"{number}%",
    ),
    Notation(
        "United Kingdom",
        "05/03/2025, £1,234.56",
        day="%d/%m/%Y",
        money=lambda number: f"£{_grouped(number, ',')}",
    ),
    Notation(
        "India",
        "05-03-2025, ₹1,85,000.00",
        day="%d-%m-%Y",
        money=lambda number: f"₹{_grouped(number, ',', indian=True)}",
    ),
    Notation(
        "Italy",
        "05/03/2025, € 1.234,56, 10,0%",
        day="%d/%m/%Y",
        money=lambda number: f"€ {_european(number, '.')}",
        percent=lambda number: f"{number},0%",
        delimiter=";",
    ),
    Notation(
        "Italy, saved by Excel on Windows",
        "the same in code page 1252",
        day="%d/%m/%Y",
        money=lambda number: f"€ {_european(number, '.')}",
        delimiter=";",
        encoding="cp1252",
    ),
    Notation(
        "Germany",
        "05.03.2025, 1.234,56",
        day="%d.%m.%Y",
        money=lambda number: _european(number, "."),
        delimiter=";",
        encoding="utf-8-sig",
    ),
    Notation(
        "France",
        "05/03/2025, 1 234,56 €",
        day="%d/%m/%Y",
        money=lambda number: f"{_european(number, chr(0x202F))} €",
        delimiter=";",
    ),
    Notation("Excel, typed cells", "dates and numbers", workbook="typed"),
    Notation(
        "Excel, Italian text cells",
        "05/03/2025, 1.234,56",
        day="%d/%m/%Y",
        money=lambda number: _european(number, "."),
        workbook="text",
    ),
]


# ---------------------------------------------------------------- the comparison


def load_rows() -> list[Row]:
    with SOURCE.open(encoding="utf-8", newline="") as file:
        return list(csv.DictReader(file))


def wrong_figures(notation: Notation, rows: list[Row], expected: Figures) -> list[str]:
    name, content = notation.write(rows)
    try:
        parsed = parse_upload(name, content, sheet=None, max_rows=5000, max_columns=20, max_cells=100_000)
    except AppError as exc:
        return [f"the file was refused: {exc}"]
    found = tool_figures(parsed.frame)
    # The tools round to four decimals, and percentages to two.
    return [
        f"{label}: {found.get(label)} instead of {value:.10g}"
        for label, value in expected.items()
        if not isinstance(answer := found.get(label), int | float)
        or abs(answer - value) > (0.0051 if label.endswith("%") else 0.000051)
    ]


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[union-attr]
    rows = load_rows()
    expected = expected_figures(rows)
    print(f"{len(rows):,} orders, {len(expected)} figures per notation\n")
    print("| Notation | Written like | Right figures |\n| --- | --- | --- |")
    failed: dict[str, list[str]] = {}
    for notation in NOTATIONS:
        wrong = wrong_figures(notation, rows, expected)
        print(f"| {notation.name} | {notation.example} | {max(0, len(expected) - len(wrong))} of {len(expected)} |")
        if wrong:
            failed[notation.name] = wrong
    for name, wrong in failed.items():
        print(f"\n{name}:", *wrong[:5], sep="\n  ")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
