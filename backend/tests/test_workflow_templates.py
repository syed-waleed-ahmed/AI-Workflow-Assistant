"""The workflows to start from: each one is complete, and on the sample sales it says what is true."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import pandas as pd
import pytest

from app.schemas.workflow import CreateWorkflowRequest
from app.workflows.definition import WorkflowDefinition
from app.workflows.local_steps import describe_table, run_compute, run_condition, run_transform
from app.workflows.planning import StepStatus, plan_next
from app.workflows.templates import SAMPLE_DATASET, templates
from app.workflows.values import StepOutput, fill_text
from tests import sample_figures as sample
from tests.sample_figures import SAMPLE, shown

TEMPLATES = {template.id: template for template in templates()}
CHECKED = {"title": "Revenue by month", "summary": "Revenue rose.", "figures_checked": 9}
ALL_CHECKED = {**CHECKED, "figures_not_checked": 0, "figures_mismatch": 0}
NOT_ALL_CHECKED = {**CHECKED, "figures_not_checked": 2, "figures_mismatch": 1}


@pytest.fixture(scope="module")
def sales() -> pd.DataFrame:
    return pd.read_csv(SAMPLE, parse_dates=["order_date"])


@dataclass
class Outcome:
    run: str
    steps: dict[str, str]
    messages: dict[str, str]
    outputs: dict[str, StepOutput]


def run(
    definition: WorkflowDefinition, frame: pd.DataFrame, *, approve: bool = True, report: dict[str, Any] | None = None
) -> Outcome:
    """Run a definition as the engine orders it, with the runners that need no database.

    An approval is answered at once, an analysis hands on `report`, and a message is filled but not sent.
    """
    tables: dict[str, pd.DataFrame] = {}
    outputs: dict[str, StepOutput] = {}
    statuses: dict[str, StepStatus] = {}
    messages: dict[str, str] = {}
    while (plan := plan_next(definition, statuses)).start:
        statuses |= {name: StepStatus("skipped") for name in plan.skip}
        for step in definition.steps:
            if step.id not in plan.start:
                continue
            state = "succeeded"
            if step.type == "get_data":
                tables[step.id], output = frame, describe_table(frame)
            elif step.type == "transform":
                tables[step.id], output = run_transform(step.config, tables[step.config.input or ""])
            elif step.type == "compute":
                output = run_compute(step.config, tables[step.config.input or ""])
            elif step.type == "analyse":
                assert report is not None
                output = StepOutput(values=report)
            elif step.type == "condition":
                output = run_condition(step.config, outputs)
            elif step.type == "approval":
                messages[step.id] = fill_text(step.config.message, outputs)
                output = StepOutput(values={"decided_by": "Alice", "comment": ""})
                state = "succeeded" if approve else "cancelled"
            else:
                messages[step.id] = fill_text(step.config.message, outputs, "slack")
                output = StepOutput()
            outputs[step.id] = output
            statuses[step.id] = StepStatus(state, output.branch)  # type: ignore[arg-type]
    statuses |= {name: StepStatus("skipped") for name in plan.skip}
    steps = {step.id: statuses[step.id].state for step in definition.steps}
    return Outcome(plan.run, steps, messages, outputs)


def changed(template_id: str, step_id: str, **config: Any) -> WorkflowDefinition:
    """The template with other settings in one step."""
    data = TEMPLATES[template_id].definition.model_dump(mode="json")
    for step in data["steps"]:
        if step["id"] == step_id:
            step["config"] |= config
    return WorkflowDefinition.model_validate(data)


# ---------------------------------------------------------------- what every template has


def test_there_are_six_and_each_has_its_own_name():
    assert len(TEMPLATES) == len(templates()) == 6
    assert len({template.name for template in templates()}) == 6


@pytest.mark.parametrize("template", templates(), ids=lambda template: template.id)
def test_a_template_lacks_nothing_but_where_its_message_goes(template):
    sending = [step.id for step in template.definition.steps if step.type == "deliver"]
    assert template.problems.warnings == []
    assert [(problem.code, problem.step) for problem in template.problems.errors] == [
        ("missing_connection", step_id) for step_id in sending
    ]
    first = template.definition.steps[0]
    assert (first.type, first.config.model_dump()) == ("get_data", {"source": "newest_dataset", "name": SAMPLE_DATASET})


@pytest.mark.parametrize("template", templates(), ids=lambda template: template.id)
def test_a_template_can_be_sent_as_a_new_workflow(template):
    request = CreateWorkflowRequest(
        name=template.name, description=template.description, definition=template.definition.model_dump(mode="json")
    )
    assert (request.name, request.description, request.definition) == (
        template.name,
        template.description,
        template.definition,
    )
    assert template.description.endswith(".") and "\n" not in template.description


# ---------------------------------------------------------------- alert when monthly revenue drops


def test_the_alert_names_the_last_month_and_its_change(sales):
    *_, before, last = sample.revenue_per_month().items()
    assert (last[0], sample.change(last[1], before[1])) == ("2025-06", -15.73)
    outcome = run(TEMPLATES["revenue_drop_alert"].definition, sales)
    said = f"2025-06 closed at {shown(last[1])}, a change of -15.73% against the month before."
    assert outcome.messages == {
        "approve": f"Revenue in 2025-06 was {shown(last[1])}, a change of -15.73% against the month before. "
        "Send the alert?",
        "alert": f"Revenue alert: {said} Approved by Alice.",
    }
    assert outcome.run == "succeeded"


def test_a_rejected_alert_is_not_sent(sales):
    outcome = run(TEMPLATES["revenue_drop_alert"].definition, sales, approve=False)
    assert (outcome.run, outcome.steps["alert"], list(outcome.messages)) == ("cancelled", "skipped", ["approve"])


def test_a_month_that_is_not_over_raises_no_alert(sales):
    """On the twelfth of June, June is far below May. The alert compares May with April instead."""
    until = "2025-06-12"
    *_, april, may, june = sample.revenue_per_month(until).values()
    assert (sample.change(may, april), sample.change(june, may)) == (9.51, -58.64)
    so_far = sales[sales["order_date"] <= until]

    outcome = run(TEMPLATES["revenue_drop_alert"].definition, so_far)
    assert outcome.outputs["big_drop"].summary == "by_month.table[last].change_pct is 9.51. Is it less than -10? No."
    assert (outcome.run, outcome.messages) == ("succeeded", {})
    assert outcome.outputs["by_month"].notes[0].startswith("The last month (2025-06) is incomplete")

    arguments = {"date_column": "order_date", "value_column": "revenue", "freq": "M"}
    careless = run(changed("revenue_drop_alert", "by_month", args=arguments), so_far)
    assert "a change of -58.64% against the month before" in careless.messages["alert"]


# ---------------------------------------------------------------- report only when its figures are checked


def test_a_report_with_every_figure_checked_goes_out_by_itself(sales):
    outcome = run(TEMPLATES["checked_report"].definition, sales, report=ALL_CHECKED)
    assert outcome.messages == {"send": "Revenue by month: Revenue rose."}
    assert (outcome.run, outcome.steps["review"]) == ("succeeded", "skipped")


def test_a_report_with_an_open_figure_waits_for_a_reader(sales):
    outcome = run(TEMPLATES["checked_report"].definition, sales, report=NOT_ALL_CHECKED)
    assert outcome.messages == {
        "review": "Not every figure of the report 'Revenue by month' is confirmed. Checked: 9. "
        "Could not be checked: 2. Do not agree with the computed results: 1. "
        "Open the analysis of this run, then decide whether its summary is sent.",
        "send": "Revenue by month: Revenue rose.",
    }
    refused = run(TEMPLATES["checked_report"].definition, sales, approve=False, report=NOT_ALL_CHECKED)
    assert (refused.run, refused.steps["send"], list(refused.messages)) == ("cancelled", "skipped", ["review"])


# ---------------------------------------------------------------- check new data before it is used


def test_data_with_gaps_waits_for_a_decision(sales):
    gaps, total = sample.rows_with_a_gap(), len(sample.orders())
    assert (gaps, total, sample.repeated_rows()) == (70, 2400, 0)
    outcome = run(TEMPLATES["quality_gate"].definition, sales)
    assert outcome.messages == {
        "decide": "Rows with a missing value: 70 of 2400 (2.92%). Repeated rows: 0. Use the data anyway?"
    }
    assert round(100 * gaps / total, 2) == 2.92
    assert (outcome.run, outcome.steps["by_region"]) == ("succeeded", "succeeded")
    refused = run(TEMPLATES["quality_gate"].definition, sales, approve=False)
    assert (refused.run, refused.steps["by_region"]) == ("cancelled", "skipped")


def test_clean_data_goes_straight_on(sales):
    outcome = run(TEMPLATES["quality_gate"].definition, sales.dropna())
    assert outcome.messages == {}
    assert outcome.steps == {
        "sales": "succeeded",
        "quality": "succeeded",
        "has_gaps": "succeeded",
        "decide": "skipped",
        "by_region": "succeeded",
    }


# ---------------------------------------------------------------- totals per region


def test_the_totals_name_the_largest_region_and_its_share(sales):
    regions = sample.revenue_per_region()
    (leader, most), *_ = regions.items()
    share = round(100 * most / sum(regions.values()), 2)
    assert (leader, len(regions), share) == ("North America", 4, 42.17)
    outcome = run(TEMPLATES["totals_per_group"].definition, sales)
    assert outcome.messages == {
        "send": f"Revenue per region, from 2400 rows: North America leads with {shown(most)}, "
        "42.17% of the total. Regions: 4."
    }


# ---------------------------------------------------------------- orders that break a rule


def test_the_rule_counts_its_orders_and_names_the_first(sales):
    found = sample.discounted(20)
    first = found[0]
    assert (len(found), first["discount_pct"]) == (234, "20")
    outcome = run(TEMPLATES["rule_check"].definition, sales)
    assert outcome.messages == {
        "tell": "Orders with a discount of 20% or more: 234 of 2400. The first one in the file is "
        f"{first['order_id']}: {first['product']} at 20%."
    }


def test_without_such_an_order_nothing_is_sent(sales):
    stricter = {"op": "filter", "filters": [{"column": "discount_pct", "op": "gte", "value": 25}]}
    assert sample.discounted(25) == []
    outcome = run(changed("rule_check", "high_discounts", operations=[stricter]), sales)
    assert (outcome.run, outcome.steps["tell"], outcome.messages) == ("succeeded", "skipped", {})


# ---------------------------------------------------------------- unusual weeks


def test_the_week_that_stands_out_is_named_with_its_distance_from_the_usual(sales):
    weeks = sample.revenue_per_week()
    last_monday = list(weeks)[-1]
    # The file ends on that Monday. One day is not a week, so it is not judged.
    assert last_monday == sample.orders()[-1]["order_date"] == "2025-06-30"
    del weeks[last_monday]
    usual, far = sample.unusual(weeks)
    assert (len(weeks), far) == (78, ["2024-06-17"])
    value = weeks["2024-06-17"]
    outcome = run(TEMPLATES["unusual_weeks"].definition, sales)
    assert outcome.messages == {
        "tell": f"Unusual weeks: 1 of 78. The one that stands out most starts on 2024-06-17: revenue of {shown(value)}, "
        f"a deviation of {shown(sample.change(value, usual))}% from the usual {shown(usual)}."
    }


def test_steady_weeks_send_nothing():
    days = pd.date_range("2025-01-06", "2025-03-16", freq="D")
    steady = pd.DataFrame({"order_date": days, "revenue": 100 + 3 * (days.day % 4)})
    outcome = run(TEMPLATES["unusual_weeks"].definition, steady)
    assert outcome.outputs["weeks"].values["anomalies"] == 0
    assert (outcome.run, outcome.steps["tell"], outcome.messages) == ("succeeded", "skipped", {})
