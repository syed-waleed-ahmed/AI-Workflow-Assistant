"""The steps that need nothing but earlier results: transform, compute and condition.

They use the filters, calculated columns, groups and tools of the analysis agent, so a figure is the
same wherever it is computed. A step without a result raises `StepError` with a sentence for the
user. Any other exception is a defect, and its text is not meant for the user.
"""

from __future__ import annotations

from collections.abc import Mapping

import pandas as pd

from app.agents.toolkit import execute, parse_call
from app.tools.aggregation import group_rows
from app.tools.filtering import Derived, Filter, apply_derived, apply_filters
from app.tools.types import Scalar, ToolInputError
from app.utils.dataframe_utils import frame_to_table, require_columns
from app.workflows.definition import (
    CalculateColumn,
    CompareValue,
    ComputeConfig,
    ConditionConfig,
    FiguresChecked,
    FilterRows,
    Operation,
    SelectColumns,
    TransformConfig,
)
from app.workflows.errors import StepError
from app.workflows.values import FIGURE_VALUES, StepOutput, format_value, look_up

PREVIEW_ROWS = 50
# A table may have 200 columns. Every column stays readable by a path, so wide tables show fewer rows.
PREVIEW_CELLS = 2000

COMPARISONS = {
    "eq": "equal to",
    "ne": "different from",
    "gt": "greater than",
    "gte": "greater than or equal to",
    "lt": "less than",
    "lte": "less than or equal to",
}


def _count(number: int, noun: str) -> str:
    return f"{number:,} {noun}{'' if number == 1 else 's'}"


def describe_table(frame: pd.DataFrame, summary: str = "") -> StepOutput:
    """The output of a step that hands on a table. The table itself is stored by the engine."""
    rows, columns = frame.shape
    preview = min(PREVIEW_ROWS, max(1, PREVIEW_CELLS // max(columns, 1)))
    return StepOutput(
        summary=summary or f"{_count(rows, 'row')} and {_count(columns, 'column')}.",
        values={"rows": rows, "columns": columns},
        table=frame_to_table(frame, max_rows=preview),
    )


def _apply(frame: pd.DataFrame, operation: Operation) -> tuple[pd.DataFrame, str]:
    """The table after one operation, and what happened in words."""
    if isinstance(operation, FilterRows):
        if not operation.filters:
            raise ToolInputError("Choose at least one condition for the filter.")
        kept = apply_filters(frame, list(operation.filters))
        return kept, f"Kept {len(kept):,} of {_count(len(frame), 'row')}."
    if isinstance(operation, CalculateColumn):
        derived = Derived(name=operation.name, expression=operation.expression)
        return apply_derived(frame, [derived]), f"Calculated '{operation.name.strip()}'."
    if isinstance(operation, SelectColumns):
        if not operation.columns or len(set(operation.columns)) != len(operation.columns):
            raise ToolInputError("Choose at least one column, and each column only once.")
        require_columns(frame, operation.columns)
        return frame[operation.columns], f"Kept {len(operation.columns)} of {_count(frame.shape[1], 'column')}."
    if not operation.group_by:
        raise ToolInputError("Choose at least one column to group by.")
    # An empty table gives no groups. That is a result, which a condition can test with `rows`.
    groups = group_rows(frame, list(operation.metrics), operation.group_by)
    names = ", ".join(operation.group_by)
    return groups, f"Grouped {_count(len(frame), 'row')} by {names}: {_count(len(groups), 'group')}."


def run_transform(config: TransformConfig, frame: pd.DataFrame) -> tuple[pd.DataFrame, StepOutput]:
    """Apply the operations in order. The given table is not changed."""
    done: list[str] = []
    for number, operation in enumerate(config.operations, 1):
        try:
            frame, sentence = _apply(frame, operation)
        except ToolInputError as exc:
            raise StepError(f"Operation {number} cannot be applied. {exc}") from exc
        done.append(sentence)
    frame = frame.reset_index(drop=True)
    return frame, describe_table(frame, " ".join(done))


def run_compute(config: ComputeConfig, frame: pd.DataFrame) -> StepOutput:
    """Run one of the analysis tools. Its values and table are handed on; its chart is not."""
    try:
        result = execute(parse_call(config.tool, dict(config.args)), frame)
    except ToolInputError as exc:
        raise StepError(str(exc)) from exc
    return StepOutput(summary=result.summary, values=result.scalars, table=result.table, notes=result.notes)


def _compare(config: CompareValue, value: Scalar) -> bool:
    if config.operator == "is_empty":
        return value is None or (isinstance(value, str) and not value.strip())
    if value is None:
        # Neither "yes" nor "no" would be true, and either one may send a message.
        raise StepError(f"'{config.path}' is empty, so it cannot be compared. Test it with 'is empty' first.")
    condition = Filter(column=config.path, op=config.operator, value=config.value)
    try:
        return len(apply_filters(pd.DataFrame({config.path: [value]}), [condition])) == 1
    except ToolInputError as exc:
        raise StepError(
            f"'{config.path}' is '{format_value(value)[:80]}'. It cannot be tested for being "
            f"{COMPARISONS[config.operator]} '{format_value(config.value)[:80]}'."
        ) from exc


def _figures_checked(config: FiguresChecked, outputs: Mapping[str, StepOutput]) -> tuple[bool, str]:
    """Yes when every figure agrees. A report without a figure to check is a no: nothing was confirmed."""
    checked, not_checked, mismatch = (
        int(look_up(f"{config.step}.values.{name}", outputs) or 0) for name in FIGURE_VALUES
    )
    total = checked + not_checked + mismatch
    if total == 0:
        return False, "The report has no figure that could be checked."
    if checked == total:
        return True, f"All {total} figures in the report agree with the computed results."
    return False, f"{checked} of {total} figures in the report agree with the computed results."


def run_condition(config: ConditionConfig, outputs: Mapping[str, StepOutput]) -> StepOutput:
    """Decide between yes and no; `branch` of the output is what planning needs."""
    if isinstance(config, FiguresChecked):
        holds, summary = _figures_checked(config, outputs)
    else:
        value = look_up(config.path, outputs)
        holds = _compare(config, value)
        test = (
            "empty"
            if config.operator == "is_empty"
            else f"{COMPARISONS[config.operator]} {format_value(config.value)[:80]}"
        )
        summary = f"{config.path} is {format_value(value)[:80]}. Is it {test}? {'Yes' if holds else 'No'}."
    return StepOutput(summary=summary, values={"result": "yes" if holds else "no"}, branch="yes" if holds else "no")
