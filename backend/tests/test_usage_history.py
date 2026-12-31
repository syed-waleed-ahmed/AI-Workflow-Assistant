"""The usage history counts stored rows, for one account, day by day in UTC."""

from __future__ import annotations

import csv
import io
import uuid
from datetime import UTC, datetime, time, timedelta

import pytest

from app.core.config import Settings
from app.core.db import session_scope, utcnow
from app.models import ModelCall, StepRun, UsageRecord, Workflow, WorkflowRun


@pytest.fixture(autouse=True)
def _workflows_on(settings) -> None:
    settings.workflows_enabled = True


def user_id(client) -> uuid.UUID:
    return uuid.UUID(client.get("/auth/me").json()["id"])


def at(days_ago: int, hour: int = 12) -> datetime:
    """A moment on the UTC day that lies `days_ago` days back."""
    return datetime.combine(utcnow().date() - timedelta(days=days_ago), time(hour), tzinfo=UTC)


def turn(user: uuid.UUID, outcome: str, when: datetime, *, tools: int = 0, duration_ms: int = 0) -> UsageRecord:
    return UsageRecord(
        user_id=user, outcome=outcome, llm_calls=1, tool_calls=tools, duration_ms=duration_ms, created_at=when
    )


def call(
    user: uuid.UUID,
    when: datetime,
    *,
    model: str = "big",
    outcome: str = "answered",
    prompt: int = 0,
    cached: int = 0,
    completion: int = 0,
    duration_ms: int = 0,
) -> ModelCall:
    return ModelCall(
        user_id=user,
        model=model,
        outcome=outcome,
        prompt_tokens=prompt,
        cached_tokens=cached,
        completion_tokens=completion,
        duration_ms=duration_ms,
        created_at=when,
    )


def workflow(user: uuid.UUID, name: str) -> Workflow:
    return Workflow(id=uuid.uuid4(), user_id=user, name=name, draft={})


def run(
    flow: Workflow, status: str, started: datetime, *, seconds: int | None = None, trigger: str = "manual"
) -> WorkflowRun:
    return WorkflowRun(
        id=uuid.uuid4(),
        user_id=flow.user_id,
        workflow_id=flow.id,
        workflow_name=flow.name,
        definition={},
        trigger=trigger,
        status=status,
        created_at=started,
        finished_at=None if seconds is None else started + timedelta(seconds=seconds),
    )


def step(of: WorkflowRun, kind: str, status: str, *, attempts: int = 1, seconds: int | None = None) -> StepRun:
    return StepRun(
        run_id=of.id,
        user_id=of.user_id,
        step_id=uuid.uuid4().hex[:8],
        position=0,
        name=kind,
        type=kind,
        status=status,
        attempts=attempts,
        started_at=None if seconds is None else of.created_at,
        finished_at=None if seconds is None else of.created_at + timedelta(seconds=seconds),
    )


def test_an_account_without_activity_gets_every_day_with_zeros(alice):
    used = alice.get("/users/me/usage/history", params={"days": 7}).json()

    today = utcnow().date()
    assert used["days"] == 7
    assert used["first_day"] == str(today - timedelta(days=6)) and used["last_day"] == str(today)
    assert [day["day"] for day in used["daily"]] == [str(today - timedelta(days=6 - index)) for index in range(7)]
    assert all(value == 0 for day in used["daily"] for key, value in day.items() if key != "day")
    assert used["analyses"] == {
        "total": 0,
        "completed": 0,
        "failed": 0,
        "cancelled": 0,
        "tool_calls": 0,
        "median_duration_ms": None,
    }
    assert used["models"] == [] and used["steps"] == [] and used["workflows"] == []
    assert used["runs"]["total"] == 0 and used["runs"]["complete"] is True
    assert used["cost"] is None


def test_analyses_and_model_calls_are_counted_by_outcome_and_day(alice):
    me = user_id(alice)
    with session_scope() as db:
        db.add_all(
            [
                turn(me, "completed", at(0), tools=4, duration_ms=30_000),
                turn(me, "completed", at(0, 13), tools=6, duration_ms=50_000),
                turn(me, "completed", at(2), tools=2, duration_ms=90_000),
                turn(me, "failed", at(2, 9), tools=1, duration_ms=5_000),
                turn(me, "cancelled", at(3), duration_ms=1_000),
                turn(me, "completed", at(7), tools=9, duration_ms=10_000),  # the day before the period
                call(me, at(0), prompt=1_000, cached=400, completion=200, duration_ms=900),
                call(me, at(0, 13), prompt=2_000, cached=0, completion=300, duration_ms=1_100),
                call(me, at(2), prompt=500, completion=50, duration_ms=700),
                call(me, at(2, 9), outcome="failed", duration_ms=60_000),
                call(me, at(2, 10), model="small", prompt=100, completion=10, duration_ms=300),
                call(me, at(7), prompt=9_999, completion=9_999),  # the day before the period
            ]
        )

    used = alice.get("/users/me/usage/history", params={"days": 7}).json()

    assert used["analyses"] == {
        "total": 5,
        "completed": 3,
        "failed": 1,
        "cancelled": 1,
        "tool_calls": 13,
        "median_duration_ms": 50_000,  # of 30, 50 and 90 seconds; the failed and the cancelled turn do not count
    }
    assert used["models"] == [
        {
            "model": "big",
            "calls": 4,
            "failed": 1,
            "prompt_tokens": 3_500,
            "cached_tokens": 400,
            "completion_tokens": 550,
            "median_duration_ms": 900,  # of 700, 900 and 1,100; the failed request does not count
        },
        {
            "model": "small",
            "calls": 1,
            "failed": 0,
            "prompt_tokens": 100,
            "cached_tokens": 0,
            "completion_tokens": 10,
            "median_duration_ms": 300,
        },
    ]
    days = {day["day"]: day for day in used["daily"]}
    today, two_ago, three_ago = (str(utcnow().date() - timedelta(days=back)) for back in (0, 2, 3))
    assert (days[today]["analyses"], days[today]["analyses_failed"]) == (2, 0)
    assert (days[two_ago]["analyses"], days[two_ago]["analyses_failed"]) == (2, 1)
    assert (days[three_ago]["analyses"], days[three_ago]["analyses_failed"]) == (1, 0)
    assert days[today] | {"day": None} == {
        "day": None,
        "analyses": 2,
        "analyses_failed": 0,
        "runs": 0,
        "runs_failed": 0,
        "model_calls": 2,
        "model_calls_failed": 0,
        "prompt_tokens": 3_000,
        "cached_tokens": 400,
        "completion_tokens": 500,
    }
    assert (days[two_ago]["model_calls"], days[two_ago]["model_calls_failed"]) == (3, 1)
    assert sum(day["model_calls"] for day in used["daily"]) == 5


def test_runs_steps_and_workflows_are_counted(alice):
    me = user_id(alice)
    weekly, alert = workflow(me, "Weekly report"), workflow(me, "Alert")
    runs = [
        run(weekly, "succeeded", at(0), seconds=40, trigger="schedule"),
        run(weekly, "succeeded", at(1), seconds=60, trigger="schedule"),
        run(weekly, "failed", at(1, 15), seconds=5),
        run(weekly, "waiting", at(0, 14)),
        run(alert, "cancelled", at(4), seconds=2, trigger="webhook"),
        run(alert, "running", at(0, 16), trigger="webhook"),
        run(alert, "succeeded", at(9), seconds=1),  # before the period
    ]
    steps = [
        step(runs[0], "get_data", "succeeded", seconds=2),
        step(runs[0], "analyse", "succeeded", seconds=30),
        step(runs[1], "get_data", "succeeded", attempts=3, seconds=4),
        step(runs[1], "analyse", "succeeded", seconds=50),
        step(runs[2], "get_data", "failed", attempts=3, seconds=6),
        step(runs[2], "analyse", "skipped"),
        step(runs[3], "approval", "waiting"),
        step(runs[6], "get_data", "succeeded", seconds=1),  # of a run before the period
    ]
    with session_scope() as db:
        db.add_all([weekly, alert])
        db.flush()
        db.add_all(runs)
        db.flush()
        db.add_all(steps)
    weekly_id, alert_id = str(weekly.id), str(alert.id)

    used = alice.get("/users/me/usage/history", params={"days": 7}).json()

    assert used["runs"] == {
        "total": 6,
        "succeeded": 2,
        "failed": 1,
        "cancelled": 1,
        "in_progress": 2,
        "by_trigger": {"manual": 2, "schedule": 2, "webhook": 2},
        "complete": True,
        "runs_kept": 500,
    }
    assert used["workflows"] == [
        {
            "workflow_id": weekly_id,
            "name": "Weekly report",
            "runs": 4,
            "succeeded": 2,
            "failed": 1,
            "cancelled": 0,
            "in_progress": 1,
            "median_duration_ms": 50_000,  # of 40 and 60 seconds
        },
        {
            "workflow_id": alert_id,
            "name": "Alert",
            "runs": 2,
            "succeeded": 0,
            "failed": 0,
            "cancelled": 1,
            "in_progress": 1,
            "median_duration_ms": None,
        },
    ]
    assert used["steps"] == [
        # 2, 4 and 6 seconds; two of the three needed two further attempts each
        {"type": "get_data", "ended": 3, "failed": 1, "further_attempts": 4, "median_duration_ms": 4_000},
        {"type": "analyse", "ended": 2, "failed": 0, "further_attempts": 0, "median_duration_ms": 40_000},
    ]
    days = {day["day"]: day for day in used["daily"]}
    today, yesterday = (str(utcnow().date() - timedelta(days=back)) for back in (0, 1))
    assert (days[today]["runs"], days[today]["runs_failed"]) == (3, 0)
    assert (days[yesterday]["runs"], days[yesterday]["runs_failed"]) == (2, 1)


def test_a_renamed_workflow_is_listed_once_under_its_newest_name(alice):
    me = user_id(alice)
    flow = workflow(me, "Old name")
    first = run(flow, "succeeded", at(2), seconds=1)
    flow.name = "New name"
    second = run(flow, "succeeded", at(0), seconds=1)
    with session_scope() as db:
        db.add(flow)
        db.flush()
        db.add_all([second, first])

    used = alice.get("/users/me/usage/history").json()

    assert [(row["name"], row["runs"]) for row in used["workflows"]] == [("New name", 2)]


def test_the_page_is_told_when_older_runs_may_have_been_deleted(alice, settings):
    settings.max_runs_kept_per_user = 2
    me = user_id(alice)
    flow = workflow(me, "Hourly")
    with session_scope() as db:
        db.add(flow)
        db.flush()
        db.add_all([run(flow, "succeeded", at(0, hour), seconds=1) for hour in (1, 2)])

    runs = alice.get("/users/me/usage/history").json()["runs"]

    assert runs["complete"] is False and runs["runs_kept"] == 2


def test_without_workflows_there_is_no_part_about_runs(alice, settings):
    me = user_id(alice)
    flow = workflow(me, "Left over")
    with session_scope() as db:
        db.add(flow)
        db.flush()
        db.add(run(flow, "succeeded", at(0), seconds=1))
    settings.workflows_enabled = False

    used = alice.get("/users/me/usage/history").json()

    assert used["runs"] is None and used["workflows"] == [] and used["steps"] == []
    assert sum(day["runs"] for day in used["daily"]) == 0


def test_a_cost_is_estimated_only_with_all_three_prices(alice, settings):
    me = user_id(alice)
    with session_scope() as db:
        db.add(call(me, at(0), prompt=1_000_000, cached=400_000, completion=200_000))
    settings.model_price_input_per_million = 0.5
    settings.model_price_output_per_million = 2.0

    assert alice.get("/users/me/usage/history").json()["cost"] is None

    settings.model_price_cached_input_per_million = 0.25

    # 600,000 fresh tokens at 0.50, 400,000 cached at 0.25 and 200,000 written at 2.00 a million
    assert alice.get("/users/me/usage/history").json()["cost"] == {
        "amount": 0.8,
        "input_per_million": 0.5,
        "cached_input_per_million": 0.25,
        "output_per_million": 2.0,
    }


def test_a_price_variable_that_is_set_but_empty_means_no_price(monkeypatch):
    monkeypatch.setenv("MODEL_PRICE_INPUT_PER_MILLION", "")
    monkeypatch.setenv("MODEL_PRICE_OUTPUT_PER_MILLION", "0.6")

    settings = Settings(_env_file=None)

    assert settings.model_price_input_per_million is None
    assert settings.model_price_output_per_million == 0.6


def test_the_activity_of_another_account_is_not_counted(alice, bob):
    hers = user_id(alice)
    flow = workflow(hers, "Hers")
    counted = run(flow, "succeeded", at(0), seconds=1)
    with session_scope() as db:
        db.add_all([turn(hers, "completed", at(0)), call(hers, at(0), prompt=10), flow])
        db.flush()
        db.add(counted)
        db.flush()
        db.add(step(counted, "get_data", "succeeded", seconds=1))
        db.add(ModelCall(user_id=None, model="big", outcome="answered", created_at=at(0)))  # of a deleted account

    used = bob.get("/users/me/usage/history").json()

    assert used["analyses"]["total"] == 0 and used["models"] == [] and used["runs"]["total"] == 0
    assert used["steps"] == [] and used["workflows"] == []
    assert all(value == 0 for day in used["daily"] for key, value in day.items() if key != "day")
    assert alice.get("/users/me/usage/history").json()["models"][0]["calls"] == 1


@pytest.mark.parametrize("days", [0, 91, "week"])
def test_a_period_outside_one_to_ninety_days_is_refused(alice, days):
    assert alice.get("/users/me/usage/history", params={"days": days}).status_code == 422
    assert alice.get("/users/me/usage/history/export", params={"days": days}).status_code == 422


def test_the_history_needs_a_sign_in(anon):
    assert anon.get("/users/me/usage/history").status_code == 401
    assert anon.get("/users/me/usage/history/export").status_code == 401


def test_the_export_has_one_line_for_each_day(alice):
    me = user_id(alice)
    with session_scope() as db:
        db.add_all(
            [
                turn(me, "failed", at(1)),
                call(me, at(1), prompt=120, cached=20, completion=30),
                call(me, at(1, 13), outcome="failed"),
            ]
        )

    response = alice.get("/users/me/usage/history/export", params={"days": 3})

    today = utcnow().date()
    assert response.status_code == 200
    assert response.headers["content-type"] == "text/csv; charset=utf-8"
    assert response.headers["content-disposition"] == (
        f'attachment; filename="usage-{today - timedelta(days=2)}-to-{today}.csv"'
    )
    rows = list(csv.reader(io.StringIO(response.text)))
    assert rows == [
        [
            "day",
            "analyses",
            "analyses_failed",
            "runs",
            "runs_failed",
            "model_calls",
            "model_calls_failed",
            "prompt_tokens",
            "cached_tokens",
            "completion_tokens",
        ],
        [str(today - timedelta(days=2)), "0", "0", "0", "0", "0", "0", "0", "0", "0"],
        [str(today - timedelta(days=1)), "1", "1", "0", "0", "2", "1", "120", "20", "30"],
        [str(today), "0", "0", "0", "0", "0", "0", "0", "0", "0"],
    ]
