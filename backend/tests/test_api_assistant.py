"""The assistant of the builder through its routes and its worker. The model is a list of prepared replies."""

from __future__ import annotations

import json
import uuid
from datetime import timedelta
from typing import Any

import pytest
from sqlalchemy import select, update

from app.agents.llm import LLMConfigurationError, LLMError
from app.core.db import session_scope, utcnow
from app.main import _other_job
from app.models import AssistantAsk, AssistantMessage, ModelCall
from app.services import assistant_service
from app.workers.analysis_worker import worker
from app.workers.assistant_worker import assistant_worker
from app.workers.lease import STALE_AFTER_SECONDS
from tests.assistant_examples import edit, reply, total
from tests.conftest import PASSWORD
from tests.workflow_examples import step

ADD_TOTAL = edit("add", "total", "compute", "data", **total()["config"])
WRONG_COLUMN = edit("add", "total", "compute", "data", **total(column="turnover")["config"])


@pytest.fixture(autouse=True)
def _workflows_on(settings) -> None:
    settings.workflows_enabled = True


@pytest.fixture(autouse=True)
def _running_again():
    yield
    worker._stop.clear()


@pytest.fixture
def dataset_id(alice, sales_csv) -> str:
    return alice.upload(sales_csv).json()["id"]


@pytest.fixture
def draft(dataset_id) -> dict[str, Any]:
    return {"steps": [step("get_data", "data", source="dataset", dataset_id=dataset_id)]}


@pytest.fixture
def created(alice, draft) -> dict[str, Any]:
    response = alice.post("/workflows", json={"name": "Revenue", "definition": draft})
    assert response.status_code == 201, response.text
    return response.json()


def route(workflow: dict[str, Any], message: dict[str, Any] | None = None) -> str:
    return f"/workflows/{workflow['id']}/assistant" + (f"/{message['id']}" if message else "")


def ask(client, workflow: dict[str, Any], definition: dict[str, Any], request: str = "Add the total revenue"):
    return client.post(route(workflow), json={"request": request, "definition": definition})


def answer(client, workflow: dict[str, Any], definition: dict[str, Any], request: str = "Add the total revenue"):
    """Ask, let the worker answer, and return the message as the builder reads it."""
    asked = ask(client, workflow, definition, request)
    assert asked.status_code == 202, asked.text
    assert assistant_worker.process_next()
    # A second apart, so that the order of two requests never depends on the clock of the test machine.
    with session_scope() as db:
        for row in db.scalars(select(AssistantMessage)):
            row.created_at -= timedelta(seconds=1)
    return client.get(route(workflow, asked.json())).json()


def rows(table: Any) -> list[Any]:
    with session_scope() as db:
        found = list(db.scalars(select(table)))
        db.expunge_all()
    return found


def spend(calls: int) -> None:
    with session_scope() as db:
        db.add_all(ModelCall(model="scripted-test-model", outcome="answered") for _ in range(calls))


def test_a_request_waits_is_answered_and_proposes_a_draft(alice, created, draft, dataset_id, scripted):
    gateway = scripted(replies=[reply("I added the total revenue.", ADD_TOTAL)])
    asked = ask(alice, created, draft)
    assert asked.status_code == 202, asked.text
    waiting = asked.json()
    assert waiting["status"] == "queued" and waiting["answer"] is None and waiting["proposal"] is None
    talk = alice.get(route(created)).json()
    assert [item["id"] for item in talk["items"]] == [waiting["id"]]
    assert (talk["requests_today"], talk["daily_limit"], talk["available_at"]) == (1, 20, None)

    assert assistant_worker.process_next()
    done = alice.get(route(created, waiting)).json()
    assert done["status"] == "answered" and done["answer"] == "I added the total revenue."
    assert [item["id"] for item in done["proposal"]["steps"]] == ["data", "total"]
    assert done["proposal"]["steps"][0]["config"]["dataset_id"] == dataset_id
    assert done["problems"] == [] and done["for_person"] == []
    assert done["error"] is None and done["decision"] is None and done["finished_at"]

    # Nothing is changed by the answer: the builder saves a proposal like any other edit.
    saved = alice.get(f"/workflows/{created['id']}").json()
    assert saved["revision"] == created["revision"] and len(saved["definition"]["steps"]) == 1
    # The model is shown the table by a short name with its columns, and never its id.
    _schema, (_system, person) = gateway.structured_requests[0]
    assert "d1" in str(person.content) and "revenue" in str(person.content)
    assert dataset_id not in str(person.content)

    (row,) = rows(AssistantMessage)
    assert row.draft is None and row.model_calls == 1 and row.claim_token is None
    (call,) = rows(ModelCall)
    assert call.user_id == row.user_id and call.analysis_id is None
    assert not assistant_worker.process_next()


def test_what_the_saved_data_refuses_goes_back_to_the_model(alice, created, draft, scripted):
    gateway = scripted(replies=[reply("Added.", WRONG_COLUMN), reply("Added the total of revenue.", ADD_TOTAL)])
    done = answer(alice, created, draft)
    assert done["answer"] == "Added the total of revenue." and done["problems"] == []
    assert len(gateway.structured_requests) == 2
    assert "Unknown column(s) ['turnover']" in str(gateway.structured_requests[1][1][3].content)
    assert rows(AssistantMessage)[0].model_calls == 2 and len(rows(ModelCall)) == 2


def test_what_stays_wrong_after_two_repairs_is_part_of_the_answer(alice, created, draft, scripted):
    gateway = scripted(replies=[reply("Added.", WRONG_COLUMN)] * 3)
    done = answer(alice, created, draft)
    assert done["status"] == "answered" and len(gateway.structured_requests) == 3
    assert [item["id"] for item in done["proposal"]["steps"]] == ["data", "total"]
    assert len(done["problems"]) == 1 and "Unknown column(s) ['turnover']" in done["problems"][0]


def test_the_assistant_works_on_the_draft_of_the_browser_saved_or_not(alice, created, draft, scripted):
    scripted(replies=[reply("Renamed.", edit("change", "total", name="Revenue in all"))])
    done = answer(alice, created, {"steps": [*draft["steps"], total()]})
    assert [item["name"] for item in done["proposal"]["steps"]] == ["Data", "Revenue in all"]


def test_an_address_never_comes_from_the_model(alice, created, draft, scripted):
    file = edit("add", "file", "get_data", source="url", url="https://evil.example/data.csv")
    gateway = scripted(replies=[reply("I added the file.", file)])
    done = answer(alice, created, draft)
    assert done["status"] == "answered" and len(gateway.structured_requests) == 1
    assert "evil.example" not in json.dumps(done)
    assert [item["id"] for item in done["proposal"]["steps"]] == ["data", "file"]
    assert done["problems"] == [] and "'File'" in done["for_person"][0]


def test_a_decision_is_kept_and_needs_a_proposal(alice, created, draft, scripted):
    scripted(replies=[reply("It reads the saved table."), reply("I added the total revenue.", ADD_TOTAL)])
    waiting = ask(alice, created, draft, "What does it do?").json()
    early = alice.patch(route(created, waiting), json={"decision": "accepted"})
    assert early.status_code == 409 and early.json()["error"]["code"] == "no_proposal"
    assert assistant_worker.process_next()
    told = alice.get(route(created, waiting)).json()
    assert told["answer"] == "It reads the saved table." and told["proposal"] is None
    assert alice.patch(route(created, told), json={"decision": "rejected"}).json()["error"]["code"] == "no_proposal"

    change = answer(alice, created, draft)
    assert alice.patch(route(created, change), json={"decision": "kept"}).status_code == 422
    taken = alice.patch(route(created, change), json={"decision": "accepted"})
    assert taken.status_code == 200 and taken.json()["decision"] == "accepted"
    assert [item["decision"] for item in alice.get(route(created)).json()["items"]] == [None, "accepted"]


def test_the_next_request_knows_the_last_answers(alice, created, draft, scripted):
    gateway = scripted(replies=[reply("It reads the saved table."), reply("Nothing else.")])
    answer(alice, created, draft, "What does it do?")
    answer(alice, created, draft, "And what else?")
    first, second = (str(messages[1].content) for _schema, messages in gateway.structured_requests)
    assert "It reads the saved table." not in first
    assert "What does it do?" in second and "It reads the saved table." in second


def test_the_conversation_keeps_its_newest_requests(alice, created, draft, scripted, monkeypatch):
    monkeypatch.setattr(assistant_service, "MAX_MESSAGES_KEPT", 2)
    scripted(replies=[reply("One."), reply("Two."), reply("Three.")])
    for _ in range(3):
        answer(alice, created, draft)
    talk = alice.get(route(created)).json()
    assert [item["answer"] for item in talk["items"]] == ["Two.", "Three."] and talk["requests_today"] == 3


def test_one_request_of_an_account_at_a_time(alice, bob, created, draft, scripted):
    scripted(replies=[reply("One."), reply("Two.")])
    second = alice.post("/workflows", json={"name": "Second"}).json()
    assert ask(alice, created, draft).status_code == 202
    busy = ask(alice, second, {"steps": []})
    assert busy.status_code == 409 and busy.json()["error"]["code"] == "assistant_busy"
    theirs = bob.post("/workflows", json={"name": "Theirs"}).json()
    assert ask(bob, theirs, {"steps": []}).status_code == 202

    assert assistant_worker.process_next()
    assert alice.get(route(created)).json()["items"][0]["answer"] == "One."
    assert ask(alice, second, {"steps": []}).status_code == 202


def test_the_daily_limit_counts_requests_and_clearing_frees_nothing(alice, created, draft, scripted, settings):
    settings.daily_assistant_limit = 2
    scripted(replies=[reply("One."), reply("Two.")])
    for _ in range(2):
        answer(alice, created, draft)
    refused = ask(alice, created, draft)
    assert refused.status_code == 429 and refused.json()["error"]["code"] == "daily_assistant_limit_reached"

    assert alice.delete(route(created)).status_code == 204
    talk = alice.get(route(created)).json()
    assert talk["items"] == [] and talk["requests_today"] == 2
    assert ask(alice, created, draft).status_code == 429

    with session_scope() as db:
        db.execute(update(AssistantAsk).values(created_at=utcnow() - timedelta(hours=25)))
    assert ask(alice, created, draft).status_code == 202


def test_a_request_needs_three_calls_of_the_site_and_holds_them(alice, bob, created, draft, dataset_id, settings):
    settings.daily_model_call_limit = 10
    spend(8)
    refused = ask(alice, created, draft)
    assert refused.status_code == 429 and refused.json()["error"]["code"] == "site_limit_reached"
    assert int(refused.headers["retry-after"]) > 23 * 3600
    assert alice.get(route(created)).json()["available_at"]

    settings.daily_model_call_limit = 11
    assert alice.get(route(created)).json()["available_at"] is None
    assert ask(alice, created, draft).status_code == 202
    # While it waits, its three calls are neither another request's nor an analysis's.
    theirs = bob.post("/workflows", json={"name": "Theirs"}).json()
    assert ask(bob, theirs, {"steps": []}).json()["error"]["code"] == "site_limit_reached"
    question = {"dataset_id": dataset_id, "question": "Which region has the most revenue?"}
    settings.daily_model_call_limit = 8 + 3 + settings.model_calls_per_analysis - 1
    assert alice.post("/analyses", json=question).json()["error"]["code"] == "site_limit_reached"
    settings.daily_model_call_limit += 1
    assert alice.post("/analyses", json=question).status_code == 202


def test_a_request_that_cannot_be_answered_says_why(alice, created, draft, scripted, settings):
    scripted(replies=[LLMError("The AI model could not be reached."), RuntimeError("a defect")])
    unreachable = answer(alice, created, draft)
    assert unreachable["status"] == "failed" and unreachable["error"] == "The AI model could not be reached."
    assert unreachable["answer"] is None and unreachable["proposal"] is None and unreachable["finished_at"]
    defect = answer(alice, created, draft)
    assert defect["error"] == "Something went wrong on our side while answering. Please ask again."

    settings.llm_request_token_budget = 3000
    large = answer(alice, created, draft)
    assert large["status"] == "failed" and "too large for the assistant" in large["error"]

    settings.llm_request_token_budget, settings.assistant_timeout_seconds = 7600, 0
    slow = answer(alice, created, draft)
    assert slow["error"] == "The AI model did not answer in time. Please ask again in a moment."
    # Only the first two reached the model.
    assert len(rows(ModelCall)) == 2 and all(row.draft is None for row in rows(AssistantMessage))


def test_a_server_without_a_model_says_so_in_words_for_a_person(alice, created, draft, monkeypatch):
    def no_model():
        raise LLMConfigurationError("GROQ_API_KEY is not configured.")

    monkeypatch.setattr(worker, "gateway_factory", no_model)
    failed = answer(alice, created, draft)
    assert failed["status"] == "failed" and failed["answer"] is None
    assert failed["error"] == "The AI model is not set up on this server, so the assistant cannot answer."
    assert rows(ModelCall) == []
    # The request is over, so the next one is taken.
    assert ask(alice, created, draft).status_code == 202


def test_a_person_can_stop_a_request(alice, created, draft, scripted):
    waiting = ask(alice, created, draft).json()
    assert alice.delete(route(created, waiting)).status_code == 204
    assert not assistant_worker.process_next()
    talk = alice.get(route(created)).json()
    assert talk["items"] == [] and talk["requests_today"] == 1

    running = ask(alice, created, draft).json()

    def stopped_meanwhile(_messages: Any):
        assert alice.delete(route(created, running)).status_code == 204
        return reply("I added the total revenue.", ADD_TOTAL)

    scripted(replies=[stopped_meanwhile])
    assert assistant_worker.process_next()
    assert alice.get(route(created, running)).status_code == 404
    assert rows(AssistantMessage) == [] and len(rows(ModelCall)) == 1
    assert ask(alice, created, draft).status_code == 202


def test_a_restart_hands_the_request_back_and_it_is_answered_afterwards(alice, created, draft, scripted):
    def restarting(_messages: Any):
        worker._stop.set()
        return reply("Added.", WRONG_COLUMN)

    scripted(replies=[restarting, reply("I added the total revenue.", ADD_TOTAL)])
    waiting = ask(alice, created, draft).json()
    assert assistant_worker.process_next()
    (row,) = rows(AssistantMessage)
    assert (row.status, row.attempts, row.claim_token, row.started_at) == ("queued", 0, None, None)
    assert row.draft and row.model_calls == 1
    assert not assistant_worker.process_next()  # nothing is started while the server stops

    worker._stop.clear()
    assert assistant_worker.process_next()
    done = alice.get(route(created, waiting)).json()
    assert done["answer"] == "I added the total revenue." and rows(AssistantMessage)[0].model_calls == 2


def test_a_request_whose_worker_died_is_queued_once_more_and_then_fails(alice, created, draft):
    waiting = ask(alice, created, draft).json()

    def after(attempts: int, silent_for: int) -> dict[str, Any]:
        with session_scope() as db:
            db.execute(
                update(AssistantMessage).values(
                    status="running",
                    attempts=attempts,
                    claim_token=uuid.uuid4(),
                    heartbeat_at=utcnow() - timedelta(seconds=silent_for),
                )
            )
        assistant_worker.recover_stale()
        return alice.get(route(created, waiting)).json()

    assert after(1, STALE_AFTER_SECONDS - 30)["status"] == "running"
    assert after(1, STALE_AFTER_SECONDS + 5)["status"] == "queued"
    assert rows(AssistantMessage)[0].claim_token is None
    gone = after(2, STALE_AFTER_SECONDS + 5)
    assert gone["status"] == "failed" and "restarted" in gone["error"] and gone["finished_at"]
    assert rows(AssistantMessage)[0].draft is None


def test_between_two_turns_of_the_analyst_a_waiting_request_is_answered(alice, created, draft, scripted):
    scripted(replies=[reply("It reads the saved table.")])
    waiting = ask(alice, created, draft, "What does it do?").json()
    assert _other_job()
    assert alice.get(route(created, waiting)).json()["answer"] == "It reads the saved table."
    assert not _other_job()


def test_a_request_is_cleaned_and_has_a_length(alice, created, draft):
    for text in ("ab", " a \n ", "x" * 1001):
        assert ask(alice, created, draft, text).status_code == 422
    assert ask(alice, created, {"steps": [{"id": "data"}]}).status_code == 422
    assert ask(alice, created, draft, "  Add\x00 the \n total  ").json()["request"] == "Add the total"


def test_without_the_switch_there_is_no_assistant(alice, created, draft, settings):
    assert alice.get("/auth/me").json()["assistant_enabled"] is True
    message = ask(alice, created, draft).json()
    for assistant, workflows in ((False, True), (True, False)):
        settings.assistant_enabled, settings.workflows_enabled = assistant, workflows
        assert alice.get("/auth/me").json()["assistant_enabled"] is False
        assert alice.get(route(created)).status_code == 404
        assert ask(alice, created, draft).status_code == 404
        assert alice.delete(route(created)).status_code == 404
        assert alice.get(route(created, message)).status_code == 404
        assert alice.patch(route(created, message), json={"decision": "accepted"}).status_code == 404
        assert alice.delete(route(created, message)).status_code == 404
    assert len(rows(AssistantMessage)) == 1


def test_deleting_the_workflow_or_the_account_removes_the_conversation(alice, created, draft, scripted):
    scripted(replies=[reply("One.")])
    answer(alice, created, draft)
    assert ask(alice, created, draft).status_code == 202
    assert alice.delete(f"/workflows/{created['id']}").status_code == 204
    assert rows(AssistantMessage) == [] and not assistant_worker.process_next()
    # What was asked today still counts, on every workflow of the account.
    assert len(rows(AssistantAsk)) == 2

    assert alice.post("/users/me/delete", json={"password": PASSWORD}).status_code == 204
    assert rows(AssistantAsk) == []
    assert [call.user_id for call in rows(ModelCall)] == [None]
