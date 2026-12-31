"""What a workflow may contain, and what validation says about one that would not work."""

from __future__ import annotations

import json
import random
import uuid
from itertools import product
from typing import Any, get_args

import pytest
from pydantic import ValidationError

from app.workflows.definition import MAX_CONDITIONS, MAX_STEPS, WorkflowDefinition
from app.workflows.graph import in_order
from app.workflows.planning import StepStatus, plan_next
from app.workflows.validation import ProblemCode, validate
from tests.workflow_examples import (
    DATABASE_ID,
    DATASET_ID,
    SALES_ALERT,
    WEBHOOK_ID,
    approval,
    condition,
    data,
    sales_alert,
    step,
    workflow,
)


def parse(value: dict[str, Any]) -> WorkflowDefinition:
    return WorkflowDefinition.model_validate(value)


def codes(value: dict[str, Any], **options: Any) -> list[tuple[str, str | None, str | None]]:
    result = validate(parse(value), **options)
    return [(problem.code, problem.step, problem.field) for problem in result.errors + result.warnings]


# ---------------------------------------------------------------- shape


def test_the_example_is_valid_and_survives_storage_as_json():
    definition = parse(SALES_ALERT)
    result = validate(definition, connections={uuid.UUID(WEBHOOK_ID): "webhook"})
    assert result.ok and result.warnings == []
    stored = json.loads(json.dumps(definition.model_dump(mode="json")))
    assert parse(stored) == definition
    assert WorkflowDefinition.model_validate_json(definition.model_dump_json()) == definition


@pytest.mark.parametrize(
    "value",
    [
        {**SALES_ALERT, "owner": "alice"},
        sales_alert(sales={"colour": "red"}),
        sales_alert(sales={"config": {"source": "dataset", "dataset_id": DATASET_ID, "path": "/etc/passwd"}}),
        sales_alert(sales={"config": {"source": "file", "path": "/etc/passwd"}}),
        sales_alert(sales={"type": "python"}),
        sales_alert(notify={"needs": [{"step": "approve", "when": "always"}]}),
        sales_alert(
            step("transform", "t", input="sales", operations=[{"op": "filter", "filters": [{"column": "a", "op": "eq", "x": 1}]}])
        ),
        sales_alert(step("transform", "t", input="sales", operations=[{"op": "query", "text": "a > 1"}])),
        {**SALES_ALERT, "format": 2},
    ],
)  # fmt: skip
def test_unknown_fields_types_and_formats_are_refused(value):
    with pytest.raises(ValidationError):
        parse(value)


@pytest.mark.parametrize(
    "step_id", ["", "Sales", "1st", "_x", "__class__", "a-b", "a.b", "a b", "a\n", "é", "a" * 41, "{{a}}"]
)
def test_step_ids_are_simple_names(step_id):
    with pytest.raises(ValidationError):
        parse(sales_alert(sales={"id": step_id}))


def test_there_are_limits():
    with pytest.raises(ValidationError):
        workflow(*[data(f"s{i}") for i in range(MAX_STEPS + 1)])
    with pytest.raises(ValidationError, match="at most 10 conditions"):
        workflow(data(), *[condition(f"c{i}", "data") for i in range(MAX_CONDITIONS + 1)])
    with pytest.raises(ValidationError):
        parse(sales_alert(notify={"name": "x" * 81}))
    with pytest.raises(ValidationError):
        parse(sales_alert(approve={"config": {"message": "x" * 4001}}))
    many = [f"value {i:010}" for i in range(20_000)]
    filters = [{"column": "a", "op": "in", "value": many}]
    with pytest.raises(ValidationError, match="too large"):
        parse(sales_alert(step("transform", "t", input="sales", operations=[{"op": "filter", "filters": filters}])))


def test_text_and_numbers_that_cannot_be_stored_are_removed_or_refused():
    definition = parse(sales_alert(approve={"name": " Approve\n it\x00 ", "config": {"message": "a\x00b\nc"}}))
    approve = next(item for item in definition.steps if item.id == "approve")
    assert approve.name == "Approve it"
    assert approve.config.model_dump() == {"message": "ab\nc"}

    email = sales_alert(notify={"config": {"channel": "email", "subject": "Alert\r\nBcc: x@example.com"}})
    assert parse(email).model_dump()["steps"][4]["config"]["subject"] == "Alert Bcc: x@example.com"

    def args(value: Any) -> dict[str, Any]:
        return sales_alert(revenue_by_month={"config": {"input": "sales", "tool": "x", "args": {"a\x00": value}}})

    assert parse(args("b\x00")).model_dump()["steps"][1]["config"]["args"] == {"a": "b"}
    deep: list[Any] = []
    for _ in range(500):
        deep = [deep]
    # PostgreSQL gives 1e16 back as a whole number, which was then too large to be read again.
    for value in (float("nan"), float("inf"), 10**400, 1e16, -1e16, deep):
        with pytest.raises(ValidationError):
            parse(args(value))
    assert parse(args(9e15)).model_dump()["steps"][1]["config"]["args"] == {"a": 9e15}


# ---------------------------------------------------------------- validation, one bad definition per code


def with_config(step_id: str, **config: Any) -> dict[str, Any]:
    current = next(item for item in SALES_ALERT["steps"] if item["id"] == step_id)["config"]
    return sales_alert(**{step_id: {"config": {**current, **config}}})


def with_operation(**operation: Any) -> dict[str, Any]:
    return sales_alert(step("transform", "clean", "sales", input="sales", operations=[operation]))


SQL = {"source": "postgresql", "connection_id": DATABASE_ID, "sql": "SELECT * FROM orders"}
CONNECTIONS = {uuid.UUID(WEBHOOK_ID): "webhook", uuid.UUID(DATABASE_ID): "postgresql"}
SETUP_ID = "5d1c0a52-6b77-4c1e-9e0f-3a2b8d4c7e10"
SETUPS = {uuid.UUID(SETUP_ID)}

BAD_DEFINITIONS: list[tuple[ProblemCode, str | None, str | None, dict[str, Any]]] = [
    ("no_steps", None, None, {"steps": []}),
    ("duplicate_step", "notify", None, sales_alert(step("deliver", "notify", "approve", channel="webhook", connection_id=WEBHOOK_ID, message="Hi"))),
    ("unknown_step", "notify", "needs[0].step", sales_alert(notify={"needs": [{"step": "approved"}]})),
    ("unknown_step", "big_drop", "config.path", with_config("big_drop", path="revenue.values.last_value")),
    ("unknown_step", "revenue_by_month", "config.input", with_config("revenue_by_month", input="orders")),
    ("duplicate_need", "notify", "needs[1]", sales_alert(notify={"needs": [{"step": "approve"}, {"step": "approve"}]})),
    ("loop", "sales", "needs", sales_alert(sales={"needs": [{"step": "notify"}]})),
    ("loop", "notify", "needs", sales_alert(notify={"needs": [{"step": "notify"}]})),
    ("loop", "first", "needs", sales_alert(approval("first", "sales", "second"), approval("second", "first"))),
    ("missing_branch", "approve", "needs[0].branch", sales_alert(approve={"needs": [{"step": "big_drop"}]})),
    ("branch_without_condition", "notify", "needs[0].branch", sales_alert(notify={"needs": [{"step": "approve", "branch": "yes"}]})),
    # On the other branch, later, at the same time, or the step itself.
    ("may_not_have_run", "calm", "config.message", sales_alert(approval("calm", "big_drop:no", message="{{ approve.values.comment }}"))),
    ("may_not_have_run", "big_drop", "config.path", with_config("big_drop", path="approve.values.comment")),
    ("may_not_have_run", "ask", "config.message", sales_alert(approval("ask", "sales", message="{{ revenue_by_month.values.last_value }}"))),
    ("may_not_have_run", "approve", "config.message", with_config("approve", message="{{ approve.values.comment }}")),
    ("wrong_kind", "clean", "config.input", sales_alert(step("transform", "clean", "big_drop:yes", input="big_drop", operations=[{"op": "select", "columns": ["a"]}]))),
    ("wrong_kind", "clean", "config.input", sales_alert(step("transform", "clean", "revenue_by_month", input="revenue_by_month", operations=[{"op": "select", "columns": ["a"]}]))),
    ("wrong_kind", "approve", "config.message", with_config("approve", message="{{ big_drop.table[1].x }}")),
    ("wrong_kind", "big_drop", "config.step", sales_alert(big_drop={"config": {"check": "figures_checked", "step": "sales"}})),
    ("unknown_value", "big_drop", "config.path", with_config("big_drop", path="sales.values.row_count")),
    ("invalid_path", "big_drop", "config.path", with_config("big_drop", path="revenue_by_month.__class__")),
    ("invalid_path", "notify", "config.message", with_config("notify", message="{{ 1 + 1 }}")),
    ("unclosed_placeholder", "notify", "config.message", with_config("notify", message="Total {{ sales.values.rows }")),
    ("value_not_allowed", "sales", "config.sql", sales_alert(sales={"config": {**SQL, "sql": "SELECT {{ approve.values.comment }}"}})),
    ("missing_setting", "sales", "config.dataset_id", sales_alert(sales={"config": {"source": "dataset"}})),
    ("missing_setting", "sales", "config.name", sales_alert(sales={"config": {"source": "newest_dataset", "name": " "}})),
    ("missing_setting", "sales", "config.url", sales_alert(sales={"config": {"source": "url"}})),
    ("missing_setting", "sales", "config.sql", sales_alert(sales={"config": {**SQL, "sql": ""}})),
    ("missing_setting", "revenue_by_month", "config.input", with_config("revenue_by_month", input=None)),
    ("missing_setting", "revenue_by_month", "config.tool", with_config("revenue_by_month", tool="")),
    ("missing_setting", "clean", "config.operations", sales_alert(step("transform", "clean", "sales", input="sales"))),
    ("missing_setting", "clean", "config.operations[0].filters", with_operation(op="filter")),
    ("missing_setting", "clean", "config.operations[0].name", with_operation(op="calculate", expression="units * 2")),
    ("missing_setting", "clean", "config.operations[0].columns", with_operation(op="select")),
    ("missing_setting", "clean", "config.operations[0].group_by", with_operation(op="aggregate", metrics=[{"column": "revenue", "agg": "sum"}])),
    ("missing_setting", "clean", "config.operations[0].metrics", with_operation(op="aggregate", group_by=["region"])),
    ("missing_setting", "ask", "config.question", sales_alert(step("analyse", "ask", "sales", input="sales", question=" "))),
    ("missing_setting", "big_drop", "config.path", with_config("big_drop", path="")),
    ("missing_setting", "big_drop", "config.value", with_config("big_drop", value=None)),
    ("missing_setting", "big_drop", "config.step", sales_alert(big_drop={"config": {"check": "figures_checked"}})),
    ("missing_setting", "approve", "config.message", with_config("approve", message="  ")),
    ("missing_connection", "notify", "config.connection_id", with_config("notify", connection_id=None)),
    ("missing_connection", "notify", "config.connection_id", with_config("notify", connection_id=DATASET_ID)),
    ("missing_connection", "sales", "config.connection_id", sales_alert(sales={"config": {**SQL, "connection_id": None}})),
    ("wrong_connection", "notify", "config.connection_id", with_config("notify", connection_id=DATABASE_ID)),
    ("missing_setup", "ask", "config.setup_id", sales_alert(step("analyse", "ask", "sales", input="sales", question="Which region leads?", setup_id=DATASET_ID))),
    ("invalid_url", "sales", "config.url", sales_alert(sales={"config": {"source": "url", "url": "file:///etc/passwd"}})),
    ("invalid_url", "sales", "config.url", sales_alert(sales={"config": {"source": "url", "url": "https://user:secret@example.com/a.csv"}})),
    ("invalid_url", "sales", "config.url", sales_alert(sales={"config": {"source": "url", "url": "http://[::1"}})),
    ("invalid_operation", "clean", "config.operations[0].filters[0]", with_operation(op="filter", filters=[{"column": "units", "op": "between", "value": 3}])),
    ("invalid_operation", "clean", "config.operations[0].columns", with_operation(op="select", columns=["units", "units"])),
    ("invalid_expression", "clean", "config.operations[0].expression", with_operation(op="calculate", name="x", expression="units.__class__")),
    ("invalid_expression", "clean", "config.operations[0].expression", with_operation(op="calculate", name="x", expression="units + 1 / 0")),
    ("invalid_arguments", "revenue_by_month", "config.tool", with_config("revenue_by_month", tool="run_batch")),
    ("invalid_arguments", "revenue_by_month", "config.args.value_column", with_config("revenue_by_month", args={"date_column": "order_date"})),
    ("invalid_arguments", "revenue_by_month", "config.args.path", with_config("revenue_by_month", args={"date_column": "a", "value_column": "b", "path": "/etc/passwd"})),
    ("invalid_arguments", "revenue_by_month", "config.args.filters[0]", with_config("revenue_by_month", args={"date_column": "a", "value_column": "b", "filters": [{"column": "c", "op": "gt"}]})),
    ("invalid_comparison", "big_drop", "config.value", with_config("big_drop", value="ten")),
]  # fmt: skip


@pytest.mark.parametrize(
    ("code", "step_id", "field", "value"), BAD_DEFINITIONS, ids=[f"{i}-{case[0]}" for i, case in enumerate(BAD_DEFINITIONS)]
)  # fmt: skip
def test_each_problem_is_found_alone(code, step_id, field, value):
    """Exactly the planted problem: a mistake must not bring others with it that the user did not make."""
    assert codes(value, connections=CONNECTIONS, setups=SETUPS) == [(code, step_id, field)]


def test_a_setup_of_the_analyst_is_only_checked_against_the_owners_set_ups():
    ask = step("analyse", "ask", "sales", input="sales", question="Which region leads?", setup_id=SETUP_ID)
    assert codes(sales_alert(ask), connections=CONNECTIONS, setups=SETUPS) == []
    assert codes(sales_alert(ask), connections=CONNECTIONS, setups=set()) == [
        ("missing_setup", "ask", "config.setup_id")
    ]
    # Without them nothing can be said about it, as for a connection.
    assert codes(sales_alert(ask), connections=CONNECTIONS) == []


def test_steps_after_a_loop_never_run():
    value = sales_alert(approval("first", "second"), approval("second", "first"), approval("last", "second"))
    assert codes(value) == [("loop", "first", "needs"), ("never_runs", "last", "needs")]
    assert "'First', 'Second'" in validate(parse(value)).errors[0].message


def test_every_code_has_an_example():
    tested_apart = {"never_runs", "condition_without_effect", "unreviewed_outside_data"}
    assert {case[0] for case in BAD_DEFINITIONS} | tested_apart == set(get_args(ProblemCode))


def test_all_problems_are_returned_with_sentences():
    value = sales_alert(
        sales={"config": {"source": "dataset"}},
        big_drop={"needs": [{"step": "nothing"}]},
        notify={"config": {"channel": "slack", "message": "{{ a.values.b }} {{ nonsense }} {{ open"}},
    )
    result = validate(parse(value))
    assert [(problem.code, problem.step) for problem in result.errors] == [
        ("missing_setting", "sales"),
        ("unknown_step", "big_drop"),
        ("missing_connection", "notify"),
        ("unclosed_placeholder", "notify"),
        ("unknown_step", "notify"),
        ("invalid_path", "notify"),
        ("never_runs", "approve"),
        ("never_runs", "notify"),
    ]
    for problem in result.errors:
        assert problem.message[0].isupper() or problem.message[0] == "'"
        assert problem.message.endswith(".")
        assert not {"None", "Traceback", "ValidationError"} & set(problem.message.split())


@pytest.mark.parametrize(
    ("value", "advice"),
    [
        (with_config("big_drop", path="approve.values.comment"), "runs later"),
        (sales_alert(approval("calm", "big_drop:no", message="{{ approve.values.comment }}")), "other side of a condition"),
        (sales_alert(approval("ask", "sales", message="{{ revenue_by_month.values.x }}")), "Connect 'Revenue per month'"),
        (sales_alert(approval("after", "approve", "big_drop:no", message="{{ approve.values.comment }}")), "may have been skipped"),
    ],
)  # fmt: skip
def test_the_advice_fits_the_reason(value, advice):
    """Connecting a step that runs later would only make a loop."""
    assert advice in validate(parse(value)).errors[0].message


def test_connections_are_compared_only_when_they_are_given():
    assert validate(parse(with_config("notify", connection_id=DATASET_ID))).ok


def test_braces_that_are_not_a_path_are_left_alone_in_sql():
    sql = {**SQL, "sql": "SELECT '{{1,2},{3,4}}'::int[][]"}
    assert codes(sales_alert(sales={"config": sql}), connections=CONNECTIONS) == []


# ---------------------------------------------------------------- certain to have run


def test_a_value_from_before_the_condition_can_be_used_after_the_join():
    joined = approval("after", "approve", "big_drop:no", message="{{ sales.values.rows }} {{ big_drop.values.result }}")
    assert codes(sales_alert(joined)) == []


def test_after_the_join_a_value_from_one_branch_is_uncertain():
    joined = approval("after", "approve", "big_drop:no", message="{{ approve.values.comment }}")
    assert codes(sales_alert(joined)) == [("may_not_have_run", "after", "config.message")]


def test_parallel_steps_without_a_condition_are_both_certain_after_their_join():
    joined = approval("after", "left", "right", message="{{ left.values.comment }} {{ right.values.comment }}")
    definition = workflow(data(), approval("left", "data"), approval("right", "data"), joined)
    assert validate(definition).ok


def test_certainty_agrees_with_what_planning_does():
    """For random workflows: a value may be used exactly when every possible run has it by then."""
    rng = random.Random(7)
    seen = {True: 0, False: 0}
    for _ in range(60):
        steps = random_steps(rng, rng.randint(3, 7), conditions=3)
        definition = workflow(*steps)
        choices = [item["id"] for item in steps if item["type"] == "condition"]
        runs = [
            succeeded(definition, dict(zip(choices, answers, strict=True)))
            for answers in product(("yes", "no"), repeat=len(choices))
        ]
        reader = rng.choice([item for item in steps[1:] if item["type"] == "approval"] or [None])
        if reader is None:
            continue
        for source in steps:
            name = {"get_data": "rows", "condition": "result", "approval": "comment"}[source["type"]]
            reader["config"] = {"message": f"{{{{ {source['id']}.values.{name} }}}}"}
            allowed = validate(workflow(*steps)).ok
            before = {item["id"] for item in steps[: steps.index(reader)]}
            always = source["id"] in before and all(source["id"] in ran for ran in runs if reader["id"] in ran)
            waited_for = source["id"] in ancestors_of(steps, reader["id"])
            assert allowed == (always and waited_for), (steps, source["id"], reader["id"])
            seen[allowed] += 1
    assert min(seen.values()) > 50


def random_steps(rng: random.Random, count: int, conditions: int) -> list[dict[str, Any]]:
    steps = [data()]
    for number in range(1, count):
        needs = []
        for earlier in rng.sample(steps, k=rng.randint(1, min(3, len(steps)))):
            needs.append(earlier["id"] + (f":{rng.choice(('yes', 'no'))}" if earlier["type"] == "condition" else ""))
        left = conditions - sum(item["type"] == "condition" for item in steps)
        make = condition if left and rng.random() < 0.5 else approval
        steps.append(make(f"s{number}", *needs))
    return steps


def ancestors_of(steps: list[dict[str, Any]], step_id: str) -> set[str]:
    by_id = {item["id"]: item for item in steps}
    found: set[str] = set()
    todo = [step_id]
    while todo:
        for need in by_id[todo.pop()]["needs"]:
            if need["step"] not in found:
                found.add(need["step"])
                todo.append(need["step"])
    return found


def succeeded(definition: WorkflowDefinition, answers: dict[str, str]) -> set[str]:
    """The steps that run when nothing fails and the conditions give these answers."""
    statuses: dict[str, StepStatus] = {}
    while True:
        plan = plan_next(definition, statuses)
        statuses |= {name: StepStatus("skipped") for name in plan.skip}
        if not plan.start:
            return {name for name, status in statuses.items() if status.state == "succeeded"}
        statuses |= {name: StepStatus("succeeded", answers.get(name)) for name in plan.start}  # type: ignore[arg-type]


# ---------------------------------------------------------------- conditions without effect


def without_effect(step_id: str) -> list[tuple[str, str, str]]:
    return [("condition_without_effect", step_id, "needs")]


def test_a_condition_next_to_a_step_that_always_runs_decides_nothing():
    check = condition("full", "data")
    assert codes({"steps": [data(), check, approval("ask", "full:yes")]}) == []

    both = {"steps": [data(), check, approval("ask", "full:yes", "data")]}
    assert codes(both) == without_effect("ask")
    result = validate(parse(both))
    assert result.ok, "it can be published"
    assert result.warnings[0].message == (
        "'Ask' runs whatever 'Full' decides. It waits for several steps, and one that leads to it is enough. "
        "Let it wait for the condition alone, or put the conditions one after the other."
    )


def test_a_condition_that_was_added_beside_another_one_without_a_step_for_its_yes():
    # "Also ask me when rows are repeated": the new condition is there, and nothing asks because of it.
    gate = [data(), condition("gaps", "data"), approval("ask", "gaps:yes")]
    assert codes({"steps": [*gate, approval("go", "gaps:no", "ask")]}) == []
    beside = [*gate, condition("repeated", "data"), approval("go", "gaps:no", "repeated:no", "ask")]
    assert codes({"steps": beside}) == without_effect("go")

    chained = [data(), condition("gaps", "data"), condition("repeated", "gaps:no")]
    asks = [approval("ask", "gaps:yes", "repeated:yes"), approval("go", "repeated:no", "ask")]
    assert codes({"steps": [*chained, *asks]}) == []


def test_two_branches_that_meet_again_are_no_condition_without_effect():
    detour = [data(), condition("full", "data"), approval("ask", "full:yes")]
    assert codes({"steps": [*detour, approval("after", "ask", "full:no")]}) == []
    assert codes({"steps": [*detour, approval("after", "ask", "full:yes")]}) == [], "said twice, and it still decides"


def test_a_condition_without_effect_is_what_planning_makes_of_it():
    """For random workflows: the warning comes exactly when the branch changes nothing in any possible run."""
    rng = random.Random(11)
    seen = {True: 0, False: 0}
    for _ in range(300):
        steps = random_steps(rng, rng.randint(3, 7), conditions=3)
        choices = [item["id"] for item in steps if item["type"] == "condition"]
        answers = [dict(zip(choices, given, strict=True)) for given in product(("yes", "no"), repeat=len(choices))]
        warned = {step_id for code, step_id, _field in codes({"steps": steps}) if code == "condition_without_effect"}
        for item in steps:
            idle = False
            runs = [item["id"] in succeeded(workflow(*steps), given) for given in answers]
            for need in [need for need in item["needs"] if need["branch"] and len(item["needs"]) > 1]:
                other = {**item, "needs": [kept for kept in item["needs"] if kept != need]}
                less = workflow(*[other if step is item else step for step in steps])
                flipped = [
                    {**given, need["step"]: "no" if given[need["step"]] == "yes" else "yes"} for given in answers
                ]
                idle |= runs == [item["id"] in succeeded(less, given) for given in answers] and runs == [
                    item["id"] in succeeded(workflow(*steps), given) for given in flipped
                ]
            assert (item["id"] in warned) == idle, (steps, item["id"])
            if any(need["branch"] for need in item["needs"]) and len(item["needs"]) > 1:
                seen[idle] += 1
    assert min(seen.values()) > 20


# ---------------------------------------------------------------- outside data


def outside(*between: dict[str, Any], sends_after: tuple[str, ...], source: dict[str, Any] | None = None) -> dict[str, Any]:  # fmt: skip
    return {
        "steps": [
            {**data("web"), "config": source or {"source": "url", "url": "https://example.com/sales.csv"}},
            step("transform", "clean", "web", input="web", operations=[{"op": "select", "columns": ["a"]}]),
            step("analyse", "ask", "clean", input="clean", question="What changed?"),
            *between,
            step("deliver", "send", *sends_after, channel="webhook", connection_id=WEBHOOK_ID, message="Done"),
        ]
    }


WARNING = [("unreviewed_outside_data", "send", "needs")]


@pytest.mark.parametrize("source", [None, SQL])
def test_outside_data_an_analysis_and_a_delivery_ask_for_an_approval(source):
    value = outside(sends_after=("ask",), source=source)
    result = validate(parse(value))
    assert result.ok
    assert [(item.code, item.step, item.field) for item in result.warnings] == WARNING
    assert "approval step" in result.warnings[0].message


def test_an_approval_in_between_settles_it():
    assert codes(outside(approval("check", "ask"), sends_after=("check",))) == []
    # Next to a direct connection as well: the delivery waits for the answer.
    assert codes(outside(approval("check", "ask"), sends_after=("ask", "check"))) == []


def test_an_approval_that_can_be_passed_by_does_not():
    figures = step("condition", "sure", "ask", check="figures_checked", step="ask")
    assert codes(outside(figures, approval("check", "sure:no"), sends_after=("check", "sure:yes"))) == WARNING
    assert codes(outside(approval("check", "clean"), sends_after=("ask", "check"))) == WARNING


def test_own_data_needs_no_approval():
    assert codes(outside(sends_after=("ask",), source={"source": "dataset", "dataset_id": DATASET_ID})) == []


# ---------------------------------------------------------------- order


def test_steps_are_put_in_order_and_loops_are_refused():
    definition = workflow(approval("c", "b"), approval("b", "a"), approval("a"))
    assert [item.id for item in in_order(definition.steps)] == ["a", "b", "c"]
    # Where nothing decides between two steps, the one added first comes first, one step at a time:
    # "c" follows the step it waits for and does not fall behind "d", which was added after it.
    open_order = workflow(approval("a"), approval("c", "b"), approval("b", "a"), approval("d", "a"))
    assert [item.id for item in in_order(open_order.steps)] == ["a", "b", "c", "d"]
    with pytest.raises(ValueError, match="wait for each other"):
        in_order(workflow(approval("a", "b"), approval("b", "a")).steps)
