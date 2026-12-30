"""Datasets, questions and computations for `check_verification`.

The files are made up and reproducible. They differ in what makes a report hard to check: few or many
groups, growth or decline, rates stored as fractions, periods of different length, missing values.
"""

from __future__ import annotations

import math
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path
from random import Random
from typing import Any

import pandas as pd

SALES = Path(__file__).resolve().parents[2] / "data" / "sample_sales.csv"
Call = tuple[str, dict[str, Any]]


@dataclass(frozen=True)
class Case:
    name: str
    question: str
    data: Callable[[], pd.DataFrame]
    calls: list[Call]
    corrects: str | None = None  # the case whose draft was sent back with the mistakes the check found


def _sales() -> pd.DataFrame:
    return pd.read_csv(SALES, parse_dates=["order_date"])


def _tickets() -> pd.DataFrame:
    random = Random(11)
    teams = {"Billing": (9.0, 4.1), "Technical": (26.0, 3.4), "Onboarding": (14.0, 4.5), "Returns": (19.0, 2.9)}
    rows = []
    for number in range(1, 901):
        team = random.choices(list(teams), weights=[30, 40, 12, 18])[0]
        hours, rating = teams[team]
        priority = random.choices(["Urgent", "Normal", "Low"], weights=[15, 60, 25])[0]
        factor = {"Urgent": 0.5, "Normal": 1.0, "Low": 1.7}[priority]
        rows.append(
            {
                "ticket_id": f"T-{number:05}",
                "opened": date(2026, 1, 1) + timedelta(days=random.randrange(181)),
                "team": team,
                "priority": priority,
                "hours_to_resolve": round(random.lognormvariate(math.log(hours * factor), 0.6), 1),
                "satisfaction": None if random.random() < 0.14 else min(5, max(1, round(random.gauss(rating, 0.9)))),
                "reopened": "yes" if random.random() < (0.22 if team == "Returns" else 0.07) else "no",
            }
        )
    frame = pd.DataFrame(rows)
    return frame.assign(opened=pd.to_datetime(frame["opened"]))


def _salaries() -> pd.DataFrame:
    random = Random(23)
    base = {"Engineering": 68000, "Sales": 52000, "Finance": 59000, "Support": 38000, "Marketing": 50000}
    rows = []
    for number in range(1, 421):
        department = random.choices(list(base), weights=[35, 25, 10, 20, 10])[0]
        level = random.choices(["Junior", "Senior", "Lead"], weights=[50, 38, 12])[0]
        salary = base[department] * {"Junior": 0.85, "Senior": 1.2, "Lead": 1.55}[level] * random.gauss(1, 0.08)
        rows.append(
            {
                "employee_id": number,
                "department": department,
                "level": level,
                "annual_salary": round(salary, -2) if number != 77 else 410000,
                "years_employed": round(random.expovariate(1 / 4.2), 1),
                "remote": random.random() < (0.6 if department == "Engineering" else 0.3),
            }
        )
    return pd.DataFrame(rows)


def _web() -> pd.DataFrame:
    random = Random(37)
    channels = {
        "Organic search": (820, 0.031, 0.42),
        "Paid ads": (560, 0.024, 0.57),
        "Email": (210, 0.058, 0.31),
        "Social": (390, 0.011, 0.68),
    }
    rows = []
    for day in range(273):
        current = date(2025, 10, 1) + timedelta(days=day)
        for channel, (sessions, conversion, bounce) in channels.items():
            trend = 1 + (0.0018 if channel == "Email" else -0.0009 if channel == "Paid ads" else 0.0004) * day
            visits = max(20, round(random.gauss(sessions * trend, sessions * 0.12)))
            orders = sum(random.random() < conversion for _ in range(visits))
            rows.append(
                {
                    "date": current,
                    "channel": channel,
                    "sessions": visits,
                    "orders": orders,
                    "bounce_rate": round(min(0.95, max(0.05, random.gauss(bounce, 0.04))), 3),
                    "order_value": round(orders * random.gauss(64, 6), 2),
                }
            )
    frame = pd.DataFrame(rows)
    return frame.assign(date=pd.to_datetime(frame["date"]))


def _stores() -> pd.DataFrame:
    random = Random(41)
    stores = {"Torino Centro": (5200, -0.0011), "Milano Navigli": (7400, 0.0002), "Genova Porto": (3900, -0.0019)}
    rows = []
    for day in range(730):
        current = date(2024, 1, 1) + timedelta(days=day)
        for store, (takings, drift) in stores.items():
            weekend = 1.35 if current.weekday() >= 5 else 1.0
            amount = takings * (1 + drift * day / 2) * weekend * random.gauss(1, 0.1)
            rows.append(
                {
                    "day": current,
                    "store": store,
                    "takings": round(amount, 2),
                    "visitors": round(amount / random.gauss(23, 2)),
                    "margin_pct": round(random.gauss(31 if store != "Genova Porto" else 26, 2.5), 1),
                }
            )
    frame = pd.DataFrame(rows)
    return frame.assign(day=pd.to_datetime(frame["day"]))


def _patients() -> pd.DataFrame:
    random = Random(59)
    rows = []
    for number in range(1, 1201):
        clinic = random.choices(["North", "South", "East"], weights=[45, 35, 20])[0]
        age = min(94, max(18, round(random.gauss(52, 17))))
        rows.append(
            {
                "visit_id": f"V{number:05}",
                "clinic": clinic,
                "age": age,
                "waiting_minutes": round(random.gammavariate(2.4, 9 if clinic == "South" else 6)),
                "follow_up": random.choices(["booked", "declined", "not needed"], weights=[45, 15, 40])[0],
                "weight_kg": None if random.random() < 0.21 else round(random.gauss(74, 13), 1),
                "phone": None if random.random() < 0.06 else f"0{random.randrange(10**9):09}",
            }
        )
    rows += rows[:18]
    return pd.DataFrame(rows)


def _energy() -> pd.DataFrame:
    random = Random(67)
    rows = []
    for day in range(365):
        current = date(2025, 1, 1) + timedelta(days=day)
        temperature = 13 - 11 * math.cos(2 * math.pi * (day - 15) / 365) + random.gauss(0, 2)
        for site, base in (("Plant A", 1450), ("Plant B", 980)):
            used = base + max(0.0, 18 - temperature) * base * 0.021 + random.gauss(0, base * 0.03)
            if site == "Plant A" and day in (97, 98, 243):
                used *= 1.9
            rows.append({"date": current, "site": site, "kwh": round(used, 1), "temperature_c": round(temperature, 1)})
    frame = pd.DataFrame(rows)
    return frame.assign(date=pd.to_datetime(frame["date"]))


def _subscriptions() -> pd.DataFrame:
    random = Random(71)
    plans = {"Basic": (9, 0.31), "Plus": (19, 0.19), "Business": (49, 0.11)}
    rows = []
    for number in range(1, 1501):
        plan = random.choices(list(plans), weights=[52, 33, 15])[0]
        fee, leaving = plans[plan]
        country = random.choices(["Italy", "Netherlands", "Spain", "Austria"], weights=[40, 27, 23, 10])[0]
        left = random.random() < leaving * (1.4 if country == "Spain" else 1.0)
        rows.append(
            {
                "account": f"A{number:05}",
                "signed_up": date(2025, 1, 1) + timedelta(days=random.randrange(365)),
                "plan": plan,
                "country": country,
                "monthly_fee": fee,
                "seats": max(1, round(random.expovariate(1 / 3))) if plan != "Basic" else 1,
                "logins_last_month": round(random.expovariate(1 / (5 if left else 17))),
                "cancelled": left,
            }
        )
    frame = pd.DataFrame(rows)
    return frame.assign(signed_up=pd.to_datetime(frame["signed_up"]))


def _deliveries() -> pd.DataFrame:
    random = Random(83)
    rows = []
    for number in range(1, 1701):
        day = date(2026, 1, 5) + timedelta(days=random.randrange(182))
        carrier = random.choices(["Nordpost", "BlitzCargo", "Via Rapida"], weights=[50, 30, 20])[0]
        delay = random.gauss({"Nordpost": 0.4, "BlitzCargo": -0.3, "Via Rapida": 1.9}[carrier], 1.6)
        delay += 1.1 if day.month >= 5 else 0
        rows.append(
            {
                "parcel": number,
                "shipped_on": day,
                "carrier": carrier,
                "distance_km": round(random.gammavariate(3, 140)),
                "cost": round(4.2 + random.gammavariate(2, 2.3), 2),
                "days_late": round(max(-3, delay)),
                "status": "damaged" if random.random() < 0.021 else "ok",
            }
        )
    frame = pd.DataFrame(rows)
    return frame.assign(shipped_on=pd.to_datetime(frame["shipped_on"]))


def _periods(first: tuple[str, str], second: tuple[str, str]) -> dict[str, str]:
    return {
        "period_a_start": first[0],
        "period_a_end": first[1],
        "period_b_start": second[0],
        "period_b_end": second[1],
    }


_SALARY_CALLS: list[Call] = [
    (
        "aggregate",
        {
            "metrics": [
                {"column": "annual_salary", "agg": "median"},
                {"column": "annual_salary", "agg": "mean"},
                {"column": "years_employed", "agg": "mean"},
            ],
            "group_by": ["department"],
        },
    ),
    (
        "pivot",
        {"rows": "department", "columns": "level", "value": "annual_salary", "agg": "median"},
    ),
    ("outliers", {"column": "annual_salary"}),
    ("scatter", {"x_column": "years_employed", "y_column": "annual_salary"}),
]

CASES = [
    Case(
        "sales_regions",
        "How do the regions compare in revenue, and which one is falling behind?",
        _sales,
        [
            (
                "aggregate",
                {
                    "metrics": [{"column": "revenue", "agg": "sum"}, {"column": "revenue", "agg": "mean"}],
                    "group_by": ["region"],
                },
            ),
            (
                "compare_periods",
                {
                    "date_column": "order_date",
                    "value_column": "revenue",
                    **_periods(("2024-01-01", "2024-06-30"), ("2025-01-01", "2025-06-30")),
                    "group_by": "region",
                },
            ),
            ("rate_metric", {"numerator_column": "status", "success_value": "won", "group_by": ["region"]}),
            ("pivot", {"rows": "region", "columns": "channel", "value": "revenue"}),
        ],
    ),
    Case(
        "sales_quarters",
        "How has revenue developed over time and what should we expect next?",
        _sales,
        [
            (
                "time_series",
                {"date_column": "order_date", "value_column": "revenue", "freq": "Q", "forecast_periods": 1},
            ),
            (
                "time_series",
                {"date_column": "order_date", "value_column": "revenue", "freq": "Q", "group_by": "channel"},
            ),
            ("outliers", {"column": "revenue"}),
            ("time_anomalies", {"date_column": "order_date", "value_column": "revenue", "freq": "M"}),
        ],
    ),
    Case(
        "tickets",
        "Which support team is slowest, and does it show in customer satisfaction?",
        _tickets,
        [
            (
                "aggregate",
                {
                    "metrics": [
                        {"column": "hours_to_resolve", "agg": "median"},
                        {"column": "hours_to_resolve", "agg": "mean"},
                        {"column": "satisfaction", "agg": "mean"},
                    ],
                    "group_by": ["team"],
                },
            ),
            ("rate_metric", {"numerator_column": "reopened", "success_value": "yes", "group_by": ["team"]}),
            (
                "aggregate",
                {
                    "metrics": [{"column": "hours_to_resolve", "agg": "median"}],
                    "group_by": ["priority"],
                    "filters": [{"column": "team", "op": "eq", "value": "Technical"}],
                },
            ),
            (
                "compare_groups",
                {
                    "value_column": "satisfaction",
                    "group_column": "team",
                    "group_a": "Returns",
                    "group_b": "Onboarding",
                },
            ),
        ],
    ),
    Case(
        "salaries",
        "Are there pay differences between departments that we should look at?",
        _salaries,
        _SALARY_CALLS,
    ),
    Case(
        "salaries_corrected",
        "Are there pay differences between departments that we should look at?",
        _salaries,
        _SALARY_CALLS,
        corrects="salaries",
    ),
    Case(
        "web",
        "Which marketing channel should get more budget?",
        _web,
        [
            ("rate_metric", {"numerator_column": "orders", "denominator_column": "sessions", "group_by": ["channel"]}),
            (
                "aggregate",
                {
                    "metrics": [
                        {"column": "sessions", "agg": "sum"},
                        {"column": "order_value", "agg": "sum"},
                        {"column": "bounce_rate", "agg": "mean"},
                    ],
                    "group_by": ["channel"],
                },
            ),
            (
                "compare_periods",
                {
                    "date_column": "date",
                    "value_column": "sessions",
                    **_periods(("2025-10-01", "2025-12-31"), ("2026-04-01", "2026-06-30")),
                    "group_by": "channel",
                },
            ),
        ],
    ),
    Case(
        "stores",
        "How did the three stores do in 2025 compared with 2024?",
        _stores,
        [
            (
                "compare_periods",
                {
                    "date_column": "day",
                    "value_column": "takings",
                    **_periods(("2024-01-01", "2024-12-31"), ("2025-01-01", "2025-12-31")),
                    "group_by": "store",
                },
            ),
            (
                "compare_periods",
                {
                    "date_column": "day",
                    "value_column": "visitors",
                    **_periods(("2024-01-01", "2024-12-31"), ("2025-01-01", "2025-12-31")),
                    "group_by": "store",
                },
            ),
            ("time_series", {"date_column": "day", "value_column": "takings", "freq": "Q", "group_by": "store"}),
            ("aggregate", {"metrics": [{"column": "margin_pct", "agg": "mean"}], "group_by": ["store"]}),
        ],
    ),
    Case(
        "patients",
        "What do waiting times look like, and can we trust this data?",
        _patients,
        [
            ("data_quality", {}),
            (
                "aggregate",
                {
                    "metrics": [
                        {"column": "waiting_minutes", "agg": "mean"},
                        {"column": "waiting_minutes", "agg": "median"},
                    ],
                    "group_by": ["clinic"],
                },
            ),
            ("distribution", {"column": "waiting_minutes", "bins": 6}),
            ("value_counts", {"column": "follow_up"}),
        ],
    ),
    Case(
        "energy",
        "When did the plants use unusually much electricity, and does the temperature explain it?",
        _energy,
        [
            (
                "time_anomalies",
                {
                    "date_column": "date",
                    "value_column": "kwh",
                    "freq": "D",
                    "filters": [{"column": "site", "op": "eq", "value": "Plant A"}],
                },
            ),
            ("correlation", {"columns": ["kwh", "temperature_c"]}),
            ("time_series", {"date_column": "date", "value_column": "kwh", "freq": "M", "group_by": "site"}),
            (
                "aggregate",
                {
                    "metrics": [{"column": "kwh", "agg": "sum"}, {"column": "kwh", "agg": "mean"}],
                    "group_by": ["site"],
                },
            ),
        ],
    ),
    Case(
        "subscriptions",
        "Who cancels, and what distinguishes customers who stay?",
        _subscriptions,
        [
            ("rate_metric", {"numerator_column": "cancelled", "success_value": True, "group_by": ["plan"]}),
            ("rate_metric", {"numerator_column": "cancelled", "success_value": True, "group_by": ["country"]}),
            (
                "aggregate",
                {
                    "metrics": [
                        {"column": "logins_last_month", "agg": "mean"},
                        {"column": "logins_last_month", "agg": "median"},
                        {"column": "monthly_fee", "agg": "sum"},
                    ],
                    "group_by": ["cancelled"],
                },
            ),
            ("value_counts", {"column": "plan"}),
        ],
    ),
    Case(
        "deliveries",
        "Has delivery reliability become worse since May, and which carrier is responsible?",
        _deliveries,
        [
            (
                "compare_periods",
                {
                    "date_column": "shipped_on",
                    "value_column": "days_late",
                    "agg": "mean",
                    **_periods(("2026-01-05", "2026-04-30"), ("2026-05-01", "2026-07-05")),
                    "group_by": "carrier",
                },
            ),
            (
                "aggregate",
                {
                    "metrics": [
                        {"column": "days_late", "agg": "mean"},
                        {"column": "days_late", "agg": "max"},
                        {"column": "cost", "agg": "median"},
                    ],
                    "group_by": ["carrier"],
                },
            ),
            ("time_series", {"date_column": "shipped_on", "value_column": "days_late", "agg": "mean", "freq": "M"}),
            ("rate_metric", {"numerator_column": "status", "success_value": "damaged", "group_by": ["carrier"]}),
        ],
    ),
]
