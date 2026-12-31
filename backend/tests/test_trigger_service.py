"""Triggers below the API: when a run starts, what is skipped, and when a trigger is switched off."""

from __future__ import annotations

import logging
import threading
import time
import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.db import get_session_factory, session_scope, utcnow
from app.core.exceptions import NotFoundError, UnprocessableError
from app.models import Dataset, RunEvent, RunStart, Trigger, TriggerEvent, Workflow, WorkflowRun
from app.schemas.trigger import ChangeTriggerRequest, DatasetTrigger, ScheduleTrigger, TriggerCreated, WebhookTrigger
from app.services import dataset_service, trigger_service, workflow_service
from app.workers.workflow_worker import HEAVY_STEPS, LIGHT_STEPS, WorkflowWorker
from app.workflows import pause
from app.workflows.schedule import Schedule
from tests.workflow_examples import approval, step

NINE = datetime(2027, 3, 1, 9, 0, tzinfo=UTC)  # a Monday
DAY = timedelta(days=1)
EVERY_DAY = ScheduleTrigger(kind="schedule", schedule=Schedule(frequency="daily", hour=9, minute=0, timezone="UTC"))
# Fails while its owner has no dataset with this name.
ORDERS = step("get_data", "orders", source="newest_dataset", name="Orders")


@pytest.fixture(autouse=True)
def _workflows_on(settings) -> None:
    settings.workflows_enabled = True


def publish(client, *steps: dict[str, Any], name: str = "Report") -> uuid.UUID:
    created = client.post("/workflows", json={"name": name, "definition": {"steps": list(steps)}})
    assert created.status_code == 201, created.text
    workflow_id = created.json()["id"]
    assert client.post(f"/workflows/{workflow_id}/publish", json={"revision": 1}).status_code == 200
    return uuid.UUID(workflow_id)


@pytest.fixture
def report(alice) -> uuid.UUID:
    """A published workflow of one step, which reads the newest dataset with the name Orders."""
    return publish(alice, ORDERS)


@pytest.fixture
def orders(alice, sales_csv) -> str:
    return alice.upload(sales_csv, name="Orders").json()["id"]


def add(workflow_id: uuid.UUID, payload: Any = EVERY_DAY, now: datetime = NINE - timedelta(hours=1)) -> TriggerCreated:
    with session_scope() as db:
        return trigger_service.create_trigger(db, db.get(Workflow, workflow_id), payload, now)


def fire(now: datetime) -> int:
    with session_scope() as db:
        return trigger_service.fire_due(db, now)


def change(trigger_id: uuid.UUID, now: datetime, **fields: Any) -> None:
    with session_scope() as db:
        trigger_service.change_trigger(db, db.get(Trigger, trigger_id), ChangeTriggerRequest(**fields), now)


def trigger(trigger_id: uuid.UUID) -> Trigger:
    with session_scope() as db:
        return db.get(Trigger, trigger_id)


def runs(trigger_id: uuid.UUID) -> list[WorkflowRun]:
    with session_scope() as db:
        own = select(WorkflowRun).where(WorkflowRun.trigger_id == trigger_id)
        return list(db.scalars(own.order_by(WorkflowRun.created_at)))


def events(run_id: uuid.UUID) -> list[str]:
    with session_scope() as db:
        return list(db.scalars(select(RunEvent.message).where(RunEvent.run_id == run_id).order_by(RunEvent.id)))


def work() -> None:
    worker = WorkflowWorker()
    while worker.collect_analyses() or worker.process_next(LIGHT_STEPS) or worker.process_next(HEAVY_STEPS):
        pass


def run_on(trigger_id: uuid.UUID, now: datetime) -> str:
    """Let the schedule start its run at this time and work on it. Returns how the run ended."""
    assert fire(now) == 1
    work()
    return runs(trigger_id)[-1].status


# ---------------------------------------------------------------- schedules


def test_a_schedule_starts_its_run_when_its_time_has_come_and_not_before(report, orders):
    created = add(report)
    assert (created.next_at, created.schedule_text) == (NINE, "every day at 09:00 (UTC)")
    assert fire(NINE - timedelta(seconds=1)) == 0 and runs(created.id) == []

    assert fire(NINE) == 1
    [run] = runs(created.id)
    assert (run.trigger, run.version, run.status) == ("schedule", 1, "running")
    assert events(run.id) == ["Started by the schedule: every day at 09:00 (UTC)."]
    assert trigger(created.id).next_at == NINE + DAY
    assert fire(NINE + timedelta(minutes=1)) == 0, "one run for one time"

    work()
    assert runs(created.id)[0].status == "succeeded"
    with session_scope() as db:
        assert trigger_service.to_out(db, db.get(Trigger, created.id)).last_run.id == run.id


def test_two_servers_that_see_the_same_time_start_one_run(report, orders, monkeypatch):
    created = add(report)
    fire_one = trigger_service._fire

    def the_other_server_is_faster(db, trigger_id, due_at, now) -> bool:
        monkeypatch.setattr(trigger_service, "_fire", fire_one)
        assert fire(now) == 1
        return fire_one(db, trigger_id, due_at, now)

    monkeypatch.setattr(trigger_service, "_fire", the_other_server_is_faster)
    assert fire(NINE) == 0
    assert len(runs(created.id)) == 1 and trigger(created.id).next_at == NINE + DAY


def test_times_that_passed_while_the_server_slept_give_one_run_which_says_how_late_it_is(report, orders):
    created = add(report)
    woke_up = NINE + timedelta(days=3, hours=2, minutes=30)
    assert fire(woke_up) == 1 and fire(woke_up) == 0
    [run] = runs(created.id)
    assert events(run.id) == ["Started by the schedule: every day at 09:00 (UTC), 2 hours 30 minutes late."]
    assert trigger(created.id).next_at == NINE + 4 * DAY


@pytest.mark.parametrize(
    ("delay", "said"),
    [
        (timedelta(minutes=2), ""),
        (timedelta(minutes=2, seconds=1), ", 2 minutes late"),
        (timedelta(hours=1), ", 1 hour late"),
        (timedelta(days=1, minutes=5, seconds=59), ", 1 day 5 minutes late"),
        (timedelta(days=2, hours=3, minutes=4), ", 2 days 3 hours late"),
    ],
)
def test_only_a_run_that_is_more_than_two_minutes_late_says_so(delay, said):
    assert trigger_service._late_by(delay) == said


def test_a_time_is_skipped_while_the_run_before_is_still_going(alice, orders):
    waits = publish(alice, ORDERS, approval("approve", "orders"))
    created = add(waits)
    assert run_on(created.id, NINE) == "waiting"

    assert fire(NINE + DAY) == 0
    row = trigger(created.id)
    assert row.note == "Skipped on 2027-03-02 at 09:00 UTC: The run that this trigger started before is still going."
    assert row.next_at == NINE + 2 * DAY and len(runs(created.id)) == 1

    assert alice.post(f"/runs/{runs(created.id)[0].id}/cancel").status_code == 200
    assert fire(NINE + 2 * DAY) == 1
    assert trigger(created.id).note is None and len(runs(created.id)) == 2


def test_a_start_by_a_trigger_is_counted_and_limited_like_one_by_hand(alice, report, orders, settings):
    created = add(report)
    settings.daily_run_limit = 2
    assert alice.post(f"/workflows/{report}/runs").status_code == 202
    work()
    assert run_on(created.id, NINE) == "succeeded"
    with session_scope() as db:
        assert db.scalar(select(func.count()).select_from(RunStart)) == 2

    assert fire(NINE + DAY) == 0
    row = trigger(created.id)
    assert row.note.startswith("Skipped on 2027-03-02 at 09:00 UTC: You have used all 2 runs available")
    assert row.next_at == NINE + 2 * DAY and len(runs(created.id)) == 1
    assert alice.post(f"/workflows/{report}/runs").json()["error"]["code"] == "daily_run_limit_reached"

    settings.daily_run_limit = 100
    assert fire(NINE + DAY + timedelta(hours=1)) == 0, "what was skipped is not made up for"
    assert run_on(created.id, NINE + 2 * DAY) == "succeeded" and trigger(created.id).note is None


def test_a_time_is_skipped_when_too_many_runs_are_in_progress(alice, report, orders, settings):
    created = add(report)
    settings.max_active_runs_per_user = 1
    assert alice.post(f"/workflows/{report}/runs").status_code == 202
    assert fire(NINE) == 0
    row = trigger(created.id)
    assert row.note == (
        "Skipped on 2027-03-01 at 09:00 UTC: 1 runs are already in progress. Wait for one to end or cancel it."
    )
    assert row.next_at == NINE + DAY and runs(created.id) == []


def test_several_schedules_are_started_in_the_order_of_their_times_and_a_few_at_a_time(alice, orders, monkeypatch):
    monkeypatch.setattr(trigger_service, "_BATCH", 2)
    created = [
        add(publish(alice, ORDERS, name=f"Report {hour}"), now=NINE - timedelta(hours=hour)) for hour in (3, 2, 1)
    ]
    with session_scope() as db:
        for hours, row in enumerate(created):
            db.get(Trigger, row.id).next_at = NINE + timedelta(hours=hours)
    assert fire(NINE + DAY) == 2
    assert [len(runs(row.id)) for row in created] == [1, 1, 0]
    assert fire(NINE + DAY) == 1
    assert [len(runs(row.id)) for row in created] == [1, 1, 1]


def test_a_trigger_that_breaks_does_not_keep_the_others_from_starting(alice, report, orders, monkeypatch, caplog):
    broken, fine = add(report), add(publish(alice, ORDERS, name="Other"))
    start = workflow_service.start_for_trigger

    def fails_for_one(db, workflow, **how):
        if how["trigger_id"] == broken.id:
            raise RuntimeError("a defect")
        return start(db, workflow, **how)

    monkeypatch.setattr(workflow_service, "start_for_trigger", fails_for_one)
    assert fire(NINE) == 1
    assert len(runs(fine.id)) == 1 and runs(broken.id) == []
    assert "a schedule could not start its run" in caplog.text
    row = trigger(broken.id)
    assert row.next_at == NINE + timedelta(minutes=5)
    assert row.note == (
        "Could not be started on 2027-03-01 at 09:00 UTC because of an error on the server. It is tried once more."
    )
    assert fire(NINE + timedelta(minutes=4)) == 0 and trigger(broken.id).next_at == NINE + timedelta(minutes=5)

    assert fire(NINE + timedelta(minutes=5)) == 0
    row = trigger(broken.id)
    assert row.next_at == NINE + DAY, "after the second failure it waits for its next time"
    assert row.note == "Skipped on 2027-03-01 at 09:05 UTC: an error on the server kept it from starting, twice."

    monkeypatch.setattr(workflow_service, "start_for_trigger", start)
    work()
    assert fire(NINE + DAY) == 2
    assert events(runs(broken.id)[0].id) == ["Started by the schedule: every day at 09:00 (UTC)."]
    assert trigger(broken.id).note is None


def test_a_schedule_that_cannot_be_read_any_more_is_switched_off(report):
    created = add(report)
    with session_scope() as db:
        db.get(Trigger, created.id).schedule = {
            "frequency": "daily",
            "hour": 9,
            "minute": 0,
            "timezone": "Mars/Olympus",
        }
    assert fire(NINE) == 0
    row = trigger(created.id)
    assert (row.enabled, row.next_at) == (False, None)
    assert row.note == "Switched off: its schedule cannot be read any more. Set it again."
    with session_scope() as db:
        shown = trigger_service.to_out(db, db.get(Trigger, created.id))
        assert (shown.schedule, shown.schedule_text) == (None, None)
    with pytest.raises(UnprocessableError, match="cannot be read any more"):
        change(created.id, NINE, enabled=True)
    assert not trigger(created.id).enabled
    change(created.id, NINE, enabled=True, schedule=EVERY_DAY.schedule)
    assert trigger(created.id).next_at == NINE + DAY


@pytest.mark.parametrize("meanwhile", ["deleted", "switched off", "given another time"])
def test_a_schedule_that_its_owner_changed_a_moment_ago_does_not_start_for_its_old_time(
    report, orders, monkeypatch, meanwhile
):
    created = add(report)
    fire_one = trigger_service._fire
    in_the_evening = Schedule(frequency="daily", hour=17, minute=0, timezone="UTC")

    def changed_first(db, trigger_id, due_at, now) -> bool:
        with session_scope() as other:
            row = other.get(Trigger, trigger_id)
            if meanwhile == "deleted":
                trigger_service.delete_trigger(other, row)
            elif meanwhile == "switched off":
                trigger_service.change_trigger(other, row, ChangeTriggerRequest(enabled=False), now)
            else:
                trigger_service.change_trigger(other, row, ChangeTriggerRequest(schedule=in_the_evening), now)
        return fire_one(db, trigger_id, due_at, now)

    monkeypatch.setattr(trigger_service, "_fire", changed_first)
    assert fire(NINE) == 0
    with session_scope() as db:
        assert db.scalars(select(WorkflowRun)).all() == []
        left = db.get(Trigger, created.id)
        if meanwhile == "deleted":
            assert left is None
        else:
            assert left.next_at == (None if meanwhile == "switched off" else NINE + timedelta(hours=8))


def test_a_failure_that_cannot_even_be_noted_does_not_stop_the_others(alice, report, orders, monkeypatch, caplog):
    broken, fine = add(report), add(publish(alice, ORDERS, name="Other"))
    fire_one, take = trigger_service._fire, trigger_service._take

    def fails_for_one(db, trigger_id, due_at, now) -> bool:
        if trigger_id == broken.id:
            raise RuntimeError("a defect")
        return fire_one(db, trigger_id, due_at, now)

    def fails_too(db, trigger_id, *rest) -> bool:
        if trigger_id == broken.id:
            raise RuntimeError("another defect")
        return take(db, trigger_id, *rest)

    monkeypatch.setattr(trigger_service, "_fire", fails_for_one)
    monkeypatch.setattr(trigger_service, "_take", fails_too)
    assert fire(NINE) == 1 and len(runs(fine.id)) == 1
    assert "a schedule could not be put off after an error" in caplog.text
    assert trigger(broken.id).next_at == NINE, "it is still due, and tried again in the next round"

    monkeypatch.setattr(trigger_service, "_take", take)
    with session_scope() as db:
        trigger_service.delete_trigger(db, db.get(Trigger, broken.id))
        trigger_service._put_off(db, broken.id, NINE, NINE)  # nothing to put off, and no error either


def test_switching_off_and_on_and_a_new_schedule_set_the_next_time(report):
    created = add(report)
    change(created.id, NINE - timedelta(minutes=30), enabled=False)
    assert trigger(created.id).next_at is None
    assert fire(NINE) == 0
    change(created.id, NINE + timedelta(hours=1), enabled=True)
    assert trigger(created.id).next_at == NINE + DAY, "the time that passed meanwhile is not made up for"
    weekly = Schedule(frequency="weekly", weekday=4, hour=18, minute=30, timezone="Europe/Rome")
    change(created.id, NINE + timedelta(hours=1), schedule=weekly)
    assert trigger(created.id).next_at == datetime(2027, 3, 5, 17, 30, tzinfo=UTC)


# ---------------------------------------------------------------- failures in a row


def test_five_failures_in_a_row_switch_the_trigger_off_and_switching_it_on_counts_anew(report):
    """Nobody has uploaded a dataset with the name Orders, so every run fails at its first step."""
    created = add(report)
    assert [run_on(created.id, NINE + day * DAY) for day in range(4)] == ["failed"] * 4
    assert trigger(created.id).enabled

    assert run_on(created.id, NINE + 4 * DAY) == "failed"
    row = trigger(created.id)
    assert (row.enabled, row.next_at, row.note) == (False, None, pause.NOTE)
    assert events(runs(created.id)[-1].id)[-2:] == ["The run has failed.", pause.SWITCHED_OFF]
    assert fire(NINE + 30 * DAY) == 0

    change(created.id, NINE + 30 * DAY, enabled=True)
    row = trigger(created.id)
    assert (row.enabled, row.note, row.next_at) == (True, None, NINE + 31 * DAY)
    assert [run_on(created.id, NINE + day * DAY) for day in range(31, 35)] == ["failed"] * 4
    assert trigger(created.id).enabled, "the five failures from before are not counted again"
    assert run_on(created.id, NINE + 35 * DAY) == "failed"
    assert not trigger(created.id).enabled


def test_a_run_that_succeeded_or_was_cancelled_breaks_the_row(alice, report, sales_csv):
    created = add(report)
    assert [run_on(created.id, NINE + day * DAY) for day in range(4)] == ["failed"] * 4
    dataset_id = alice.upload(sales_csv, name="Orders").json()["id"]
    assert run_on(created.id, NINE + 4 * DAY) == "succeeded"
    assert alice.delete(f"/datasets/{dataset_id}").status_code == 204

    assert [run_on(created.id, NINE + day * DAY) for day in range(5, 9)] == ["failed"] * 4
    assert fire(NINE + 9 * DAY) == 1
    assert alice.post(f"/runs/{runs(created.id)[-1].id}/cancel").status_code == 200
    assert [run_on(created.id, NINE + day * DAY) for day in range(10, 14)] == ["failed"] * 4
    assert trigger(created.id).enabled, "never five failures without another end between them"
    assert run_on(created.id, NINE + 14 * DAY) == "failed"
    assert not trigger(created.id).enabled


def test_runs_that_the_trigger_did_not_start_are_not_counted(alice, report):
    created = add(report)
    assert [run_on(created.id, NINE + day * DAY) for day in range(4)] == ["failed"] * 4
    with session_scope() as db:
        db.get(Trigger, created.id).next_at = None  # from here on only the other one is due
    other = add(report, now=NINE + 3 * DAY)
    assert [run_on(other.id, NINE + day * DAY) for day in range(4, 8)] == ["failed"] * 4

    revision = alice.get(f"/workflows/{report}").json()["revision"]
    for path, body in (("runs", None), ("test", {"revision": revision})):
        assert alice.post(f"/workflows/{report}/{path}", json=body).status_code == 202
        work()
    with session_scope() as db:
        assert db.scalar(select(func.count()).select_from(WorkflowRun).where(WorkflowRun.status == "failed")) == 10
    assert trigger(created.id).enabled and trigger(other.id).enabled, "each has four failures of its own"

    with session_scope() as db:
        db.get(Trigger, created.id).next_at = NINE + 8 * DAY
        db.get(Trigger, other.id).next_at = None
    assert run_on(created.id, NINE + 8 * DAY) == "failed"
    assert not trigger(created.id).enabled and trigger(other.id).enabled


def test_a_trigger_that_its_owner_has_switched_off_is_left_as_it_is(report):
    created = add(report)
    assert [run_on(created.id, NINE + day * DAY) for day in range(4)] == ["failed"] * 4
    assert fire(NINE + 4 * DAY) == 1
    change(created.id, NINE + 4 * DAY, enabled=False)
    work()
    last = runs(created.id)[-1]
    assert last.status == "failed" and pause.SWITCHED_OFF not in events(last.id)
    assert (trigger(created.id).enabled, trigger(created.id).note) == (False, None)


def test_a_run_that_fails_again_at_a_new_try_is_one_failure(alice, report):
    created = add(report)
    assert [run_on(created.id, NINE + day * DAY) for day in range(4)] == ["failed"] * 4
    last = runs(created.id)[-1].id
    for _ in range(3):
        assert alice.post(f"/runs/{last}/retry", json={}).status_code == 202
        work()
    assert runs(created.id)[-1].status == "failed" and trigger(created.id).enabled


# ---------------------------------------------------------------- uploads


def test_an_upload_with_the_name_of_a_trigger_starts_its_run(alice, bob, report, sales_csv):
    created = add(report, DatasetTrigger(kind="dataset", dataset_name="  Orders "))
    assert created.dataset_name == "Orders"
    for name in ("Other", "orders", "Orders 2"):
        assert alice.upload(sales_csv, name=name).status_code == 201
    assert bob.upload(sales_csv, name="Orders").status_code == 201, "somebody else's upload"
    assert runs(created.id) == []

    assert alice.upload(sales_csv, name="Orders").status_code == 201
    [run] = runs(created.id)
    assert (run.trigger, run.status) == ("dataset", "running")
    assert events(run.id) == ["Started by the upload of the dataset 'Orders'."]
    work()
    assert runs(created.id)[0].status == "succeeded"


def test_the_name_of_the_file_counts_when_the_upload_gives_no_name(alice, report, sales_csv):
    created = add(report, DatasetTrigger(kind="dataset", dataset_name="orders"))
    assert alice.upload(sales_csv, "orders.csv").json()["name"] == "orders"
    assert len(runs(created.id)) == 1


def test_a_table_that_a_run_made_starts_nothing(alice, orders):
    """Its name is the one that a trigger of the same workflow waits for. An upload it is not."""
    clean = step("transform", "clean", "orders", input="orders", operations=[{"op": "select", "columns": ["region"]}])
    workflow_id = publish(alice, ORDERS, clean)
    waiting = add(workflow_id, DatasetTrigger(kind="dataset", dataset_name="Report: Clean"))
    assert alice.post(f"/workflows/{workflow_id}/runs").status_code == 202
    work()
    with session_scope() as db:
        table = db.scalar(select(Dataset).where(Dataset.name == "Report: Clean"))
        assert table.run_id is not None and table.file_format == "run"
        assert trigger_service.dataset_uploaded(db, table, NINE) == 0
    assert runs(waiting.id) == []


def test_neither_does_a_table_that_was_never_saved_for_a_run(alice, report, sales):
    waiting = add(report, DatasetTrigger(kind="dataset", dataset_name="Orders"))
    user_id = trigger(waiting.id).user_id
    table = dataset_service.prepare_run_table(
        user_id, uuid.uuid4(), name="Orders", frame=sales, expires_at=utcnow() + DAY
    )
    try:
        with session_scope() as db:
            assert trigger_service.dataset_uploaded(db, table, NINE) == 0
    finally:
        dataset_service.delete_objects([table.storage_key])
    assert runs(waiting.id) == []


def test_an_upload_succeeds_whatever_happens_to_its_trigger(alice, report, sales_csv, settings, monkeypatch, caplog):
    created = add(report, DatasetTrigger(kind="dataset", dataset_name="Orders"))
    settings.daily_run_limit = 0
    assert alice.upload(sales_csv, name="Orders").status_code == 201
    assert "Skipped on" in trigger(created.id).note and "runs available" in trigger(created.id).note
    settings.daily_run_limit = 100

    def defect(*_args, **_how):
        raise RuntimeError("a defect")

    monkeypatch.setattr(workflow_service, "start_for_trigger", defect)
    uploaded = alice.upload(sales_csv, name="Orders")
    assert uploaded.status_code == 201 and uploaded.json()["name"] == "Orders"
    assert "an upload could not start its run" in caplog.text
    assert "because of an error on the server" in trigger(created.id).note

    monkeypatch.setattr(trigger_service, "_upload_fires", defect)
    monkeypatch.setattr(trigger_service, "_note", defect)
    assert alice.upload(sales_csv, name="Orders").status_code == 201
    assert "could not look at the triggers of an upload" in caplog.text
    assert runs(created.id) == [] and len(alice.get("/datasets").json()["items"]) == 3


def test_an_upload_starts_nothing_while_the_run_before_is_still_going(alice, sales_csv):
    waits = publish(alice, ORDERS, approval("approve", "orders"))
    created = add(waits, DatasetTrigger(kind="dataset", dataset_name="Orders"))
    assert alice.upload(sales_csv, name="Orders").status_code == 201
    work()
    assert alice.upload(sales_csv, name="Orders").status_code == 201
    assert len(runs(created.id)) == 1 and "still going" in trigger(created.id).note


def test_an_upload_starts_nothing_for_a_trigger_that_was_changed_a_moment_ago(report, orders):
    waiting = add(report, DatasetTrigger(kind="dataset", dataset_name="Orders"))
    change(waiting.id, NINE, dataset_name="Invoices")
    with session_scope() as db:
        assert trigger_service._upload_fires(db, waiting.id, "Orders", NINE) is False
        assert trigger_service._upload_fires(db, uuid.uuid4(), "Orders", NINE) is False
    change(waiting.id, NINE, dataset_name="Orders", enabled=False)
    with session_scope() as db:
        assert trigger_service._upload_fires(db, waiting.id, "Orders", NINE) is False
    assert runs(waiting.id) == []
    change(waiting.id, NINE, enabled=True)
    with session_scope() as db:
        assert trigger_service._upload_fires(db, waiting.id, "Orders", NINE) is True


# ---------------------------------------------------------------- what is deleted


def test_a_workflow_that_was_deleted_in_another_tab_gets_no_trigger(alice, report):
    with session_scope() as db:
        workflow = db.get(Workflow, report)
        assert alice.delete(f"/workflows/{report}").status_code == 204
        with pytest.raises(NotFoundError, match="Workflow not found"):
            trigger_service.create_trigger(db, workflow, EVERY_DAY, NINE)


def switch_off(db: Session, row: Trigger) -> None:
    trigger_service.change_trigger(db, row, ChangeTriggerRequest(enabled=False), NINE)


@pytest.mark.parametrize("change_it", [switch_off, trigger_service.rotate])
def test_a_trigger_that_was_deleted_in_another_tab_cannot_be_changed(report, change_it):
    created = add(report, WebhookTrigger(kind="webhook", require_signature=False))
    with session_scope() as db:
        row = db.get(Trigger, created.id)
        with session_scope() as other:
            trigger_service.delete_trigger(other, other.get(Trigger, created.id))
        with pytest.raises(NotFoundError, match="Trigger not found"):
            change_it(db, row)


def test_a_deleted_trigger_leaves_its_runs_and_a_deleted_workflow_takes_its_triggers(alice, report, orders):
    created = add(report)
    assert run_on(created.id, NINE) == "succeeded"
    with session_scope() as db:
        trigger_service.delete_trigger(db, db.get(Trigger, created.id))
    with session_scope() as db:
        run = db.scalar(select(WorkflowRun))
        assert (run.trigger, run.trigger_id) == ("schedule", None)

    webhook = add(report, WebhookTrigger(kind="webhook", require_signature=False))
    with session_scope() as db:
        db.add(TriggerEvent(trigger_id=webhook.id, key="a" * 64))
    assert alice.delete(f"/workflows/{report}").status_code == 204
    with session_scope() as db:
        assert db.scalars(select(Trigger)).all() == [] and db.scalars(select(TriggerEvent)).all() == []


def test_what_a_webhook_remembers_of_a_request_is_forgotten_after_a_day(report):
    webhook = add(report, WebhookTrigger(kind="webhook", require_signature=False))
    with session_scope() as db:
        db.add(TriggerEvent(trigger_id=webhook.id, key="a" * 64, created_at=NINE - timedelta(hours=24, seconds=1)))
        db.add(TriggerEvent(trigger_id=webhook.id, key="b" * 64, created_at=NINE - timedelta(hours=24)))
    with session_scope() as db:
        assert trigger_service.delete_old_events(db, NINE) == 1
        assert db.scalars(select(TriggerEvent.key)).all() == ["b" * 64]

    with session_scope() as db:
        db.add(TriggerEvent(trigger_id=webhook.id, key="c" * 64, created_at=utcnow() - timedelta(hours=25)))
        db.add(TriggerEvent(trigger_id=webhook.id, key="d" * 64, created_at=utcnow()))
        db.execute(TriggerEvent.__table__.delete().where(TriggerEvent.key == "b" * 64))
    WorkflowWorker().clean_up()
    with session_scope() as db:
        assert db.scalars(select(TriggerEvent.key)).all() == ["d" * 64]


# ---------------------------------------------------------------- the worker


def test_the_worker_starts_what_is_due_and_wakes_the_other_lane(report, orders):
    """With the clock of the server: a time of three hours ago, every day, which nobody has started yet."""
    time = utcnow() - timedelta(hours=3)
    every_day = Schedule(frequency="daily", hour=time.hour, minute=time.minute, timezone="UTC")
    created = add(report, ScheduleTrigger(kind="schedule", schedule=every_day), now=utcnow() - 2 * DAY)
    worker, woken = WorkflowWorker(), []
    worker.wake_heavy_lane = lambda: woken.append(True)
    worker.fire_due()
    assert len(runs(created.id)) == 1 and woken == [True]
    assert ", 3 hours" in events(runs(created.id)[0].id)[0] and "late." in events(runs(created.id)[0].id)[0]
    assert trigger(created.id).next_at > utcnow()
    worker.fire_due()
    assert len(runs(created.id)) == 1 and woken == [True]


def test_the_worker_goes_on_with_its_steps_when_the_schedules_fail(monkeypatch, caplog):
    def database_is_away(*_args):
        raise RuntimeError("no connection")

    monkeypatch.setattr(trigger_service, "fire_due", database_is_away)
    with caplog.at_level(logging.ERROR):
        WorkflowWorker().fire_due()
    assert "could not start the runs that are due" in caplog.text


# ---------------------------------------------------------------- two at the same moment


def race(action: Callable[[Session], Any], monkeypatch) -> list[Any]:
    """Do the same in two sessions at once. Gives what each of them returned, or the error it raised.

    The count before a start is made slow. So the second one would get as far as the first before
    anything is stored, were it not made to wait.
    """
    count = trigger_service.count_rows

    def slow_count(*args: Any) -> int:
        found = count(*args)
        time.sleep(0.3)
        return found

    monkeypatch.setattr(trigger_service, "count_rows", slow_count)
    results: list[Any] = []
    together = threading.Barrier(2)

    def run() -> None:
        with get_session_factory()() as db:
            try:
                together.wait(5)
                results.append(action(db))
            except Exception as exc:
                results.append(exc)

    threads = [threading.Thread(target=run) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(30)
    return results


def test_two_servers_at_the_same_moment_start_one_run_for_a_schedule(report, orders, monkeypatch):
    created = add(report)
    assert sorted(race(lambda db: trigger_service.fire_due(db, NINE), monkeypatch)) == [0, 1]
    assert len(runs(created.id)) == 1 and trigger(created.id).next_at == NINE + DAY


def test_the_same_request_twice_at_the_same_moment_starts_one_run(report, orders, monkeypatch):
    webhook = add(report, WebhookTrigger(kind="webhook", require_signature=False))

    def receive(db: Session) -> str:
        found = trigger_service.find_by_token(db, webhook.address.removeprefix(trigger_service.HOOK_PATH))
        received = trigger_service.receive(
            db, found, body=b"", timestamp=None, signature=None, idempotency_key="order 17", now=NINE
        )
        return received.status

    assert sorted(race(receive, monkeypatch)) == ["accepted", "duplicate"]
    assert len(runs(webhook.id)) == 1


def test_two_requests_at_the_same_moment_cannot_pass_the_limit_for_triggers(report, settings, monkeypatch):
    settings.max_triggers_per_workflow = 1

    def create(db: Session) -> str:
        waits_for = DatasetTrigger(kind="dataset", dataset_name="Orders")
        return trigger_service.create_trigger(db, db.get(Workflow, report), waits_for, NINE).kind

    results = race(create, monkeypatch)
    assert sorted(type(result).__name__ for result in results) == ["QuotaExceededError", "str"], results
    with session_scope() as db:
        assert db.scalar(select(func.count()).select_from(Trigger)) == 1
