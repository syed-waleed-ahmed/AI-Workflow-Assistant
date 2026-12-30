"""Which steps run next: joins, branches, failures, approvals and retry."""

from __future__ import annotations

import random
from typing import Any

import pytest

from app.workflows.definition import WorkflowDefinition
from app.workflows.graph import ancestors, parents
from app.workflows.planning import FINISHED, NextSteps, StepState, StepStatus, plan_next, steps_to_retry
from app.workflows.validation import validate
from tests.workflow_examples import SALES_ALERT, approval, condition, data, workflow

EXAMPLE = WorkflowDefinition.model_validate(SALES_ALERT)
# data → left and right at the same time → join → last
DIAMOND = workflow(
    data(), approval("left", "data"), approval("right", "data"), approval("join", "left", "right"), approval("last", "join")
)  # fmt: skip
# data → choice → (yes) treat → done, or (no) → done
CHOICE = workflow(data(), condition("choice", "data"), approval("treat", "choice:yes"), approval("done", "treat", "choice:no"))  # fmt: skip


def after(definition: WorkflowDefinition, **states: str) -> NextSteps:
    """The plan with these states, written as `step="succeeded"` or `step="succeeded:yes"` for a condition."""
    statuses = {}
    for name, text in states.items():
        state, _, branch = text.partition(":")
        statuses[name] = StepStatus(state, branch or None)  # type: ignore[arg-type]
    return plan_next(definition, statuses)


def test_a_run_starts_with_the_steps_that_wait_for_nothing():
    assert plan_next(EXAMPLE, {}) == NextSteps(start=("sales",), skip={}, run="running")
    two = workflow(data("a"), data("b"), approval("c", "a", "b"))
    assert plan_next(two, {}).start == ("a", "b")


def test_a_step_in_progress_is_not_started_again():
    assert after(EXAMPLE, sales="running") == NextSteps(start=(), skip={}, run="running")


def test_the_example_waits_for_a_person_and_then_sends():
    done = {"sales": "succeeded", "revenue_by_month": "succeeded", "big_drop": "succeeded:yes"}
    assert after(EXAMPLE, **done).start == ("approve",)
    assert after(EXAMPLE, **done, approve="waiting") == NextSteps(start=(), skip={}, run="waiting")
    assert after(EXAMPLE, **done, approve="succeeded").start == ("notify",)
    assert after(EXAMPLE, **done, approve="succeeded", notify="succeeded").run == "succeeded"


def test_the_example_ends_quietly_when_there_is_no_drop():
    plan = after(EXAMPLE, sales="succeeded", revenue_by_month="succeeded", big_drop="succeeded:no")
    assert plan == NextSteps(
        start=(), skip={"approve": "branch_not_taken", "notify": "branch_not_taken"}, run="succeeded"
    )


# ---------------------------------------------------------------- parallel steps and joins


def test_parallel_steps_start_together_and_the_join_waits_for_both():
    assert after(DIAMOND, data="succeeded").start == ("left", "right")
    assert after(DIAMOND, data="succeeded", left="succeeded", right="running").start == ()
    assert after(DIAMOND, data="succeeded", left="succeeded", right="succeeded").start == ("join",)


@pytest.mark.parametrize(("answer", "states"), [("yes", {"treat": "succeeded"}), ("no", {"treat": "skipped"})])
def test_a_join_after_a_condition_runs_on_either_branch(answer, states):
    assert after(CHOICE, data="succeeded", choice=f"succeeded:{answer}", **states).start == ("done",)


def test_a_skip_and_what_it_makes_ready_come_in_one_plan():
    plan = after(CHOICE, data="succeeded", choice="succeeded:no")
    assert plan == NextSteps(start=("done",), skip={"treat": "branch_not_taken"}, run="running")


def test_the_join_waits_for_the_branch_that_was_taken():
    assert after(CHOICE, data="succeeded", choice="succeeded:yes") == NextSteps(("treat",), {}, "running")
    assert after(CHOICE, data="succeeded", choice="succeeded:yes", treat="waiting") == NextSteps((), {}, "waiting")


def test_a_step_that_can_start_counts_more_than_one_that_waits():
    assert after(DIAMOND, data="succeeded", left="waiting") == NextSteps(("right",), {}, "running")
    assert after(DIAMOND, data="succeeded", left="waiting", right="running").run == "running"


def test_a_condition_without_an_outcome_is_a_defect():
    with pytest.raises(ValueError, match="without an outcome"):
        after(CHOICE, data="succeeded", choice="succeeded")


# ---------------------------------------------------------------- failures and rejections


def test_a_failure_stops_what_is_below_and_nothing_else():
    definition = workflow(
        data(), approval("bad", "data"), approval("below", "bad"), approval("good", "data"), approval("next", "good"),
        approval("join", "below", "next"),
    )  # fmt: skip
    plan = after(definition, data="succeeded", bad="failed", good="succeeded")
    assert plan.start == ("next",)
    # The join is far below the failure. The step next to it leads there too, and must not start it.
    assert plan.skip == {"below": "earlier_step_failed", "join": "earlier_step_failed"}
    assert plan.run == "running"
    ended = after(
        definition, data="succeeded", bad="failed", good="succeeded", below="skipped", join="skipped", next="succeeded"
    )
    assert ended == NextSteps(start=(), skip={}, run="failed")


def test_a_failed_condition_takes_neither_branch():
    plan = after(CHOICE, data="succeeded", choice="failed")
    assert plan == NextSteps((), {"treat": "earlier_step_failed", "done": "earlier_step_failed"}, "failed")


def test_a_rejected_approval_stops_its_followers_without_failing_the_run():
    plan = after(DIAMOND, data="succeeded", left="cancelled", right="running")
    assert plan.skip == {"join": "earlier_step_cancelled", "last": "earlier_step_cancelled"}
    assert plan.run == "running"
    assert after(DIAMOND, data="succeeded", left="cancelled", right="succeeded").run == "cancelled"


def test_a_failure_counts_more_than_a_rejection():
    plan = after(DIAMOND, data="succeeded", left="cancelled", right="failed")
    assert plan.skip == {"join": "earlier_step_failed", "last": "earlier_step_failed"}
    assert plan.run == "failed"


# ---------------------------------------------------------------- retry


def test_retry_resets_the_failed_step_and_everything_below_it():
    statuses = {
        "data": StepStatus("succeeded"),
        "left": StepStatus("failed"),
        "right": StepStatus("succeeded"),
        "join": StepStatus("skipped"),
        "last": StepStatus("skipped"),
    }
    reset = steps_to_retry(DIAMOND, statuses)
    assert reset == ("left", "join", "last")
    statuses |= dict.fromkeys(reset, StepStatus())
    assert plan_next(DIAMOND, statuses) == NextSteps(start=("left",), skip={}, run="running")


def test_retry_does_not_ask_again_what_a_person_rejected():
    statuses = {name: StepStatus(state) for name, state in [("left", "cancelled"), ("right", "failed")]}  # type: ignore[arg-type]
    statuses |= {"data": StepStatus("succeeded"), "join": StepStatus("skipped"), "last": StepStatus("skipped")}
    reset = steps_to_retry(DIAMOND, statuses)
    assert reset == ("right", "join", "last")
    statuses |= dict.fromkeys(reset, StepStatus()) | {"right": StepStatus("succeeded")}
    assert plan_next(DIAMOND, statuses).run == "cancelled"


def test_nothing_to_retry_after_a_success():
    assert steps_to_retry(DIAMOND, {name: StepStatus("succeeded") for name in ("data", "left", "right")}) == ()


# ---------------------------------------------------------------- random workflows


def random_workflow(rng: random.Random) -> WorkflowDefinition:
    steps: list[dict[str, Any]] = [data()]
    for number in range(1, rng.randint(2, 14)):
        needs = []
        for earlier in rng.sample(steps, k=min(len(steps), rng.choice((0, 1, 1, 1, 2, 3)))):
            needs.append(earlier["id"] + (f":{rng.choice(('yes', 'no'))}" if earlier["type"] == "condition" else ""))
        conditions = sum(item["type"] == "condition" for item in steps)
        steps.append(
            condition(f"s{number}", *needs or ["data"])
            if conditions < 6 and rng.random() < 0.35
            else approval(f"s{number}", *needs)
        )
    rng.shuffle(steps)  # the order of the list has no meaning
    return workflow(*steps)


class Simulation:
    """An engine without a database: it obeys the plan and lets steps end in a random order."""

    def __init__(self, rng: random.Random, definition: WorkflowDefinition, failures: float) -> None:
        self.rng, self.definition, self.failures = rng, definition, failures
        self.types = {step.id: step.type for step in definition.steps}
        self.needs = {step.id: step.needs for step in definition.steps}
        self.above = ancestors(parents(definition.steps))
        self.statuses: dict[str, StepStatus] = {}
        self.started: list[str] = []

    def run(self) -> NextSteps:
        for _ in range(2 * len(self.types) + 1):
            plan = plan_next(self.definition, self.statuses)
            assert plan_next(self.definition, self.statuses) == plan  # nothing but the states counts
            assert not set(plan.start) & set(plan.skip)
            for name in plan.skip:
                assert self.state(name) == "pending"
                self.statuses[name] = StepStatus("skipped")
            for name in plan.start:
                self.start(name)
            open_steps = [name for name, status in self.statuses.items() if status.state in ("running", "waiting")]
            if not open_steps:
                return plan
            assert plan.run in ("running", "waiting")
            self.finish(self.rng.choice(open_steps))
        raise AssertionError("the run did not end")

    def state(self, name: str) -> StepState:
        return self.statuses.get(name, StepStatus()).state

    def start(self, name: str) -> None:
        assert self.state(name) == "pending"
        assert name not in self.started, "a step ran twice"
        assert all(self.state(need.step) in ("succeeded", "skipped") for need in self.needs[name])
        assert not {self.state(other) for other in self.above[name]} & {"failed", "cancelled"}
        if self.needs[name]:
            assert any(
                self.state(need.step) == "succeeded" and self.statuses[need.step].branch == need.branch
                for need in self.needs[name]
            )
        self.started.append(name)
        self.statuses[name] = StepStatus("running" if self.types[name] == "condition" else "waiting")

    def finish(self, name: str) -> None:
        draw = self.rng.random()
        if draw < self.failures:
            self.statuses[name] = StepStatus("failed")
        elif draw < 1.5 * self.failures and self.types[name] == "approval":
            self.statuses[name] = StepStatus("cancelled")
        else:
            branch = self.rng.choice(("yes", "no")) if self.types[name] == "condition" else None
            self.statuses[name] = StepStatus("succeeded", branch)  # type: ignore[arg-type]


@pytest.mark.parametrize("failures", [0.0, 0.1, 0.4])
def test_every_random_run_ends_without_a_repeated_or_a_forbidden_step(failures):
    rng = random.Random(f"planning {failures}")
    ends = set()
    for _ in range(300):
        definition = random_workflow(rng)
        # Its order is sound. A condition may test the first step without waiting for it, which planning ignores.
        assert {problem.code for problem in validate(definition).errors} <= {"may_not_have_run"}
        simulation = Simulation(rng, definition, failures)
        plan = simulation.run()

        states = {simulation.state(name) for name in simulation.types}
        assert states <= FINISHED
        assert plan.run == ("failed" if "failed" in states else "cancelled" if "cancelled" in states else "succeeded")
        ends.add(plan.run)
        if plan.run != "failed":
            continue

        # Retry until it works: what succeeded is kept, everything else that failed or waited runs.
        kept = {name for name in simulation.types if simulation.state(name) == "succeeded"}
        reset = steps_to_retry(definition, simulation.statuses)
        assert reset and not kept & set(reset)
        simulation.statuses |= dict.fromkeys(reset, StepStatus())
        simulation.started, simulation.failures = [], 0.0
        assert simulation.run().run == ("cancelled" if "cancelled" in states else "succeeded")
        assert not kept & set(simulation.started)
    assert ends == ({"succeeded"} if failures == 0 else {"succeeded", "failed", "cancelled"})
