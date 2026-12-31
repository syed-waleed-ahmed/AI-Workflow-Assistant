"""Runs from start to end through the database: order, crashes, retries, cancelling, approvals, deliveries."""

from __future__ import annotations

import contextlib
import uuid
from collections import Counter
from collections.abc import Callable, Iterator
from datetime import datetime, timedelta
from typing import Any

import pandas as pd
import pytest
from sqlalchemy import event, select, update
from sqlalchemy.orm import Session

from app.connections.base import Message
from app.connections.details import Details
from app.core.db import get_session_factory, session_scope, utcnow
from app.core.exceptions import ConflictError, NotFoundError
from app.models import (
    Analysis,
    Dataset,
    Delivery,
    RunEvent,
    RunStart,
    StepRun,
    User,
    Workflow,
    WorkflowRun,
)
from app.services import dataset_service, workflow_service
from app.workers.analysis_worker import worker as analysis_worker
from app.workers.lease import LeaseLost
from app.workers.workflow_worker import HEAVY_STEPS, LIGHT_STEPS, WorkflowWorker
from app.workflows import engine, runners
from app.workflows.definition import WorkflowDefinition
from app.workflows.errors import OutcomeUnknown, StepError, TransientError
from app.workflows.templates import SAMPLE_DATASET, templates
from app.workflows.values import StepOutput
from tests.conftest import simple_draft
from tests.sample_figures import SAMPLE
from tests.test_workflow_templates import run as run_without_the_engine
from tests.workflow_examples import approval, condition, step, workflow


class Target(Details):
    kind: Any = "webhook"

    @property
    def target(self) -> str:
        return "example.com"


class Post:
    """Stands in for the services. `answers` are errors to raise before messages get through."""

    def __init__(self) -> None:
        self.sent: list[Message] = []
        self.answers: list[BaseException] = []
        self.on_send: Callable[[], None] = lambda: None

    def send(self, _details: Details, message: Message) -> None:
        self.on_send()
        if self.answers:
            raise self.answers.pop(0)
        self.sent.append(message)


@pytest.fixture
def post(monkeypatch) -> Post:
    fake = Post()
    monkeypatch.setattr(runners.delivery, "send", fake.send)
    monkeypatch.setattr(runners, "open_connection", lambda *_args: Target())
    return fake


@pytest.fixture
def owner(alice, sales_csv) -> dict[str, Any]:
    dataset_id = alice.upload(sales_csv).json()["id"]
    with session_scope() as db:
        user_id = db.scalar(select(User.id))
        parent = Workflow(user_id=user_id, name="Alert", draft={})
        db.add(parent)
        db.flush()
        return {"user_id": user_id, "workflow_id": parent.id, "dataset_id": dataset_id}


def sales(owner: dict[str, Any]) -> dict[str, Any]:
    return step("get_data", "sales", source="dataset", dataset_id=owner["dataset_id"])


def by_region(*needs: str, name: str = "by_region") -> dict[str, Any]:
    args = {"metrics": [{"column": "revenue", "agg": "sum"}], "group_by": ["region"]}
    return step("compute", name, *(needs or ("sales",)), input="sales", tool="aggregate", args=args)


def notify(*needs: str, name: str = "notify", message: str = "{{ by_region.table[first].region }} leads.") -> dict:
    return step("deliver", name, *needs, channel="webhook", connection_id=str(uuid.uuid4()), message=message)


def alert(owner: dict[str, Any]) -> WorkflowDefinition:
    return workflow(
        sales(owner),
        by_region(),
        condition("enough", "by_region", path="sales.values.rows"),
        approval("approve", "enough:yes", message="{{ sales.values.rows }} rows. Send?"),
        notify("approve"),
        notify("enough:no", name="too_few", message="Too few rows."),
    )


def start(owner: dict[str, Any], definition: WorkflowDefinition, version: int | None = 1) -> uuid.UUID:
    with session_scope() as db:
        run = engine.create_run(
            db,
            user_id=owner["user_id"],
            workflow_id=owner["workflow_id"],
            workflow_name="Alert",
            definition=definition,
            version=version,
            trigger="manual",
        )
        return run.id


def work(worker: WorkflowWorker | None = None) -> WorkflowWorker:
    """Do everything that can be done now, in one thread."""
    worker = worker or WorkflowWorker()
    while worker.collect_analyses() or worker.process_next(LIGHT_STEPS) or worker.process_next(HEAVY_STEPS):
        pass
    return worker


def due_now() -> None:
    with session_scope() as db:
        db.execute(update(StepRun).values(available_at=utcnow() - timedelta(seconds=1)))


def state(run_id: uuid.UUID) -> tuple[str, dict[str, str]]:
    with session_scope() as db:
        run = db.get(WorkflowRun, run_id)
        assert run is not None
        return run.status, {step.step_id: step.status for step in engine.steps_of(db, run_id)}


def step_row(run_id: uuid.UUID, step_id: str) -> StepRun:
    with session_scope() as db:
        return next(step for step in engine.steps_of(db, run_id) if step.step_id == step_id)


def answer(run_id: uuid.UUID, step_id: str = "approve", *, approve: bool = True, comment: str = "") -> None:
    row = step_row(run_id, step_id)
    with session_scope() as db:
        engine.decide(db, run_id, row.id, approve=approve, by="Alice", comment=comment)


def messages(run_id: uuid.UUID) -> list[str]:
    with session_scope() as db:
        return list(db.scalars(select(RunEvent.message).where(RunEvent.run_id == run_id).order_by(RunEvent.id)))


# ----------------------------------------------------------------------------- order


def test_a_run_waits_for_the_approval_and_then_sends(owner, post):
    run_id = start(owner, alert(owner))
    work()
    assert state(run_id) == (
        "waiting",
        {
            "sales": "succeeded",
            "by_region": "succeeded",
            "enough": "succeeded",
            "approve": "waiting",
            "notify": "pending",
            "too_few": "skipped",
        },
    )
    assert StepOutput.model_validate(step_row(run_id, "approve").output).message == "12 rows. Send?"
    assert post.sent == []

    answer(run_id, comment="Looks right")
    work()
    status, steps = state(run_id)
    assert status == "succeeded" and steps["notify"] == "succeeded"
    assert [message.text for message in post.sent] == ["NA leads."]
    with session_scope() as db:
        record = db.scalars(select(Delivery)).one()
        assert (record.status, record.target, str(record.id)) == ("sent", "example.com", post.sent[0].id)
    assert messages(run_id)[-1] == "The run is finished."
    assert "'Approve': Approved by Alice. Looks right" in messages(run_id)


def test_a_rejected_approval_sends_nothing_and_cannot_be_answered_twice(owner, post):
    run_id = start(owner, alert(owner))
    work()
    answer(run_id, approve=False)
    work()
    status, steps = state(run_id)
    assert (status, steps["approve"], steps["notify"]) == ("cancelled", "cancelled", "skipped")
    assert post.sent == []
    with pytest.raises(ConflictError):
        answer(run_id, approve=True)


def test_steps_that_do_not_wait_for_each_other_are_ready_together(owner, post):
    run_id = start(owner, workflow(sales(owner), by_region(), by_region(name="again"), notify("by_region", "again")))
    worker = WorkflowWorker()
    worker.process_next(HEAVY_STEPS)
    assert state(run_id)[1] == {"sales": "succeeded", "by_region": "queued", "again": "queued", "notify": "pending"}
    worker.process_next(HEAVY_STEPS)
    assert state(run_id)[1]["notify"] == "pending"
    work(worker)
    assert state(run_id)[0] == "succeeded" and len(post.sent) == 1


def test_a_run_lists_its_steps_in_the_order_in_which_they_run(owner, post):
    # Connected in another order than they were added, as the builder allows.
    run_id = start(owner, workflow(notify("by_region"), by_region(), sales(owner)))
    work()
    with session_scope() as db:
        shown = workflow_service.run_out(db, db.get_one(WorkflowRun, run_id))
        assert [item.step_id for item in shown.steps] == ["sales", "by_region", "notify"]
        assert shown.status == "succeeded"


def test_a_run_keeps_the_definition_it_was_started_with(owner, post):
    run_id = start(owner, alert(owner))
    with session_scope() as db:
        db.execute(update(Workflow).values(draft={"steps": []}, name="Renamed"))
    work()
    assert state(run_id)[0] == "waiting"


def test_a_test_run_sends_nothing(owner, post):
    run_id = start(owner, workflow(sales(owner), by_region(), notify("by_region")), version=None)
    work()
    output = StepOutput.model_validate(step_row(run_id, "notify").output)
    assert state(run_id)[0] == "succeeded"
    assert output.message == "NA leads." and "nothing was sent" in output.summary
    assert post.sent == []
    with session_scope() as db:
        assert db.scalars(select(Delivery)).all() == []


# ----------------------------------------------------------------------------- crashes


class Crash(BaseException):
    """The process ends here. Not an `Exception`, so that no handler of the worker can react to it."""


@pytest.fixture
def crash_at() -> Iterator[Callable[[int | None], Counter[str]]]:
    """Crash at the given commit of the worker: just before it or, for the next number, just after it."""
    passed: Counter[str] = Counter()
    target: list[int | None] = [None]

    def _hook(_session: Session) -> None:
        if target[0] is None:
            return
        passed["commits"] += 1
        if passed["commits"] == target[0]:
            target[0] = None
            passed["crashed"] += 1
            raise Crash()

    def _arm(number: int | None) -> Counter[str]:
        passed.clear()
        target[0] = number
        return passed

    factory = get_session_factory()
    event.listen(factory, "before_commit", _hook)
    event.listen(factory, "after_commit", _hook)
    yield _arm
    event.remove(factory, "before_commit", _hook)
    event.remove(factory, "after_commit", _hook)


def restart() -> WorkflowWorker:
    """A new process, some minutes later."""
    with session_scope() as db:
        db.execute(
            update(StepRun).where(StepRun.status == "running").values(heartbeat_at=utcnow() - timedelta(minutes=5))
        )
    worker = WorkflowWorker()
    worker.recover_stale()
    return worker


def test_a_crash_at_any_moment_repeats_no_finished_step_and_no_message(owner, post, crash_at, monkeypatch):
    done: Counter[str] = Counter()
    real_finish = engine.finish_step

    def _finish(db, run_id, step_name, lease, status, **values):
        real_finish(db, run_id, step_name, lease, status, **values)
        db.info["finished"] = step_name

    def _count(session: Session) -> None:
        if name := session.info.pop("finished", None):
            done[name] += 1

    monkeypatch.setattr(engine, "finish_step", _finish)
    event.listen(get_session_factory(), "after_commit", _count, insert=True)
    outcomes: Counter[str] = Counter()
    number = 0
    try:
        while True:
            number += 1
            done.clear()
            post.sent.clear()
            run_id = start(owner, workflow(sales(owner), by_region(), notify("by_region")))
            passed = crash_at(number)
            with contextlib.suppress(Crash):
                work()
            crashed = passed["crashed"]
            crash_at(None)
            work(restart())
            status, steps = state(run_id)
            assert max(done.values()) == 1, f"crash {number}: {done}"
            assert len(post.sent) <= 1, f"crash {number}"
            if status == "failed":
                # The one case that a person has to look at: the message had been recorded as leaving.
                assert steps == {"sales": "succeeded", "by_region": "succeeded", "notify": "failed"}
                with session_scope() as db:
                    record = db.scalar(select(Delivery).order_by(Delivery.created_at.desc()))
                    assert record is not None and record.status == "unknown"
                outcomes["unknown, sent" if post.sent else "unknown, not sent"] += 1
            else:
                assert status == "succeeded" and len(post.sent) == 1, f"crash {number}: {status} {steps}"
                outcomes["finished"] += 1
            if not crashed:
                break
    finally:
        event.remove(get_session_factory(), "after_commit", _count)
    assert number > 15
    assert outcomes["unknown, sent"] >= 1 and outcomes["unknown, not sent"] >= 1
    assert outcomes["finished"] > outcomes["unknown, sent"] + outcomes["unknown, not sent"]


def test_a_step_that_never_survives_fails_in_the_end(owner, monkeypatch):
    def _die(_task: runners.Task) -> runners.Result:
        raise Crash()

    monkeypatch.setattr(runners, "run", _die)
    run_id = start(owner, workflow(sales(owner)))
    worker = WorkflowWorker()
    for _ in range(3):
        with pytest.raises(Crash):
            worker.process_next(HEAVY_STEPS)
        worker = restart()
    assert state(run_id) == ("failed", {"sales": "failed"})
    assert "several times in a row" in (step_row(run_id, "sales").error or "")


def test_a_message_is_not_repeated_when_only_saving_the_result_failed(owner, post, monkeypatch):
    run_id = start(owner, workflow(sales(owner), by_region(), notify("by_region")))
    real_finish, calls = engine.finish_step, []

    def _finish(db, run_id, step_name, lease, status, **values):
        if step_name == "notify" and not calls:
            calls.append(step_name)
            raise RuntimeError("the database is away")
        real_finish(db, run_id, step_name, lease, status, **values)

    monkeypatch.setattr(engine, "finish_step", _finish)
    work()
    due_now()
    work()
    assert len(post.sent) == 1
    assert state(run_id)[0] == "failed" and "may have arrived" in (step_row(run_id, "notify").error or "")


def test_stopping_hands_back_a_running_step_and_the_old_worker_can_no_longer_write(owner, monkeypatch):
    run_id = start(owner, workflow(sales(owner), by_region()))
    worker, real_run = WorkflowWorker(), runners.run

    def _stopped_meanwhile(task: runners.Task) -> runners.Result:
        worker.stop()
        return real_run(task)

    monkeypatch.setattr(runners, "run", _stopped_meanwhile)
    assert worker.process_next(HEAVY_STEPS)
    row = step_row(run_id, "sales")
    assert (row.status, row.attempts, row.output) == ("queued", 0, None)
    monkeypatch.setattr(runners, "run", real_run)
    work()
    assert state(run_id)[0] == "succeeded"


def test_stopping_during_a_delivery_asks_instead_of_sending_again(owner, post):
    run_id = start(owner, workflow(sales(owner), by_region(), notify("by_region")))
    worker = WorkflowWorker()
    post.on_send = worker.stop
    work(worker)
    post.on_send = lambda: None
    work()
    assert len(post.sent) == 1
    assert state(run_id)[0] == "failed" and "may have arrived" in (step_row(run_id, "notify").error or "")


# ----------------------------------------------------------------------------- retries


def test_a_service_that_is_away_is_tried_again_after_a_pause(owner, post):
    post.answers = [TransientError("example.com did not answer.")] * 2
    run_id = start(owner, workflow(sales(owner), by_region(), notify("by_region")))
    work()
    row = step_row(run_id, "notify")
    assert (row.status, row.attempts) == ("queued", 1)
    assert timedelta(seconds=5) < row.available_at - utcnow() < timedelta(seconds=20)
    assert post.sent == []
    due_now()
    work()
    assert step_row(run_id, "notify").available_at - utcnow() > timedelta(seconds=45)
    due_now()
    work()
    assert state(run_id)[0] == "succeeded" and len(post.sent) == 1
    with session_scope() as db:
        assert db.scalars(select(Delivery)).one().status == "sent"


def test_the_third_failure_ends_the_step_and_a_retry_keeps_what_was_done(owner, post, monkeypatch):
    post.answers = [TransientError("example.com did not answer.")] * 3
    ran: Counter[str] = Counter()
    real_run = runners.run

    def _counted(task: runners.Task) -> runners.Result:
        ran[task.step.id] += 1
        return real_run(task)

    monkeypatch.setattr(runners, "run", _counted)
    run_id = start(owner, workflow(sales(owner), by_region(), notify("by_region"), approval("after", "notify")))
    for _ in range(3):
        work()
        due_now()
    assert state(run_id) == (
        "failed",
        {"sales": "succeeded", "by_region": "succeeded", "notify": "failed", "after": "skipped"},
    )
    assert step_row(run_id, "notify").error == "example.com did not answer."

    with session_scope() as db:
        engine.retry_run(db, run_id)
    work()
    assert ran == {"sales": 1, "by_region": 1, "notify": 4, "after": 1}
    assert state(run_id)[0] == "waiting" and len(post.sent) == 1


def test_a_refusal_is_not_tried_again(owner, post):
    post.answers = [StepError("example.com refused the sign-in.")]
    run_id = start(owner, workflow(sales(owner), by_region(), notify("by_region")))
    work()
    assert state(run_id)[0] == "failed" and step_row(run_id, "notify").attempts == 1
    with session_scope() as db:
        assert db.scalars(select(Delivery)).one().status == "failed"


def test_a_defect_shows_no_internals(owner, monkeypatch):
    def _broken(_task: runners.Task) -> runners.Result:
        raise KeyError("secret_column")

    monkeypatch.setattr(runners, "run", _broken)
    run_id = start(owner, workflow(sales(owner)))
    for _ in range(3):
        work()
        due_now()
    assert state(run_id)[0] == "failed"
    assert "secret_column" not in " ".join([*messages(run_id), step_row(run_id, "sales").error or ""])


def test_an_unknown_outcome_needs_a_person(owner, post):
    definition = workflow(sales(owner), by_region(), notify("by_region"), approval("after", "notify"))
    post.answers = [OutcomeUnknown()]
    run_id = start(owner, definition)
    work()
    assert state(run_id)[0] == "failed"
    with session_scope() as db, pytest.raises(ConflictError) as refused:
        engine.retry_run(db, run_id)
    assert refused.value.code == "delivery_outcome_unknown"

    # It has not arrived: send it again, under the same id.
    with session_scope() as db:
        first = str(db.scalars(select(Delivery)).one().id)
        engine.retry_run(db, run_id, send_again=True)
    work()
    assert [message.id for message in post.sent] == [first]
    assert state(run_id)[0] == "waiting"

    # In another run it has arrived: go on without sending.
    post.answers, post.sent = [OutcomeUnknown()], []
    run_id = start(owner, definition)
    work()
    row = step_row(run_id, "notify")
    with session_scope() as db:
        engine.confirm_delivery(db, run_id, row.id, by="Alice")
    work()
    status, steps = state(run_id)
    assert (status, steps["notify"], steps["after"]) == ("waiting", "succeeded", "waiting")
    assert post.sent == []
    with session_scope() as db, pytest.raises(ConflictError):
        engine.confirm_delivery(db, run_id, row.id, by="Alice")


# ----------------------------------------------------------------------------- cancelling


def test_cancelling_ends_a_waiting_run(owner, post):
    run_id = start(owner, alert(owner))
    work()
    with session_scope() as db:
        engine.cancel_run(db, run_id)
    status, steps = state(run_id)
    assert (status, steps["approve"], steps["notify"], steps["sales"]) == (
        "cancelled",
        "cancelled",
        "cancelled",
        "succeeded",
    )
    with pytest.raises(ConflictError):
        answer(run_id)
    with session_scope() as db, pytest.raises(ConflictError):
        engine.cancel_run(db, run_id)
    assert not WorkflowWorker().process_next(LIGHT_STEPS)


def test_a_step_that_is_running_while_cancelling_keeps_its_real_result(owner, post):
    run_id = start(owner, workflow(sales(owner), by_region(), notify("by_region"), approval("after", "notify")))

    def _cancel() -> None:
        with session_scope() as db:
            engine.cancel_run(db, run_id)

    post.on_send = _cancel
    work()
    status, steps = state(run_id)
    assert (status, steps["notify"], steps["after"]) == ("cancelled", "succeeded", "cancelled")


def test_cancelling_ends_the_attempts(owner, post):
    run_id = start(owner, workflow(sales(owner), by_region(), notify("by_region")))

    def _cancel() -> None:
        with session_scope() as db:
            engine.cancel_run(db, run_id)

    post.on_send, post.answers = _cancel, [TransientError("example.com did not answer.")]
    work()
    assert state(run_id)[0] == "cancelled" and step_row(run_id, "notify").status == "cancelled"


# ----------------------------------------------------------------------------- analyses


def analyse(*needs: str, name: str = "report", **config: Any) -> dict[str, Any]:
    return step("analyse", name, *needs, input=needs[0], question="Which region leads?", **config)


def test_an_analysis_is_a_normal_one_and_its_report_can_be_tested_and_sent(owner, post, alice, scripted):
    scripted()
    run_id = start(
        owner,
        workflow(
            sales(owner),
            step(
                "transform",
                "won",
                "sales",
                input="sales",
                operations=[{"op": "filter", "filters": [{"column": "status", "op": "eq", "value": "won"}]}],
            ),
            analyse("won"),
            step("condition", "checked", "report", check="figures_checked", step="report"),
            notify("checked:yes", message="{{ report.values.summary }}"),
        ),
    )
    worker = work()
    assert state(run_id)[1]["report"] == "waiting"
    assert not worker.collect_analyses()
    assert analysis_worker.process_next()
    work(worker)
    status, steps = state(run_id)
    row = step_row(run_id, "report")
    output = StepOutput.model_validate(row.output)
    assert steps["report"] == "succeeded" and output.values["title"] == "Regional revenue"
    listed = alice.get("/analyses").json()["items"]
    assert [item["id"] for item in listed] == [str(row.analysis_id)]
    assert alice.get(f"/reports/{output.references.report_id}").status_code == 200
    # The scripted report says 8200 for NA, which is only true with the lost orders. So nothing is sent.
    assert (status, steps["checked"], steps["notify"], post.sent) == ("succeeded", "succeeded", "skipped", [])


def test_a_follow_up_does_not_change_the_result_of_the_step(owner, alice, scripted):
    scripted()
    run_id = start(owner, workflow(sales(owner), analyse("sales")))
    worker = work()
    analysis_worker.process_next()
    analysis_id = step_row(run_id, "report").analysis_id
    follow_up = alice.post(f"/analyses/{analysis_id}/messages", json={"question": "And the second one?"})
    assert follow_up.status_code == 202
    work(worker)
    assert state(run_id)[0] == "succeeded"


def test_cancelling_the_run_cancels_its_analysis_and_the_other_way_round(owner, alice, scripted):
    scripted()
    run_id = start(owner, workflow(sales(owner), analyse("sales")))
    work()
    with session_scope() as db:
        engine.cancel_run(db, run_id)
    assert state(run_id)[0] == "cancelled"
    with session_scope() as db:
        assert db.scalars(select(Analysis.status)).one() == "cancelled"

    run_id = start(owner, workflow(sales(owner), analyse("sales")))
    work()
    assert alice.post(f"/analyses/{step_row(run_id, 'report').analysis_id}/cancel").status_code == 200
    work()
    assert state(run_id) == ("cancelled", {"sales": "succeeded", "report": "cancelled"})


def test_a_failed_analysis_fails_the_step_with_its_reason(owner, scripted):
    def _no_model() -> Any:
        raise RuntimeError("no model")

    analysis_worker.gateway_factory = _no_model
    run_id = start(owner, workflow(sales(owner), analyse("sales")))
    work()
    analysis_worker.process_next()
    work()
    assert state(run_id)[0] == "failed"
    assert step_row(run_id, "report").error == "Something went wrong while running the analysis."


def test_two_analyses_run_one_after_the_other(owner, scripted):
    scripted()
    run_id = start(owner, workflow(sales(owner), analyse("sales"), analyse("sales", name="second")))
    work()
    assert sorted(state(run_id)[1].values()) == ["queued", "succeeded", "waiting"]
    assert step_row(run_id, "second").attempts == 0
    analysis_worker.process_next()
    due_now()
    work()
    scripted()  # the answers of the first one are used up
    analysis_worker.process_next()
    work()
    assert state(run_id)[0] == "succeeded"


def test_an_analysis_over_the_daily_limit_says_so(owner, settings, scripted):
    settings.daily_analysis_limit = 0
    run_id = start(owner, workflow(sales(owner), analyse("sales")))
    work()
    assert state(run_id)[0] == "failed"
    assert "analyses available in a 24-hour period" in (step_row(run_id, "report").error or "")


SETUP = {"name": "Review", "instructions": "Write for a sales manager."}


def test_an_analysis_of_a_step_runs_with_the_setup_of_the_step(owner, alice, scripted):
    gateway = scripted()
    setup_id = alice.post("/setups", json=SETUP).json()["id"]
    run_id = start(owner, workflow(sales(owner), analyse("sales", setup_id=setup_id)))
    worker = work()
    assert analysis_worker.process_next()
    work(worker)
    assert state(run_id)[0] == "succeeded"
    assert alice.get("/analyses").json()["items"][0]["setup_name"] == "Review"
    assert "Write for a sales manager." in "\n".join(str(message.content) for message in gateway.chat_requests[0])


def test_a_step_whose_setup_was_deleted_fails_and_says_why(owner, alice, scripted):
    scripted()
    setup_id = alice.post("/setups", json=SETUP).json()["id"]
    run_id = start(owner, workflow(sales(owner), analyse("sales", setup_id=setup_id)))
    assert alice.delete(f"/setups/{setup_id}").status_code == 204
    work()
    assert state(run_id)[0] == "failed"
    assert "The set-up of this step was deleted." in (step_row(run_id, "report").error or "")
    assert alice.get("/analyses").json()["total"] == 0  # no analysis was started without what it was to keep to


# ----------------------------------------------------------------------------- data


def test_the_newest_dataset_is_looked_up_at_every_run(owner, alice, sales):
    definition = workflow(step("get_data", "latest", source="newest_dataset", name="weekly"))
    for rows in (3, 5):
        alice.upload(sales.head(rows).to_csv(index=False).encode(), "weekly.csv")
        run_id = start(owner, definition)
        work()
        assert StepOutput.model_validate(step_row(run_id, "latest").output).values["rows"] == rows


def test_a_deleted_dataset_is_named_as_the_reason(owner, alice):
    run_id = start(owner, workflow(sales(owner)))
    alice.delete(f"/datasets/{owner['dataset_id']}")
    work()
    assert state(run_id)[0] == "failed"
    assert "was deleted" in (step_row(run_id, "sales").error or "")


def test_nobody_else_s_dataset_can_be_used(owner, bob, sales_csv):
    foreign = bob.upload(sales_csv).json()["id"]
    run_id = start(owner, workflow(step("get_data", "sales", source="dataset", dataset_id=foreign)))
    work()
    assert state(run_id)[0] == "failed"


def small() -> dict[str, Any]:
    """A step that stores a table of its own."""
    return step("transform", "small", "sales", input="sales", operations=[{"op": "select", "columns": ["region"]}])


def table_of(run_id: uuid.UUID, step_id: str = "small") -> uuid.UUID:
    table_id = StepOutput.model_validate(step_row(run_id, step_id).output).references.dataset_id
    assert table_id is not None
    return table_id


def served(run_id: uuid.UUID, step_id: str) -> tuple[bool, datetime | None]:
    """What the API says about the table of a step: whether it is gone, and until when it is kept."""
    with session_scope() as db:
        run = db.get(WorkflowRun, run_id)
        assert run is not None
        step = next(step for step in workflow_service.run_out(db, run).steps if step.step_id == step_id)
        return step.data_gone, step.data_until


def expire_tables(run_id: uuid.UUID) -> int:
    """Let the time for which the tables of a run are kept pass, and clean up. Returns how many went."""
    with session_scope() as db:
        db.execute(update(Dataset).where(Dataset.run_id == run_id).values(expires_at=utcnow() - timedelta(days=1)))
    with session_scope() as db:
        return dataset_service.delete_expired(db)


def test_tables_of_runs_are_not_in_the_list_count_as_storage_and_expire(owner, alice, monkeypatch):
    keep = small()
    before = alice.get("/users/me/usage").json()
    run_id = start(owner, workflow(sales(owner), keep))
    work()
    table_id = table_of(run_id)
    after = alice.get("/users/me/usage").json()
    assert alice.get("/datasets").json()["total"] == 1
    assert after["datasets"] == before["datasets"] and after["storage_used_bytes"] > before["storage_used_bytes"]
    assert after["storage_used_by_runs_bytes"] == after["storage_used_bytes"] - before["storage_used_bytes"]
    assert before["storage_used_by_runs_bytes"] == 0
    opened = alice.get(f"/datasets/{table_id}").json()
    assert opened["profile"]["column_count"] == 1 and opened["row_count"] == 12

    with session_scope() as db:
        key = db.get(Dataset, table_id).storage_key
        assert dataset_service.delete_expired(db) == 0
        db.execute(update(Dataset).where(Dataset.id == table_id).values(expires_at=utcnow() - timedelta(days=1)))
    # The worker for analyses does this, because it also runs while workflows are switched off.
    monkeypatch.setattr(analysis_worker, "_cleaned_at", float("-inf"))
    analysis_worker.clean_up()
    assert alice.get(f"/datasets/{table_id}").status_code == 404
    assert alice.get(f"/datasets/{owner['dataset_id']}").status_code == 200
    with pytest.raises(dataset_service.ObjectNotFoundError):
        dataset_service.get_storage().get(key)


def test_a_run_keeps_its_tables_while_it_waits_and_for_some_days_after_its_end(owner, post, settings):
    """They expired a fixed time after their step, so an approval that came later found nothing to go on with."""
    run_id = start(
        owner, workflow(sales(owner), small(), approval("approve", "small"), notify("approve", message="Go."))
    )
    work()
    assert state(run_id)[0] == "waiting"
    assert expire_tables(run_id) == 0
    assert served(run_id, "small") == (False, None)  # no date while the run may still need the table
    answer(run_id)
    work()
    assert state(run_id)[0] == "succeeded" and post.sent
    with session_scope() as db:
        table = db.get(Dataset, table_of(run_id))
        assert table is not None and table.expires_at is not None
        assert table.expires_at > utcnow() + timedelta(days=settings.run_data_days - 1)
        assert served(run_id, "small") == (False, table.expires_at)
    assert served(run_id, "sales") == (False, None)  # an upload is not deleted with the run
    assert expire_tables(run_id) == 1
    assert served(run_id, "small") == (True, None)


def test_the_page_of_a_run_is_told_when_the_dataset_it_read_was_deleted(owner, alice):
    run_id = start(owner, workflow(sales(owner)))
    work()
    assert served(run_id, "sales") == (False, None)
    assert alice.delete(f"/datasets/{owner['dataset_id']}").status_code == 204
    assert served(run_id, "sales") == (True, None)


def test_deleting_a_run_or_its_workflow_frees_the_storage_of_its_tables(owner, alice):
    """The tables stayed, hidden and counted, until the quota was full and nothing could be deleted to free it."""
    before = alice.get("/users/me/usage").json()["storage_used_bytes"]
    first, second = (start(owner, workflow(sales(owner), small())) for _ in range(2))
    work()
    used = alice.get("/users/me/usage").json()
    assert used["storage_used_by_runs_bytes"] == used["storage_used_bytes"] - before > 0
    with session_scope() as db:
        keys = list(db.scalars(select(Dataset.storage_key).where(Dataset.run_id.in_([first, second]))))
        run = db.get(WorkflowRun, first)
        assert run is not None and len(keys) == 2
        workflow_service.delete_run(db, run)
    assert 0 < alice.get("/users/me/usage").json()["storage_used_by_runs_bytes"] < used["storage_used_by_runs_bytes"]
    with session_scope() as db:
        parent = db.get(Workflow, owner["workflow_id"])
        assert parent is not None
        workflow_service.delete_workflow(db, parent)
    assert alice.get("/users/me/usage").json()["storage_used_bytes"] == before
    for key in keys:
        with pytest.raises(dataset_service.ObjectNotFoundError):
            dataset_service.get_storage().get(key)
    assert alice.get(f"/datasets/{owner['dataset_id']}").status_code == 200  # an upload is nobody's table


def test_a_full_storage_names_the_runs_as_something_to_delete(owner, alice, settings, sales_csv):
    run_id = start(owner, workflow(sales(owner), small()))
    work()
    settings.user_storage_quota_mb = 0
    again = start(owner, workflow(sales(owner), small()))
    work()
    assert "Delete a dataset or old runs of your workflows, or keep fewer" in (step_row(again, "small").error or "")
    assert (
        "Delete a dataset or old runs of your workflows to free" in alice.upload(sales_csv).json()["error"]["message"]
    )
    with session_scope() as db:
        for row in db.scalars(select(WorkflowRun).where(WorkflowRun.id.in_([run_id, again]))).all():
            workflow_service.delete_run(db, row)
    assert "Delete a dataset to free space" in alice.upload(sales_csv).json()["error"]["message"]


def test_a_table_that_cannot_be_saved_leaves_no_file(owner, monkeypatch):
    """The file is written first. When the step could not be saved after it, nothing ever deleted the file."""
    stored: list[str] = []
    prepare = dataset_service.prepare_run_table

    def remember(*args: Any, **options: Any) -> Dataset:
        table = prepare(*args, **options)
        stored.append(table.storage_key)
        return table

    def lose_the_lease(*_args: Any, **_options: Any) -> None:
        raise LeaseLost("taken over")

    monkeypatch.setattr(dataset_service, "prepare_run_table", remember)
    run_id = start(owner, workflow(sales(owner), small()))
    worker = WorkflowWorker()
    assert worker.process_next(HEAVY_STEPS)
    monkeypatch.setattr(engine, "finish_step", lose_the_lease)
    assert worker.process_next(HEAVY_STEPS)
    assert len(stored) == 1 and state(run_id)[1]["small"] == "running"
    with pytest.raises(dataset_service.ObjectNotFoundError):
        dataset_service.get_storage().get(stored[0])


def test_a_failed_run_whose_data_is_gone_cannot_be_tried_again(owner, post):
    """The step would fail in the same way at every try, with a sentence about data that no try brings back."""
    total = step(
        "compute",
        "total",
        "small",
        input="small",
        tool="aggregate",
        args={"metrics": [{"column": "region", "agg": "count"}]},
    )
    run_id = start(
        owner, workflow(sales(owner), small(), total, notify("total", message="{{ total.values.rows }} rows."))
    )
    post.answers = [StepError("Refused."), StepError("Refused again.")]
    work()
    assert state(run_id)[0] == "failed" and state(run_id)[1]["notify"] == "failed"
    assert expire_tables(run_id) == 1
    with session_scope() as db:
        engine.retry_run(db, run_id)  # a message is made of values: it needs no table
    work()
    assert state(run_id)[0] == "failed"

    broken = step(
        "compute",
        "total",
        "small",
        input="small",
        tool="aggregate",
        args={"metrics": [{"column": "revenue", "agg": "sum"}]},
    )
    run_id = start(owner, workflow(sales(owner), small(), broken))
    work()
    assert state(run_id) == ("failed", {"sales": "succeeded", "small": "succeeded", "total": "failed"})
    with session_scope() as db:
        engine.retry_run(db, run_id)  # the table is still there, so the step is tried
    work()
    assert expire_tables(run_id) == 1
    with session_scope() as db, pytest.raises(ConflictError) as refused:
        engine.retry_run(db, run_id)
    assert refused.value.code == "run_data_gone" and "Start a new run." in refused.value.message
    assert state(run_id)[0] == "failed"


def test_cancelling_while_the_analysis_is_asked_for_leaves_none_behind(owner, scripted, monkeypatch):
    """It stayed queued and ran in full, with model calls that nobody was waiting for."""
    scripted()
    run_id = start(owner, workflow(sales(owner), analyse("sales")))
    run_step = runners.run

    def cancel_meanwhile(task: runners.Task) -> runners.Result:
        result = run_step(task)
        if task.step.type == "analyse":
            with session_scope() as db:
                engine.cancel_run(db, run_id)
        return result

    monkeypatch.setattr(runners, "run", cancel_meanwhile)
    work()
    assert state(run_id) == ("cancelled", {"sales": "succeeded", "report": "cancelled"})
    with session_scope() as db:
        assert list(db.scalars(select(Analysis.status))) == ["cancelled"]
    assert not analysis_worker.process_next()


def test_accounts_take_turns_so_that_one_cannot_hold_up_the_others(owner, bob, post):
    """In the order of the steps alone, every message of one account went before the first of another."""
    with session_scope() as db:
        other = db.scalar(select(User.id).where(User.id != owner["user_id"]))
        parent = Workflow(user_id=other, name="Other", draft={})
        db.add(parent)
        db.flush()
        theirs = {"user_id": other, "workflow_id": parent.id}
    mine = start(owner, workflow(*(notify(name=f"m{number}", message=f"mine {number}") for number in range(4))))
    start(theirs, workflow(notify(name="single", message="theirs")))
    # Who waits longer goes first. Two starts can fall into one tick of the clock, and then either
    # account may go first, so the first run is moved back by more than a tick.
    with session_scope() as db:
        for row in engine.steps_of(db, mine):
            row.available_at -= timedelta(seconds=1)
    worker = WorkflowWorker()
    for _ in range(3):
        assert worker.process_next(LIGHT_STEPS)
    assert [message.text for message in post.sent] == ["mine 0", "theirs", "mine 1"]
    work(worker)
    assert [message.text for message in post.sent[3:]] == ["mine 2", "mine 3"]


def test_only_the_newest_runs_of_an_account_are_kept(owner, settings):
    settings.max_runs_kept_per_user = 2
    runs = []
    for _ in range(4):
        runs.append(start(owner, workflow(sales(owner), small(), approval("approve", "small"))))
        work()
    for run_id in runs[:3]:
        with session_scope() as db:
            engine.cancel_run(db, run_id)
    with session_scope() as db:
        db.add(RunStart(user_id=owner["user_id"], created_at=utcnow() - timedelta(days=3)))
        db.add(RunStart(user_id=owner["user_id"]))
    with session_scope() as db:
        assert workflow_service.delete_old_runs(db) == 1
    with session_scope() as db:
        # The oldest of those that have ended went, with its table. The one that still waits does not count.
        assert set(db.scalars(select(WorkflowRun.id))) == set(runs[1:])
        assert set(db.scalars(select(Dataset.run_id).where(Dataset.run_id.is_not(None)))) == set(runs[1:])
        assert len(db.scalars(select(RunStart)).all()) == 1
        with pytest.raises(NotFoundError):
            engine.cancel_run(db, runs[0])


# ----------------------------------------------------------------------------- templates


def from_template(template_id: str) -> WorkflowDefinition:
    """The template as it is published: with a connection where it sends a message."""
    template = next(item for item in templates() if item.id == template_id)
    data = template.definition.model_dump(mode="json")
    for item in data["steps"]:
        if item["type"] == "deliver":
            item["config"]["connection_id"] = str(uuid.uuid4())
    return WorkflowDefinition.model_validate(data)


@pytest.mark.parametrize("template_id", ["revenue_drop_alert", "totals_per_group", "rule_check", "unusual_weeks"])
def test_a_template_says_through_the_engine_what_it_says_on_the_sample(owner, post, alice, template_id):
    """The texts themselves are compared with figures of the file in `test_workflow_templates`."""
    assert alice.upload(SAMPLE.read_bytes(), filename="sample_sales.csv").json()["name"] == SAMPLE_DATASET
    definition = from_template(template_id)
    expected = run_without_the_engine(definition, pd.read_csv(SAMPLE, parse_dates=["order_date"])).messages
    run_id = start(owner, definition)
    work()
    for asking in (item.id for item in definition.steps if item.type == "approval"):
        assert state(run_id)[0] == "waiting" and post.sent == []
        assert StepOutput.model_validate(step_row(run_id, asking).output).message == expected[asking]
        answer(run_id, asking)
        work()
    status, steps = state(run_id)
    assert status == "succeeded" and set(steps.values()) == {"succeeded"}
    sending = [item.id for item in definition.steps if item.type == "deliver"]
    assert [message.text for message in post.sent] == [expected[name] for name in sending] != []


def test_the_template_for_new_data_needs_no_connection(owner, alice):
    alice.upload(SAMPLE.read_bytes(), filename="sample_sales.csv")
    run_id = start(owner, from_template("quality_gate"))
    work()
    asked = StepOutput.model_validate(step_row(run_id, "decide").output).message
    assert asked == "Rows with a missing value: 70 of 2400 (2.92%). Repeated rows: 0. Use the data anyway?"
    answer(run_id, "decide")
    work()
    status, steps = state(run_id)
    assert status == "succeeded" and set(steps.values()) == {"succeeded"}
    table = StepOutput.model_validate(step_row(run_id, "by_region").output).table
    assert table is not None and table.rows[0][0] == "North America"


def test_the_report_template_sends_a_checked_report_by_itself(owner, post, alice, scripted, sales_csv):
    """The analysis is a real one, by the scripted model, on the small table of the other tests."""
    alice.upload(sales_csv, filename="sample_sales.csv")
    scripted()
    run_id = start(owner, from_template("checked_report"))
    worker = work()
    assert analysis_worker.process_next()
    work(worker)
    status, steps = state(run_id)
    assert (status, steps["review"], steps["send"]) == ("succeeded", "skipped", "succeeded")
    assert [message.text for message in post.sent] == ["Regional revenue: NA leads on revenue."]


def test_the_report_template_holds_back_a_report_with_a_wrong_figure(owner, post, alice, scripted, sales_csv):
    alice.upload(sales_csv, filename="sample_sales.csv")
    wrong = simple_draft().findings[0].model_copy(update={"detail": "NA has revenue of 9100."})
    scripted(drafts=[simple_draft(findings=[wrong])])
    run_id = start(owner, from_template("checked_report"))
    worker = work()
    assert analysis_worker.process_next()
    work(worker)
    assert state(run_id)[0] == "waiting" and post.sent == []
    asked = StepOutput.model_validate(step_row(run_id, "review").output).message
    assert asked is not None and asked.startswith("Not every figure of the report 'Regional revenue' is confirmed.")
    assert "Do not agree with the computed results: 1." in asked
    answer(run_id, "review", approve=False)
    work()
    status, steps = state(run_id)
    assert (status, steps["send"], post.sent) == ("cancelled", "skipped", [])
