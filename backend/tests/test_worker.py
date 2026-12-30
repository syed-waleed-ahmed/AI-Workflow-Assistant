"""The worker's hold on a turn, its shutdown, the site-wide model allowance, and housekeeping."""

from __future__ import annotations

import inspect
import threading
import time
import uuid
from datetime import timedelta

import pytest
from sqlalchemy import event, func, select, update

from app.agents.llm import CallRecord
from app.api.v1 import datasets as dataset_routes
from app.core.db import get_engine, session_scope, utcnow
from app.models import Analysis, AnalysisEvent, AnalysisMessage, ModelCall, Report, UsageRecord
from app.workers import lease as leases
from app.workers.analysis_worker import KEEP_EVENTS_DAYS, AnalysisWorker, worker
from app.workers.lease import Lease, LeaseLost
from tests.conftest import AGGREGATE_BY_REGION, DONE, PASSWORD, batch

QUESTION = "Which region has the most revenue?"


@pytest.fixture
def dataset_id(alice, sales_csv) -> str:
    return alice.upload(sales_csv).json()["id"]


@pytest.fixture(autouse=True)
def _running_again():
    yield
    worker._stop.clear()


def start(client, dataset_id: str) -> uuid.UUID:
    response = client.post("/analyses", json={"dataset_id": dataset_id, "question": QUESTION})
    assert response.status_code == 202, response.text
    return uuid.UUID(response.json()["id"])


def stored(analysis_id: uuid.UUID) -> Analysis:
    with session_scope() as db:
        return db.get(Analysis, analysis_id)


def labels(analysis_id: uuid.UUID) -> list[str]:
    with session_scope() as db:
        return list(db.scalars(select(AnalysisEvent.label).where(AnalysisEvent.analysis_id == analysis_id)))


# ---------------------------------------------------------------- lease


def test_the_heartbeat_goes_on_while_the_run_waits(alice, dataset_id, scripted, monkeypatch):
    """A wait for the model can take minutes and writes no progress in the meantime."""
    monkeypatch.setattr(leases, "HEARTBEAT_SECONDS", 0.02)
    seen = []

    def wait_for_the_model(_control) -> None:
        before = stored(analysis_id).heartbeat_at
        time.sleep(0.3)
        seen.append(stored(analysis_id).heartbeat_at > before)

    scripted(on_chat=wait_for_the_model)
    analysis_id = start(alice, dataset_id)
    worker.process_next()
    assert seen and all(seen)
    assert stored(analysis_id).status == "completed" and stored(analysis_id).claim_token is None
    assert not [thread for thread in threading.enumerate() if thread.name.startswith("heartbeat-")]


def test_a_run_that_another_worker_took_over_saves_nothing(alice, dataset_id, scripted):
    """Otherwise the older run would overwrite the newer one's result when it finishes later."""
    newer = uuid.uuid4()

    def taken_over(_control) -> None:
        with session_scope() as db:
            db.execute(update(Analysis).where(Analysis.id == analysis_id).values(claim_token=newer))

    scripted(on_chat=taken_over)
    analysis_id = start(alice, dataset_id)
    assert worker.process_next() is True
    analysis = stored(analysis_id)
    assert analysis.status == "running" and analysis.claim_token == newer and analysis.error is None
    with session_scope() as db:
        assert db.scalar(select(func.count()).select_from(Report)) == 0
        assert db.scalar(select(func.count()).select_from(UsageRecord)) == 0
        # What it asked the model is spent all the same.
        assert db.scalar(select(func.count()).select_from(ModelCall)) > 0


def test_a_lost_lease_refuses_every_later_write(alice, dataset_id):
    analysis_id = start(alice, dataset_id)
    lease = worker._claim()
    stranger = Lease(Analysis, analysis_id, uuid.uuid4())
    with pytest.raises(LeaseLost), session_scope() as db:
        stranger.write(db, status="completed")
    with pytest.raises(LeaseLost):
        stranger.check()
    lease.check()
    with session_scope() as db:
        lease.write(db, error="still mine")
    assert stored(analysis_id).status == "running" and stored(analysis_id).error == "still mine"


def test_deleting_the_account_during_a_run_ends_it_quietly(alice, dataset_id, scripted, caplog):
    def leave(_control) -> None:
        response = alice.post("/users/me/delete", json={"password": PASSWORD})
        assert response.status_code == 204, response.text

    scripted(on_chat=leave)
    analysis_id = start(alice, dataset_id)
    assert worker.process_next() is True
    assert stored(analysis_id) is None
    assert "crashed" not in caplog.text and "Traceback" not in caplog.text
    with session_scope() as db:
        calls = db.scalars(select(ModelCall)).all()
    # The allowance they came out of is the site's, so the calls stay, without the account.
    assert calls and all(call.user_id is None for call in calls)


def test_a_cancelled_run_that_was_interrupted_is_not_started_again(alice, dataset_id):
    analysis_id = start(alice, dataset_id)
    worker._claim()
    alice.post(f"/analyses/{analysis_id}/cancel")
    with session_scope() as db:
        db.execute(update(Analysis).values(heartbeat_at=utcnow() - timedelta(hours=1)))
    worker.recover_stale()
    assert stored(analysis_id).status == "cancelled" and stored(analysis_id).cancel_requested is False


# ---------------------------------------------------------------- shutdown


def test_a_run_that_reaches_a_checkpoint_during_shutdown_is_handed_back(alice, dataset_id, scripted):
    gateway = scripted(on_chat=lambda _control: worker._stop.set())
    analysis_id = start(alice, dataset_id)
    worker.process_next()
    analysis = stored(analysis_id)
    assert (analysis.status, analysis.attempts, analysis.claim_token) == ("queued", 0, None)
    assert "restarting" in labels(analysis_id)[-1] and gateway.usage.llm_calls < 4

    # The next process picks it up at once, without waiting for a lease to expire.
    worker._stop.clear()
    scripted()
    assert worker.process_next() is True
    assert stored(analysis_id).status == "completed"


def test_a_run_that_is_stuck_in_a_request_is_handed_back_as_well(alice, dataset_id, scripted):
    waiting, answered = threading.Event(), threading.Event()

    def slow_model(_control) -> None:
        waiting.set()
        answered.wait(10)

    gateway = scripted(on_chat=slow_model)
    analysis_id = start(alice, dataset_id)
    other = AnalysisWorker(lambda: gateway)
    other.start(1)
    assert waiting.wait(10)
    threads = list(other._threads)
    other.stop(timeout=0.1)
    assert stored(analysis_id).status == "queued" and stored(analysis_id).attempts == 0

    answered.set()  # the answer arrives after all, too late to count
    for thread in threads:
        thread.join(10)
    assert stored(analysis_id).status == "queued"
    with session_scope() as db:
        assert db.scalar(select(func.count()).select_from(Report)) == 0


def test_a_turn_the_user_cancelled_is_not_queued_again_by_a_shutdown(alice, dataset_id, scripted):
    def cancel_and_stop(_control) -> None:
        alice.post(f"/analyses/{analysis_id}/cancel")
        worker._stop.set()

    scripted(on_chat=cancel_and_stop)
    analysis_id = start(alice, dataset_id)
    worker.process_next()
    assert stored(analysis_id).status == "cancelled"


# ---------------------------------------------------------------- the site-wide allowance


def spend(calls: int, *, hours_ago: float = 1, minutes_apart: float = 0) -> None:
    with session_scope() as db:
        for index in range(calls):
            made = utcnow() - timedelta(hours=hours_ago) + timedelta(minutes=index * minutes_apart)
            db.add(ModelCall(user_id=None, model="m", outcome="answered", created_at=made))


def test_every_request_to_the_model_is_recorded(alice, dataset_id, scripted):
    gateway = scripted(chat=[batch(AGGREGATE_BY_REGION), DONE])
    analysis_id = start(alice, dataset_id)
    worker.process_next()
    with session_scope() as db:
        calls = db.scalars(select(ModelCall)).all()
    assert len(calls) == gateway.usage.llm_calls == 4
    assert {call.analysis_id for call in calls} == {analysis_id}
    assert sum(call.prompt_tokens + call.completion_tokens for call in calls) == gateway.usage.total_tokens


def test_a_new_analysis_is_refused_when_the_site_has_no_calls_left(alice, dataset_id, settings):
    settings.daily_model_call_limit = 20  # a turn may need 8
    spend(12)
    assert alice.get("/users/me/usage").json()["analyses_available"] is True
    spend(1, hours_ago=3)
    usage = alice.get("/users/me/usage").json()
    assert usage["analyses_available"] is False and usage["analyses_available_at"]

    refused = alice.post("/analyses", json={"dataset_id": dataset_id, "question": QUESTION})
    error = refused.json()["error"]
    assert refused.status_code == 429 and error["code"] == "site_limit_reached"
    # One call too many; the oldest was made three hours ago.
    assert "21 hours" in error["message"] and 20.9 * 3600 < int(refused.headers["retry-after"]) <= 21 * 3600

    settings.daily_model_call_limit = 0
    assert alice.post("/analyses", json={"dataset_id": dataset_id, "question": QUESTION}).status_code == 202


def test_turns_in_progress_count_with_the_calls_they_may_still_make(alice, bob, dataset_id, sales_csv, settings):
    settings.daily_model_call_limit = 15
    other = bob.upload(sales_csv).json()["id"]
    start(alice, dataset_id)
    refused = bob.post("/analyses", json={"dataset_id": other, "question": QUESTION})
    assert refused.status_code == 429 and "10 minutes" in refused.json()["error"]["message"]
    settings.daily_model_call_limit = 16
    start(bob, other)


def test_calls_from_more_than_a_day_ago_do_not_count(alice, dataset_id, settings):
    settings.daily_model_call_limit = 10
    spend(50, hours_ago=25)
    start(alice, dataset_id)


# ---------------------------------------------------------------- housekeeping


def test_old_progress_events_are_deleted_and_recent_ones_kept(alice, dataset_id, scripted, monkeypatch):
    scripted()
    old = start(alice, dataset_id)
    worker.process_next()
    recent = start(alice, dataset_id)
    worker.process_next()
    with session_scope() as db:
        long_ago = utcnow() - timedelta(days=KEEP_EVENTS_DAYS + 1)
        db.execute(update(AnalysisEvent).where(AnalysisEvent.analysis_id == old).values(created_at=long_ago))
    monkeypatch.setattr(worker, "_cleaned_at", float("-inf"))
    worker.clean_up()
    assert labels(old) == [] and labels(recent)
    # The report still shows how it was computed.
    message = alice.get(f"/analyses/{old}").json()["messages"][1]
    assert alice.get(f"/reports/{message['report_id']}").json()["content"]["methodology"]


def test_the_report_list_does_not_read_the_reports(alice, dataset_id, scripted):
    scripted()
    start(alice, dataset_id)
    worker.process_next()
    statements: list[str] = []

    def record(_conn, _cursor, statement, *_rest) -> None:
        statements.append(statement)

    event.listen(get_engine(), "before_cursor_execute", record)
    try:
        listing = alice.get("/reports").json()
    finally:
        event.remove(get_engine(), "before_cursor_execute", record)
    assert listing["items"][0]["executive_summary"] == "NA leads on revenue." and listing["total"] == 1
    query = next(statement for statement in statements if "executive_summary" in statement)
    # Named once, inside the function that takes the summary out of it.
    assert query.count("reports.content") == 1 and ("JSON_EXTRACT(reports.content" in query or "->>" in query)


def test_deleting_a_report_finds_its_message_through_an_index():
    assert "ix_analysis_messages_report_id" in {index.name for index in AnalysisMessage.__table__.indexes}


def test_an_upload_does_not_query_the_database_on_the_event_loop():
    assert not inspect.iscoroutinefunction(dataset_routes._upload_user_id)
    source = inspect.getsource(dataset_routes.upload_dataset)
    assert "db.get" not in source and "_upload_user_id(" not in source


def test_a_call_record_holds_what_the_provider_reports():
    record = CallRecord("m", "answered", 12, prompt_tokens=100, cached_tokens=60, completion_tokens=5)
    assert record.cached_tokens <= record.prompt_tokens
