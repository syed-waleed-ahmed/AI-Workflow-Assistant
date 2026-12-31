"""A draft tried out on the owner's saved data, without a model, a person or a message.

Validation knows the shape of a workflow. It does not know the columns of a table or the names of
the values that a tool returns, so a step can be well formed and still fail when it runs. A dry run
carries out the steps that need nothing but saved data: get data from a dataset, transform, compute
and condition. It also looks up the values that the message of an approval or a delivery names.

Everything else is left out, together with what depends on its result: data from a web address or
a database, the analyst, the answer to an approval and a delivery itself. Both sides of a condition
are tried, because the point is to find a step that cannot work, not to say what a run would do.
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from dataclasses import dataclass

import pandas as pd

from app.workflows.definition import (
    ApprovalStep,
    ComputeStep,
    ConditionStep,
    DeliverStep,
    FiguresChecked,
    GetDataStep,
    NewestDataset,
    SavedDataset,
    Step,
    TransformStep,
    WorkflowDefinition,
    input_of,
)
from app.workflows.errors import StepError
from app.workflows.graph import in_order
from app.workflows.local_steps import describe_table, run_compute, run_condition, run_transform
from app.workflows.values import StepOutput, look_up, parse_path, placeholders

logger = logging.getLogger(__name__)

MAX_NAMES = 40

# Gives the table of a saved dataset, or raises `StepError` with a sentence for the person.
Load = Callable[[SavedDataset | NewestDataset], pd.DataFrame]


@dataclass(frozen=True)
class Trial:
    """What became of one step. A step that was left out has no trial."""

    step: str
    error: str | None = None
    # The names a later step can read: the columns of its table, and its values.
    columns: tuple[str, ...] = ()
    values: tuple[str, ...] = ()
    rows: int | None = None


def _columns(frame: pd.DataFrame) -> tuple[str, ...]:
    return tuple(str(name) for name in frame.columns[:MAX_NAMES])


class _Run:
    def __init__(self, load: Load) -> None:
        self.load = load
        self.frames: dict[str, pd.DataFrame] = {}
        self.outputs: dict[str, StepOutput] = {}

    def step(self, step: Step) -> Trial | None:
        if isinstance(step, GetDataStep):
            config = step.config
            if not isinstance(config, SavedDataset | NewestDataset):
                return None
            if isinstance(config, SavedDataset) and config.dataset_id is None:
                return None  # validation asks for it
            frame = self.load(config)
            self.frames[step.id], self.outputs[step.id] = frame, describe_table(frame)
            return Trial(step.id, columns=_columns(frame), values=("rows", "columns"), rows=len(frame))
        if isinstance(step, TransformStep | ComputeStep):
            source = self.frames.get(input_of(step) or "")
            if source is None:
                return None
            if isinstance(step, TransformStep):
                frame, output = run_transform(step.config, source)
                self.frames[step.id], self.outputs[step.id] = frame, output
                return Trial(step.id, columns=_columns(frame), values=("rows", "columns"), rows=len(frame))
            output = run_compute(step.config, source)
            self.outputs[step.id] = output
            columns = tuple(output.table.columns[:MAX_NAMES]) if output.table else ()
            return Trial(step.id, columns=columns, values=tuple(output.values)[:MAX_NAMES])
        if isinstance(step, ConditionStep):
            condition = step.config
            needed = condition.step if isinstance(condition, FiguresChecked) else parse_path(condition.path).step
            if needed not in self.outputs:
                return None
            self.outputs[step.id] = run_condition(condition, self.outputs)
            return Trial(step.id, values=("result",))
        if isinstance(step, ApprovalStep | DeliverStep):
            texts = [step.config.message, getattr(step.config, "subject", "")]
            paths = [path for text in texts for path in placeholders(text).paths]
            known = [path for path in dict.fromkeys(paths) if parse_path(path).step in self.outputs]
            for path in known:
                look_up(path, self.outputs)
            return Trial(step.id) if known else None
        return None


def dry_run(definition: WorkflowDefinition, load: Load) -> dict[str, Trial]:
    """Try the steps in the order in which they run.

    A step whose input failed or was left out is left out too, so every error is one of its own step.
    A draft whose steps have no order (a loop, a step that does not exist) is not tried at all:
    validation names that.
    """
    run = _Run(load)
    trials: dict[str, Trial] = {}
    try:
        ordered = in_order(definition.steps)
    except ValueError:
        return trials
    for step in ordered:
        try:
            trial = run.step(step)
        except StepError as exc:
            trial = Trial(step.id, error=str(exc))
        except Exception:
            # A defect in a tool or in this module. Its text is not meant for the model or the person.
            logger.exception("a step could not be tried", extra={"step_type": step.type})
            trial = None
        if trial is not None:
            trials[step.id] = trial
    return trials
