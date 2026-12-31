"""Is a sentence that gives a figure a rank read as it is meant?

    python -m scripts.check_rank_wordings             # from backend/; no model, no network
    python -m scripts.check_rank_wordings --verbose   # also lists the sentences that are not read as meant

`tests/data/rank_wordings.json` holds sentences such as "East posted the highest growth (3.05%)" about
the files below. An entry is a sentence (`say`, under a `heading` if it has one) or a key metric (its
`label` and the cell its value comes from). `wrong` names the figure that the sentence gets wrong, which
the check has to flag, or lists several; without it the sentence is right and nothing may be flagged. `open` marks a
sentence that is right on one reading only. Where the check does something else than it should,
`flagged` keeps what it flags today and `why`, so that a change of the rules shows up in either direction.

The sentences were written by hand to break the rules for ranks. They are not a sample of what a model
writes: the counts say how many of these wordings are read as meant, not how often a report is.

Exit code 0 means that every sentence is read as the file says.
"""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Callable
from dataclasses import dataclass
from functools import cache
from pathlib import Path
from typing import Any

import pandas as pd

from app.agents.verification import FigureChecker
from app.schemas.report import MetricReference
from scripts.check_verification import compute
from scripts.verification_cases import CASES, SALES, Call, Case

WORDINGS = Path(__file__).resolve().parents[1] / "tests" / "data" / "rank_wordings.json"

# ---------------------------------------------------------------- the files


def _regions() -> pd.DataFrame:
    """The file of `tests/test_verification.py`, repeated because the sentences were judged against it."""
    revenue = {"North": [1000, 1200, 900, 1500], "South": [500, 400, 450, 300], "East": [820, 830, 810, 845]}
    margin = {"North": 31.4, "South": 18.25, "East": 24.0}
    return pd.DataFrame(
        [
            {
                "day": pd.Timestamp(2025, month, 10),
                "region": region,
                "revenue": amount,
                "units": amount // 20,
                "margin_pct": margin[region],
                "status": "lost" if month % 2 else "won",
                "renewed": month != 1,
                "note": None if month == 4 else "x" * month,
            }
            for region, amounts in revenue.items()
            for month, amount in enumerate(amounts, 1)
        ]
    )


def _months(*revenue: float) -> Callable[[], pd.DataFrame]:
    """One row a month, from February 2025 on."""
    days = [pd.Timestamp(2025, month, 15) for month in range(2, 2 + len(revenue))]
    return lambda: pd.DataFrame({"day": days, "revenue": list(revenue)})


def _two_months(groups: dict[str, tuple[float, float]], column: str = "team") -> Callable[[], pd.DataFrame]:
    """One row for every group in January 2025 and one in February."""
    rows = [
        {"day": pd.Timestamp(2025, month, 10), column: group, "revenue": amount}
        for group, amounts in groups.items()
        for month, amount in enumerate(amounts, 1)
    ]
    return lambda: pd.DataFrame(rows)


def _sectors() -> pd.DataFrame:
    return pd.DataFrame(
        {
            "sector": ["Tech", "Tech", "Retail", "Retail", "Energy", "Energy"],
            "company": ["a", "b", "c", "d", "e", "f"],
            "growth_pct": [10.0, 15.0, 3.0, 5.0, 7.0, 9.0],
            "loss": [40, 60, 100, 200, 150, 50],
        }
    )


def _sample_sales() -> pd.DataFrame:
    return pd.read_csv(SALES, parse_dates=["order_date"])


TWO_MONTHS = {
    "period_a_start": "2025-01-01",
    "period_a_end": "2025-01-31",
    "period_b_start": "2025-02-01",
    "period_b_end": "2025-02-28",
}


def _change_by(column: str) -> Call:
    """The change of every group from January to February 2025."""
    return ("compare_periods", {"date_column": "day", "value_column": "revenue", "group_by": column, **TWO_MONTHS})


BY_MONTH: Call = ("time_series", {"date_column": "day", "value_column": "revenue"})
REVENUE: dict[str, Any] = {"date_column": "order_date", "value_column": "revenue"}
HALF_YEARS = {
    "period_a_start": "2024-01-01",
    "period_a_end": "2024-06-30",
    "period_b_start": "2025-01-01",
    "period_b_end": "2025-06-30",
}
STORED = ("deliveries", "sales_quarters", "stores", "web")  # files of `verification_cases`, with their computations
FILES = [
    Case(
        "regions",
        "",
        _regions,
        [
            ("aggregate", {"metrics": [{"column": "revenue", "agg": "sum"}, {"column": "revenue", "agg": "mean"}],
                           "group_by": ["region"]}),
            ("time_series", {"date_column": "day", "value_column": "revenue", "group_by": "region"}),
            ("aggregate", {"metrics": [{"column": "revenue", "agg": "sum"}],
                           "filters": [{"column": "status", "op": "eq", "value": "won"}]}),
            ("compare_groups", {"value_column": "revenue", "group_column": "region", "group_a": "South",
                                "group_b": "North"}),
            ("rate_metric", {"numerator_column": "revenue", "denominator_column": "units"}),
            ("aggregate", {"metrics": [{"column": "units", "agg": "sum"}], "group_by": ["renewed"]}),
        ],
    ),
    Case(
        "two_of_three",
        "",
        _regions,
        [
            ("aggregate", {"metrics": [{"column": "revenue", "agg": "sum"}, {"column": "revenue", "agg": "mean"}],
                           "group_by": ["region"]}),
            ("compare_groups", {"value_column": "revenue", "group_column": "region", "group_a": "East",
                                "group_b": "South"}),
        ],
    ),
    Case("months", "", _months(1000, 1100, 1250, 1150, 1300, 1500), [BY_MONTH]),
    Case("falling_months", "", _months(1000, 850, 700, 735, 600, 500), [BY_MONTH]),
    Case("early_jump", "", _months(1000, 1500, 1400, 1450, 1300, 1350), [BY_MONTH]),
    Case(
        "both_directions",
        "",
        _two_months({"Alpha": (1000, 600), "Beta": (1000, 900), "Gamma": (1000, 1050)}),
        [("time_series", {"date_column": "day", "value_column": "revenue", "group_by": "team"}), _change_by("team")],
    ),
    Case(
        "falls_only",
        "",
        _two_months({"Aster": (1000, 600), "Birch": (1000, 900), "Cedar": (1000, 750)}, "store"),
        [_change_by("store")],
    ),
    Case(
        "same_change",
        "",
        _two_months({"Xenon": (1000, 1200), "Yarrow": (500, 600), "Zinc": (1000, 1050)}),
        [_change_by("team")],
    ),
    Case(
        "near_tie",
        "",
        _two_months({"Pine": (10000, 11234), "Quartz": (10000, 11231), "Reed": (10000, 10500)}),
        [_change_by("team")],
    ),
    Case(
        "one_unchanged",
        "",
        _two_months({"Aster": (1000, 1050), "Birch": (1000, 1000), "Cedar": (1000, 1200)}, "store"),
        [_change_by("store")],
    ),
    Case(
        "six_teams",
        "",
        _two_months(
            {
                "Alpha": (1000, 1500),
                "Bravo": (1000, 1400),
                "Charlie": (1000, 1300),
                "Delta": (1000, 1200),
                "Echo": (1000, 1100),
                "Foxtrot": (1000, 1050),
            }
        ),
        [_change_by("team")],
    ),
    Case(
        "groups_named_like_periods",
        "",
        _two_months({"May": (1000, 1500), "Q1": (1000, 900), "2024": (1000, 1100), "North 2": (1000, 1200)}, "segment"),
        [_change_by("segment")],
    ),
    Case(
        "columns_named_like_a_change",
        "",
        _sectors,
        [("aggregate", {"metrics": [{"column": "growth_pct", "agg": "mean"}, {"column": "loss", "agg": "sum"}],
                        "group_by": ["sector"]})],
    ),
    Case(
        "sample_sales",
        "",
        _sample_sales,
        [
            ("aggregate", {"metrics": [{"column": "revenue", "agg": "sum"}, {"column": "revenue", "agg": "mean"}],
                           "group_by": ["region"]}),
            ("time_series", {**REVENUE, "freq": "M", "group_by": "region"}),
            ("compare_periods", {**REVENUE, **HALF_YEARS, "group_by": "region"}),
            ("time_series", {**REVENUE, "freq": "Q"}),
            ("aggregate", {"metrics": [{"column": "revenue", "agg": "sum"}], "group_by": ["region", "product"]}),
            ("pivot", {"rows": "region", "columns": "channel", "value": "revenue"}),
            ("compare_periods", {**REVENUE, **HALF_YEARS, "group_by": "product"}),
            ("aggregate", {"metrics": [{"column": "unit_price", "agg": "mean"},
                                       {"column": "discount_pct", "agg": "mean"},
                                       {"column": "units", "agg": "sum"}],
                           "group_by": ["region"]}),
            ("rate_metric", {"numerator_column": "status", "success_value": "won", "group_by": ["region"]}),
        ],
    ),
    *(case for case in CASES if case.name in STORED),
]  # fmt: skip


@cache
def checker(name: str) -> FigureChecker:
    case = next(case for case in FILES if case.name == name)
    ledger, profile, _ = compute(case)
    return FigureChecker(ledger, profile, case.question)


# ---------------------------------------------------------------- the sentences


@dataclass(frozen=True)
class Reading:
    """What the check flags in one sentence, beside what the file says of it."""

    text: str
    wrong: list[str]  # the figures that the sentence gets wrong
    open: bool  # right on one reading only
    recorded: list[str]  # the figures that the file says are flagged
    flagged: list[str]  # the figures that are
    why: str  # why something else is flagged than should be

    @property
    def kind(self) -> str:
        return "open" if self.open else "wrong" if self.wrong else "right"

    @property
    def falls_short(self) -> bool:
        """A wrong figure that is not flagged, or a flag in a sentence that is right or open."""
        return bool(set(self.wrong) - set(self.flagged)) if self.wrong else bool(self.flagged)

    def __str__(self) -> str:
        return f"{self.text}: flagged {self.flagged or 'nothing'}, recorded {self.recorded or 'nothing'}"


def _flagged(file: FigureChecker, entry: dict[str, Any], cited: list[str]) -> tuple[str, list[str]]:
    if "say" in entry:
        found = file.check_text(entry["say"], cited, entry.get("heading", ""))
        text = f"{entry['heading']}: {entry['say']}" if "heading" in entry else entry["say"]
        return text, sorted(item.claim.figure.text for item in found if item.verdict.result == "mismatch")
    cell = MetricReference(
        label=entry["label"], evidence_id=entry["evidence"], field=entry["field"], row=entry["row"], context=""
    )
    metric = file.fill_in(cell)
    return f"{metric.label}: {metric.value}", [metric.value] if metric.check == "mismatch" else []


def read_wordings() -> list[Reading]:
    stored = json.loads(WORDINGS.read_text(encoding="utf-8"))
    readings = []
    for section in stored["sections"]:
        for entry in section["sentences"]:
            text, flagged = _flagged(checker(section["file"]), entry, section.get("cited", []))
            wrong, is_open, why = entry.get("wrong", []), entry.get("open", False), entry.get("why", "")
            wrong = sorted([wrong] if isinstance(wrong, str) else wrong)
            recorded = entry.get("flagged", wrong)
            if recorded != wrong and not (is_open or why):
                raise ValueError(f"{text}: the file does not say why something else is flagged than should be")
            readings.append(Reading(text, wrong, is_open, recorded, flagged, why))
    return readings


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--verbose", action="store_true", help="also list the sentences that are not read as meant")
    options = parser.parse_args()
    readings = read_wordings()
    counted = [
        ("right", "Sentences that are right for the data", "flagged by mistake"),
        ("wrong", "Sentences with a wrong rank", "not flagged"),
        ("open", "Sentences that are right on one reading only", "flagged"),
    ]
    for kind, title, exception in counted:
        of_kind = [reading for reading in readings if reading.kind == kind]
        apart = [reading for reading in of_kind if reading.falls_short]
        print(f"{title}: {len(of_kind)}")
        print(f"  {exception}: {len(apart)}")
        for reading in apart if options.verbose else []:
            print(f"    {reading.text}" + (f"\n      {reading.why}" if reading.why else ""))
    changed = [reading for reading in readings if reading.flagged != reading.recorded]
    for reading in changed:
        print(f"not as recorded: {reading}")
    return 1 if changed else 0


if __name__ == "__main__":
    sys.exit(main())
