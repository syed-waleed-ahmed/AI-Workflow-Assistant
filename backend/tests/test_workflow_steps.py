"""Transform, compute and condition, and the example workflow from the file to the message."""

from __future__ import annotations

import csv
from collections import defaultdict
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import pandas as pd
import pytest

from app.utils.dataframe_utils import frame_to_table
from app.workflows.definition import CompareValue, ComputeConfig, FiguresChecked, TransformConfig, WorkflowDefinition
from app.workflows.errors import StepError
from app.workflows.local_steps import describe_table, run_compute, run_condition, run_transform
from app.workflows.planning import StepStatus, plan_next
from app.workflows.values import STEP_VALUES, StepOutput, fill_text, look_up
from tests.workflow_examples import SALES_ALERT

SAMPLE = Path(__file__).parents[2] / "data" / "sample_sales.csv"


def transform(frame: pd.DataFrame, *operations: dict[str, Any]) -> tuple[pd.DataFrame, StepOutput]:
    return run_transform(TransformConfig.model_validate({"input": "data", "operations": list(operations)}), frame)


def compute(frame: pd.DataFrame, tool: str, **args: Any) -> StepOutput:
    return run_compute(ComputeConfig(input="data", tool=tool, args=args), frame)


def compare(value: Any, operator: str, constant: Any = None) -> str | None:
    config = CompareValue.model_validate(
        {"check": "value", "path": "data.values.x", "operator": operator, "value": constant}
    )
    return run_condition(config, {"data": StepOutput(values={"x": value})}).branch


# ---------------------------------------------------------------- transform


def test_operations_are_applied_in_order(sales):
    before = sales.copy(deep=True)
    frame, output = transform(
        sales,
        {"op": "filter", "filters": [{"column": "region", "op": "in", "value": ["NA", "EU"]}]},
        {"op": "calculate", "name": "gross", "expression": "units * price"},
        {"op": "aggregate", "group_by": ["region"], "metrics": [{"column": "gross", "agg": "sum"}]},
        {"op": "select", "columns": ["sum_gross", "region"]},
    )
    assert frame.to_dict("records") == [{"sum_gross": 5400, "region": "EU"}, {"sum_gross": 8200, "region": "NA"}]
    assert output.values == {"rows": 2, "columns": 2}
    assert output.summary == (
        "Kept 9 of 12 rows. Calculated 'gross'. Grouped 9 rows by region: 2 groups. Kept 2 of 3 columns."
    )
    assert look_up("t.table[last].sum_gross", {"t": output}) == 8200
    pd.testing.assert_frame_equal(sales, before)


def test_a_group_keeps_every_group_and_not_the_first_fifty():
    frame = pd.DataFrame({"customer": range(300), "amount": [1.5] * 300})
    groups, output = transform(
        frame, {"op": "aggregate", "group_by": ["customer"], "metrics": [{"column": "amount", "agg": "sum"}]}
    )
    assert len(groups) == 300 and groups["sum_amount"].sum() == 450
    assert output.table is not None and output.table.truncated and len(output.table.rows) == 50


def test_a_filter_without_a_match_is_a_result(sales):
    group = {"op": "aggregate", "group_by": ["region"], "metrics": [{"column": "revenue", "agg": "sum"}]}
    nothing = {"op": "filter", "filters": [{"column": "region", "op": "eq", "value": "nowhere"}]}
    frame, output = transform(sales, nothing, group)
    assert len(frame) == 0 and output.values["rows"] == 0
    config = CompareValue(check="value", path="t.values.rows", operator="eq", value=0)
    assert run_condition(config, {"t": output}).branch == "yes"


@pytest.mark.parametrize(
    ("operation", "message"),
    [
        ({"op": "filter", "filters": [{"column": "nope", "op": "eq", "value": 1}]}, "Unknown column"),
        ({"op": "filter", "filters": [{"column": "units", "op": "gt", "value": "many"}]}, "does not match the type"),
        ({"op": "filter"}, "at least one condition"),
        ({"op": "calculate", "name": "x", "expression": "region * 2"}, "not numeric"),
        ({"op": "calculate", "name": "x", "expression": "units.__class__"}, "only contain"),
        ({"op": "calculate", "name": "x", "expression": "units + 1 / 0"}, "divides by zero"),
        ({"op": "calculate", "name": "units", "expression": "units * 2"}, "overwrite"),
        ({"op": "select", "columns": ["nope"]}, "Unknown column"),
        ({"op": "select", "columns": ["units", "units"]}, "only once"),
        ({"op": "aggregate", "group_by": ["region"], "metrics": [{"column": "region", "agg": "sum"}]}, "not numeric"),
        ({"op": "aggregate", "group_by": ["region", "region"], "metrics": [{"column": "units", "agg": "sum"}]}, "only once"),
        ({"op": "aggregate", "group_by": ["region"]}, "at least one metric"),
        ({"op": "aggregate", "metrics": [{"column": "units", "agg": "sum"}]}, "group by"),
    ],
)  # fmt: skip
def test_an_operation_that_cannot_be_applied_names_itself(sales, operation, message):
    first = {"op": "filter", "filters": [{"column": "region", "op": "not_null"}]}
    with pytest.raises(StepError, match="Operation 2 cannot be applied") as error:
        transform(sales, first, operation)
    assert message in str(error.value)


def test_a_wide_table_keeps_all_columns_in_its_preview():
    output = describe_table(pd.DataFrame({f"c{i}": range(100) for i in range(200)}))
    assert output.table is not None
    assert (len(output.table.columns), len(output.table.rows)) == (200, 10)
    assert describe_table(pd.DataFrame()).values == {"rows": 0, "columns": 0}


def test_the_last_row_of_a_long_table_is_kept_as_it_is_in_the_file():
    with SAMPLE.open(encoding="utf-8", newline="") as file:
        last = list(csv.DictReader(file))[-1]
    output = describe_table(pd.read_csv(SAMPLE, parse_dates=["order_date"]))
    assert output.table is not None
    assert (len(output.table.rows), output.table.total_rows, output.table.truncated) == (50, 2400, True)
    outputs = {"sales": output}
    assert look_up("sales.table[last].order_id", outputs) == last["order_id"]
    assert look_up("sales.table[2400].order_date", outputs) == last["order_date"]
    units = look_up("sales.table[last].units", outputs)
    assert (units, type(units)) == (int(last["units"]), int)  # a whole number stays one next to decimals
    assert look_up("sales.table[last].revenue", outputs) == float(last["revenue"])
    with pytest.raises(StepError, match="Only the first 50 of 2400 rows"):
        look_up("sales.table[2399].units", outputs)


def test_a_table_that_is_not_cut_or_is_a_chosen_part_keeps_no_last_row():
    frame = pd.DataFrame({"n": range(5)})
    assert frame_to_table(frame, max_rows=5).last_row is None
    assert frame_to_table(frame, max_rows=2).last_row == [4]
    # The five rows are the largest of 80 groups, say: their last one is not the last of the 80.
    assert frame_to_table(frame, max_rows=2, total_rows=80).last_row is None
    assert frame_to_table(frame.head(0), max_rows=2).last_row is None


# ---------------------------------------------------------------- compute


def test_the_newest_week_of_a_long_series_can_be_read():
    """79 weeks, of which a table keeps 60. The last one is a single Monday, which is left out when asked."""
    weeks: dict[str, float] = defaultdict(float)
    with SAMPLE.open(encoding="utf-8", newline="") as file:
        for row in csv.DictReader(file):
            day = date.fromisoformat(row["order_date"])
            weeks[(day - timedelta(days=day.weekday())).isoformat()] += float(row["revenue"] or 0)
    *_, before, last_whole, unfinished = sorted(weeks)
    assert (last_whole, unfinished) == ("2025-06-23", "2025-06-30")
    change = round(100 * (weeks[last_whole] - weeks[before]) / weeks[before], 2)

    frame = pd.read_csv(SAMPLE, parse_dates=["order_date"])
    arguments = {"date_column": "order_date", "value_column": "revenue", "freq": "W"}
    outputs = {"weekly": compute(frame, "time_series", **arguments, complete_periods_only=True)}
    table = outputs["weekly"].table
    assert table is not None
    assert (len(table.rows), table.total_rows) == (60, 78)
    assert look_up("weekly.table[last].period", outputs) == last_whole
    assert look_up("weekly.table[last].sum_revenue", outputs) == round(weeks[last_whole], 2)
    assert look_up("weekly.table[last].change_pct", outputs) == change
    assert outputs["weekly"].notes[0].startswith("The last week (2025-06-30) is incomplete")

    outputs = {"weekly": compute(frame, "time_series", **arguments)}
    assert look_up("weekly.table[last].period", outputs) == unfinished
    assert look_up("weekly.table[last].change_pct", outputs) < -80  # one day against a week


def test_compute_hands_on_the_result_of_the_tool(sales):
    output = compute(sales, "aggregate", metrics=[{"column": "revenue", "agg": "sum"}], group_by=["region"])
    assert output.values == {"groups": 3, "rows": 12}
    assert look_up("c.table[first].sum_revenue", {"c": output}) == 8200
    assert "3 groups by region" in output.summary
    assert StepOutput.model_validate_json(output.model_dump_json()) == output


@pytest.mark.parametrize(
    ("tool", "args", "message"),
    [
        ("aggregate", {"metrics": [{"column": "nope", "agg": "sum"}]}, "Unknown column"),
        ("aggregate", {"metrics": [{"column": "revenue", "agg": "total"}]}, "Invalid arguments"),
        ("time_series", {"date_column": "region", "value_column": "revenue"}, "not a date column"),
        ("os.system", {"command": "dir"}, "Unknown tool"),
    ],
)
def test_a_tool_without_a_result_is_an_error_for_the_user(sales, tool, args, message):
    with pytest.raises(StepError, match=message):
        compute(sales, tool, **args)


# ---------------------------------------------------------------- condition


@pytest.mark.parametrize(
    ("value", "operator", "constant", "branch"),
    [
        (-15.73, "lt", -10, "yes"),
        (-10, "lt", -10, "no"),
        (-10, "lte", -10, "yes"),
        (11, "gt", 10.5, "yes"),
        (10, "gte", 10.5, "no"),
        (5, "eq", 5.0, "yes"),
        (5, "eq", "5", "yes"),
        (5, "ne", 5, "no"),
        ("Upward ", "eq", "upward", "yes"),
        ("upward", "ne", "downward", "yes"),
        ("2025-06", "eq", "2025-06", "yes"),
        (True, "eq", True, "yes"),
        (True, "eq", "no", "no"),
        (None, "is_empty", None, "yes"),
        (" ", "is_empty", None, "yes"),
        (0, "is_empty", None, "no"),
        (False, "is_empty", None, "no"),
    ],
)
def test_comparisons(value, operator, constant, branch):
    assert compare(value, operator, constant) == branch


@pytest.mark.parametrize(
    ("value", "operator", "constant", "message"),
    [
        (None, "lt", 0, "is empty"),
        (None, "ne", 0, "is empty"),
        ("upward", "gt", 3, "cannot be tested for being greater than '3'"),
        (3, "eq", "three", "cannot be tested for being equal to 'three'"),
        (3, "eq", None, "cannot be tested"),
    ],
)
def test_a_comparison_without_an_answer_takes_no_branch(value, operator, constant, message):
    with pytest.raises(StepError, match=message):
        compare(value, operator, constant)


def test_hostile_text_is_compared_and_never_run():
    for text in ("__import__('os')", "{{ data.values.x }}", "`x`; drop", "' or 1=1 --"):
        assert compare(text, "eq", text) == "yes"
        assert compare(text, "eq", "other") == "no"


def test_the_steps_hand_on_the_values_that_validation_expects(sales):
    _, transformed = transform(sales, {"op": "select", "columns": ["units"]})
    asked = CompareValue(check="value", path="data.values.rows", operator="is_empty")
    decided = run_condition(asked, {"data": describe_table(sales)})
    assert tuple(describe_table(sales).values) == STEP_VALUES["get_data"]
    assert tuple(transformed.values) == STEP_VALUES["transform"]
    assert tuple(decided.values) == STEP_VALUES["condition"]


def test_a_condition_on_an_unknown_value_is_an_error():
    config = CompareValue(check="value", path="data.values.nope", operator="is_empty")
    with pytest.raises(StepError, match="no value 'nope'"):
        run_condition(config, {"data": StepOutput(values={"x": 1})})


@pytest.mark.parametrize(
    ("counts", "branch", "summary"),
    [
        ((12, 0, 0), "yes", "All 12 figures"),
        ((11, 1, 0), "no", "11 of 12 figures"),
        ((11, 0, 1), "no", "11 of 12 figures"),
        ((0, 0, 0), "no", "no figure that could be checked"),
    ],
)
def test_all_figures_checked(counts, branch, summary):
    names = ("figures_checked", "figures_not_checked", "figures_mismatch")
    outputs = {"ask": StepOutput(values=dict(zip(names, counts, strict=True)))}
    output = run_condition(FiguresChecked(check="figures_checked", step="ask"), outputs)
    assert (output.branch, output.values["result"]) == (branch, branch)
    assert summary in output.summary
    with pytest.raises(StepError, match="no value 'figures_checked'"):
        run_condition(FiguresChecked(check="figures_checked", step="ask"), {"ask": StepOutput()})


# ---------------------------------------------------------------- the example from start to end


def revenue_of_the_last_two_months() -> tuple[float, float]:
    """Added up without pandas or the tools."""
    months: dict[str, float] = defaultdict(float)
    with SAMPLE.open(encoding="utf-8", newline="") as file:
        for row in csv.DictReader(file):
            months[row["order_date"][:7]] += float(row["revenue"] or 0)
    before, last = sorted(months)[-2:]
    assert last == "2025-06"
    return round(months[before], 2), round(months[last], 2)


@pytest.mark.parametrize(("threshold", "sent"), [(-10, True), (-20, False)])
def test_the_example_from_the_file_to_the_message(threshold, sent):
    before, last = revenue_of_the_last_two_months()
    change = round(100 * (last - before) / before, 2)
    definition = WorkflowDefinition.model_validate(SALES_ALERT)
    frame = pd.read_csv(SAMPLE, parse_dates=["order_date"])
    outputs: dict[str, StepOutput] = {}
    statuses: dict[str, StepStatus] = {}
    messages: list[str] = []

    while (plan := plan_next(definition, statuses)).start:
        statuses |= {name: StepStatus("skipped") for name in plan.skip}
        for step in definition.steps:
            if step.id not in plan.start:
                continue
            if step.type == "get_data":
                output = describe_table(frame)
            elif step.type == "compute":
                output = run_compute(step.config, frame)
            elif step.type == "condition":
                output = run_condition(step.config.model_copy(update={"value": threshold}), outputs)
            elif step.type == "approval":
                messages.append(fill_text(step.config.message, outputs))
                output = StepOutput(values={"decided_by": "Alice", "comment": ""})
            else:
                messages.append(fill_text(step.config.message, outputs))
                output = StepOutput()
            outputs[step.id] = output
            statuses[step.id] = StepStatus("succeeded", output.branch)

    assert plan.run == "succeeded"
    assert look_up("revenue_by_month.table[last].change_pct", outputs) == change == -15.73
    assert outputs["big_drop"].summary == (
        f"revenue_by_month.table[last].change_pct is -15.73. Is it less than {threshold}? {'Yes' if sent else 'No'}."
    )
    expected = [
        "Revenue changed by -15.73%. Send the alert?",
        f"Revenue in 2025-06 was {last:,.2f}, a change of -15.73%.",
    ]
    assert messages == (expected if sent else [])
    assert set(plan.skip) == (set() if sent else {"approve", "notify"})
