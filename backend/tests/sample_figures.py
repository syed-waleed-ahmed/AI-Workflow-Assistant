"""Figures of the sample sales, worked out with the csv module only: no pandas and none of the tools.

The tests of the templates compare what a workflow says with these.
"""

from __future__ import annotations

import csv
import statistics
from collections import defaultdict
from datetime import date, timedelta
from functools import lru_cache
from pathlib import Path

SAMPLE = Path(__file__).parents[2] / "data" / "sample_sales.csv"


@lru_cache
def orders() -> tuple[dict[str, str], ...]:
    with SAMPLE.open(encoding="utf-8", newline="") as file:
        return tuple(csv.DictReader(file))


def shown(value: float) -> str:
    """A number as a message shows it: 680,610.51."""
    return f"{value:,.2f}"


def change(new: float, old: float) -> float:
    return round(100 * (new - old) / old, 2)


def revenue_per_month(until: str = "9999") -> dict[str, float]:
    """Revenue by month, in order. With `until`, of the orders up to that day."""
    months: dict[str, float] = defaultdict(float)
    for order in orders():
        if order["order_date"] <= until:
            months[order["order_date"][:7]] += float(order["revenue"])
    return {month: round(months[month], 2) for month in sorted(months)}


def revenue_per_week() -> dict[str, float]:
    """Revenue by week, named by its Monday, in order."""
    weeks: dict[str, float] = defaultdict(float)
    for order in orders():
        day = date.fromisoformat(order["order_date"])
        weeks[(day - timedelta(days=day.weekday())).isoformat()] += float(order["revenue"])
    return {week: round(weeks[week], 2) for week in sorted(weeks)}


def revenue_per_region() -> dict[str, float]:
    regions: dict[str, float] = defaultdict(float)
    for order in orders():
        regions[order["region"]] += float(order["revenue"])
    return {region: round(total, 2) for region, total in sorted(regions.items(), key=lambda item: -item[1])}


def rows_with_a_gap() -> int:
    return sum(1 for order in orders() if "" in order.values())


def repeated_rows() -> int:
    return len(orders()) - len({tuple(order.values()) for order in orders()})


def discounted(at_least: int = 20) -> list[dict[str, str]]:
    return [order for order in orders() if int(order["discount_pct"]) >= at_least]


def unusual(values: dict[str, float], threshold: float = 3.5) -> tuple[float, list[str]]:
    """The usual level, and the periods that are far from it, furthest first (modified z-score)."""
    usual = statistics.median(values.values())
    spread = statistics.median(abs(value - usual) for value in values.values())
    scores = {period: 0.6745 * (value - usual) / spread for period, value in values.items()}
    far = [period for period, score in scores.items() if abs(score) > threshold]
    return usual, sorted(far, key=lambda period: -abs(scores[period]))
