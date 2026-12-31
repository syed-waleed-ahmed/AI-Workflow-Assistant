"""Which steps run next, decided from the definition and the state of every step.

The engine calls `plan_next` after every change, stores the result with the change and starts the
steps it names. The decision depends on nothing else, so it is the same after a crash.

The rules, with what they leave open settled on the safe side:

- A step is ready when everything it waits for is finished and at least one of those steps leads to
  it: it succeeded and, for a condition, it took the branch of this step. A step after two branches
  therefore runs whichever one was taken.
- A step is skipped when everything it waits for is finished and nothing leads to it.
- Nothing below a failed step runs, however far below, even when another step leads there. Such a
  step is skipped at once, with the reason, so that every step of a finished run has a final state.
- A cancelled step stops what is below it in the same way. This is also how the engine records a
  rejected approval: a person said no, which is not a failure, and nothing that waited for the
  answer may run. The rest of the workflow goes on.
- A finished run has failed when a step failed, otherwise it is cancelled when a step was, otherwise
  it succeeded, also when steps were skipped.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Literal

from app.workflows.definition import Branch, Need, WorkflowDefinition
from app.workflows.graph import ancestors, in_order, parents

StepState = Literal["pending", "running", "waiting", "succeeded", "failed", "skipped", "cancelled"]
RunState = Literal["running", "waiting", "succeeded", "failed", "cancelled"]
SkipReason = Literal["branch_not_taken", "earlier_step_failed", "earlier_step_cancelled"]

FINISHED: frozenset[StepState] = frozenset({"succeeded", "failed", "skipped", "cancelled"})


@dataclass(frozen=True)
class StepStatus:
    state: StepState = "pending"
    branch: Branch | None = None  # the outcome of a condition that succeeded


@dataclass(frozen=True)
class NextSteps:
    """What to store and start now. A step is in at most one of `start` and `skip`."""

    start: tuple[str, ...]  # an approval is started as well: it then waits for its answer
    skip: Mapping[str, SkipReason]
    run: RunState  # after `skip` is applied; "running" when there is something to start


def _leads_on(need: Need, status: StepStatus) -> bool:
    return status.state == "succeeded" and need.branch == status.branch


def plan_next(definition: WorkflowDefinition, statuses: Mapping[str, StepStatus]) -> NextSteps:
    """What happens now. Steps without a status are pending.

    The definition must have passed validation; one with a loop raises `ValueError`.
    """
    current = {step.id: statuses.get(step.id, StepStatus()) for step in definition.steps}
    stopped: dict[str, SkipReason] = {}  # everything at and below a failed or cancelled step
    start: list[str] = []
    skip: dict[str, SkipReason] = {}
    # In this order a step that is skipped now is already known to the steps below it.
    for step in in_order(definition.steps):
        status = current[step.id]
        if step.type == "condition" and status.state == "succeeded" and status.branch is None:
            raise ValueError(f"Condition '{step.id}' succeeded without an outcome.")
        above = {stopped[need.step] for need in step.needs if need.step in stopped}
        if status.state == "failed" or "earlier_step_failed" in above:
            stopped[step.id] = "earlier_step_failed"
        elif status.state == "cancelled" or above:
            stopped[step.id] = "earlier_step_cancelled"
        if status.state != "pending":
            continue
        if step.id in stopped:
            skip[step.id] = stopped[step.id]
        elif any(current[need.step].state not in FINISHED for need in step.needs):
            continue
        elif not step.needs or any(_leads_on(need, current[need.step]) for need in step.needs):
            start.append(step.id)
            continue
        else:
            skip[step.id] = "branch_not_taken"
        current[step.id] = StepStatus("skipped")
    states = {status.state for status in current.values()}
    return NextSteps(start=tuple(start), skip=skip, run="running" if start else _run_state(states))


def _run_state(states: set[StepState]) -> RunState:
    """The state of a run in which no step can start. A pending step then waits for one of the first two."""
    if "running" in states:
        return "running"
    if "waiting" in states:
        return "waiting"
    if "failed" in states:
        return "failed"
    return "cancelled" if "cancelled" in states else "succeeded"


def steps_to_retry(definition: WorkflowDefinition, statuses: Mapping[str, StepStatus]) -> tuple[str, ...]:
    """The steps that "Retry from the failed step" sets back to pending: the failed ones and all below them.

    Everything that succeeded keeps its result. A step that a person cancelled or rejected stays as
    it is, unless it is below a failed step: a retry repeats what went wrong, not what was decided.
    """
    failed = {step.id for step in definition.steps if statuses.get(step.id, StepStatus()).state == "failed"}
    above = ancestors(parents(definition.steps))
    return tuple(step.id for step in definition.steps if step.id in failed or above[step.id] & failed)
