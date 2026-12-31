"""Triggers through the API: what their owner can do, and what the address of a webhook answers."""

from __future__ import annotations

import hashlib
import hmac
import logging
import time
import uuid
from datetime import datetime
from typing import Any

import pytest
from cryptography.fernet import Fernet
from sqlalchemy import select

from app import cli
from app.core.db import session_scope, utcnow
from app.core.error_tracking import without_hook_address
from app.core.exceptions import AuthenticationError, NotFoundError
from app.core.logging import JsonFormatter, without_hook_token
from app.models import RunEvent, Trigger, TriggerEvent
from app.services import trigger_service
from app.workers.workflow_worker import HEAVY_STEPS, LIGHT_STEPS, WorkflowWorker
from tests.conftest import PASSWORD
from tests.workflow_examples import approval, step

ORDERS = step("get_data", "orders", source="newest_dataset", name="Orders")
EVERY_DAY = {"frequency": "daily", "hour": 9, "minute": 0, "timezone": "Europe/Rome"}
NOBODY = "/api/v1/hooks/" + "x" * 43  # an address that was never given out
BODY = b'{"event": "order.paid", "id": 1}'
SECRETS = ("address", "signing_secret")
# The two headers of a signed request, the same that a webhook message of a workflow carries.
TIMESTAMP, SIGNATURE = "X-Workflow-Timestamp", "X-Workflow-Signature"


@pytest.fixture(autouse=True)
def keys(settings) -> str:
    settings.workflows_enabled = True
    settings.credentials_keys = Fernet.generate_key().decode()
    return settings.credentials_keys


def publish(client, *steps: dict[str, Any], name: str = "Report") -> str:
    created = client.post("/workflows", json={"name": name, "definition": {"steps": list(steps)}})
    assert created.status_code == 201, created.text
    workflow_id = created.json()["id"]
    assert client.post(f"/workflows/{workflow_id}/publish", json={"revision": 1}).status_code == 200
    return workflow_id


@pytest.fixture
def report(alice, sales_csv) -> str:
    """A published workflow of one step. Its runs succeed: their owner has a dataset with the name Orders."""
    assert alice.upload(sales_csv, name="Orders").status_code == 201
    return publish(alice, ORDERS)


def add(client, workflow_id: str, **body: Any) -> dict[str, Any]:
    created = client.post(f"/workflows/{workflow_id}/triggers", json=body)
    assert created.status_code == 201, created.text
    return created.json()


@pytest.fixture
def webhook(alice, report) -> dict[str, Any]:
    return add(alice, report, kind="webhook")


def listed(client, workflow_id: str) -> list[dict[str, Any]]:
    return client.get(f"/workflows/{workflow_id}/triggers").json()["items"]


def signed(secret: str, body: bytes, at: float | None = None) -> dict[str, str]:
    """What a sender does: HMAC-SHA256 over the time, a dot and the body, with the signing secret as the key."""
    timestamp = str(int(time.time() if at is None else at))
    code = hmac.new(secret.encode(), f"{timestamp}.".encode() + body, hashlib.sha256).hexdigest()
    return {TIMESTAMP: timestamp, SIGNATURE: f"sha256={code}"}


def send(client, address: str, body: bytes = BODY, headers: dict[str, str] | None = None) -> Any:
    """A request from outside: to the address as it was shown, with no CSRF token."""
    return client.http.post(address, content=body, headers=headers or {})


def receive(db: Any, found: trigger_service.Listening, headers: dict[str, str]) -> trigger_service.Received:
    """What the route does with a request, once it has found the webhook."""
    return trigger_service.receive(
        db,
        found,
        body=BODY,
        timestamp=headers.get(TIMESTAMP),
        signature=headers.get(SIGNATURE),
        idempotency_key=None,
        now=utcnow(),
    )


def error(response: Any) -> tuple[int, str, str]:
    return response.status_code, response.json()["error"]["code"], response.json()["error"]["message"]


def first_event(run_id: str) -> str:
    with session_scope() as db:
        said = select(RunEvent.message).where(RunEvent.run_id == uuid.UUID(run_id)).order_by(RunEvent.id)
        return db.scalars(said).first()


def log_of_the_server(caplog) -> str:
    """What the application has logged, as it is written. The client of these tests has a log of its own."""
    return " ".join(JsonFormatter().format(record) for record in caplog.records if record.name.startswith("app"))


def work() -> None:
    worker = WorkflowWorker()
    while worker.collect_analyses() or worker.process_next(LIGHT_STEPS) or worker.process_next(HEAVY_STEPS):
        pass


# ---------------------------------------------------------------- the routes of the owner


def test_the_owner_adds_lists_changes_and_deletes_a_trigger(alice, report):
    created = add(alice, report, kind="schedule", schedule=EVERY_DAY)
    assert (created["kind"], created["enabled"], created["workflow_id"]) == ("schedule", True, report)
    assert created["schedule"] == {**EVERY_DAY, "weekday": None, "day": None}
    assert created["schedule_text"] == "every day at 09:00 (Europe/Rome)"
    assert datetime.fromisoformat(created["next_at"]) > datetime.fromisoformat(created["created_at"])
    assert (created["note"], created["last_run"], created["schedules_exact"]) == (None, None, False)
    assert (created["address"], created["signing_secret"], created["address_hint"]) == (None, None, None)
    assert (created["dataset_name"], created["require_signature"]) == (None, None)
    assert listed(alice, report) == [{key: value for key, value in created.items() if key not in SECRETS}]

    changed = alice.patch(f"/triggers/{created['id']}", json={"enabled": False}).json()
    assert (changed["enabled"], changed["next_at"]) == (False, None)
    weekly = {"frequency": "weekly", "weekday": 0, "hour": 7, "minute": 30, "timezone": "UTC"}
    changed = alice.patch(f"/triggers/{created['id']}", json={"enabled": True, "schedule": weekly}).json()
    assert changed["schedule_text"] == "every Monday at 07:30 (UTC)"
    assert datetime.fromisoformat(changed["next_at"]).strftime("%A %H:%M") == "Monday 07:30"
    assert listed(alice, report) == [changed]

    assert alice.delete(f"/triggers/{created['id']}").status_code == 204
    assert listed(alice, report) == []
    for method, path, body in (("PATCH", "", {"enabled": True}), ("DELETE", "", None), ("POST", "/rotate", None)):
        gone = alice.request(method, f"/triggers/{created['id']}{path}", json=body)
        assert error(gone) == (404, "not_found", "Trigger not found.")
    assert alice.get(f"/workflows/{uuid.uuid4()}/triggers").status_code == 404


def test_a_server_that_is_awake_at_every_minute_says_so(alice, report, settings):
    settings.schedules_exact = True
    assert add(alice, report, kind="schedule", schedule=EVERY_DAY)["schedules_exact"] is True
    assert listed(alice, report)[0]["schedules_exact"] is True


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"kind": "email"},
        {"kind": "webhook", "workflow_id": str(uuid.uuid4())},
        {"kind": "webhook", "user_id": str(uuid.uuid4())},
        {"kind": "webhook", "schedule": EVERY_DAY},
        {"kind": "webhook", "require_signature": "sometimes"},
        {"kind": "schedule"},
        {"kind": "schedule", "schedule": {**EVERY_DAY, "timezone": "Mars/Olympus"}},
        {"kind": "schedule", "schedule": {**EVERY_DAY, "timezone": "europe/rome"}},
        {"kind": "schedule", "schedule": {**EVERY_DAY, "weekday": 1}},
        {"kind": "schedule", "schedule": {**EVERY_DAY, "hour": 24}},
        {"kind": "schedule", "schedule": {"frequency": "hourly", "minute": 60, "timezone": "UTC"}},
        {"kind": "schedule", "schedule": {"frequency": "yearly", "minute": 0, "hour": 9, "timezone": "UTC"}},
        {"kind": "dataset"},
        {"kind": "dataset", "dataset_name": "   "},
        {"kind": "dataset", "dataset_name": "x" * 201},
    ],
)
def test_a_trigger_that_makes_no_sense_is_refused(alice, report, body):
    refused = alice.post(f"/workflows/{report}/triggers", json=body)
    assert refused.status_code == 422 and refused.json()["error"]["code"] == "validation_error", refused.text
    assert listed(alice, report) == []


def test_a_change_that_belongs_to_another_kind_of_trigger_is_refused(alice, report):
    schedule = add(alice, report, kind="schedule", schedule=EVERY_DAY)
    webhook = add(alice, report, kind="webhook")
    dataset = add(alice, report, kind="dataset", dataset_name="Invoices")
    before = listed(alice, report)
    for trigger, field, value in (
        (schedule, "dataset_name", "Invoices"),
        (schedule, "require_signature", False),
        (webhook, "schedule", EVERY_DAY),
        (webhook, "dataset_name", "Invoices"),
        (dataset, "schedule", EVERY_DAY),
        (dataset, "require_signature", True),
    ):
        refused = alice.patch(f"/triggers/{trigger['id']}", json={"enabled": False, field: value})
        assert error(refused) == (422, "not_for_this_kind", f"A {trigger['kind']} trigger has no `{field}`.")
    for trigger in (schedule, dataset):
        refused = alice.post(f"/triggers/{trigger['id']}/rotate")
        assert error(refused) == (422, "not_for_this_kind", "Only a webhook has an address to replace.")
    for body in ({"kind": "webhook"}, {"note": "mine"}, {"next_at": "2027-01-01T00:00:00Z"}, {"enabled": "perhaps"}):
        assert alice.patch(f"/triggers/{schedule['id']}", json=body).status_code == 422
    assert listed(alice, report) == before, "a refused change has changed nothing"

    renamed = alice.patch(f"/triggers/{dataset['id']}", json={"dataset_name": "  Receipts "})
    assert renamed.status_code == 200 and renamed.json()["dataset_name"] == "Receipts"
    assert alice.patch(f"/triggers/{dataset['id']}", json={}).json() == renamed.json()


def test_a_workflow_that_was_never_published_gets_no_trigger(alice):
    steps = {"steps": [ORDERS]}
    draft = alice.post("/workflows", json={"name": "Draft", "definition": steps}).json()["id"]
    refused = alice.post(f"/workflows/{draft}/triggers", json={"kind": "webhook"})
    assert error(refused) == (409, "not_published", "Publish the workflow before you give it a trigger.")
    assert alice.post(f"/workflows/{draft}/publish", json={"revision": 1}).status_code == 200
    assert add(alice, draft, kind="webhook")["workflow_id"] == draft


def test_a_trigger_runs_the_version_that_is_published_and_not_the_draft(alice, anon, report):
    created = add(alice, report, kind="webhook", require_signature=False)
    newer = {"steps": [ORDERS, approval("approve", "orders")]}
    assert alice.patch(f"/workflows/{report}", json={"revision": 1, "definition": newer}).status_code == 200
    run_id = send(anon, created["address"]).json()["run_id"]
    run = alice.get(f"/runs/{run_id}").json()
    assert (run["version"], run["is_test"], [each["step_id"] for each in run["steps"]]) == (1, False, ["orders"])


def test_the_two_limits_for_triggers(alice, report, settings):
    settings.max_triggers_per_workflow, settings.max_triggers_per_user = 2, 3
    first = add(alice, report, kind="dataset", dataset_name="Invoices")
    add(alice, report, kind="dataset", dataset_name="Invoices")
    refused = alice.post(f"/workflows/{report}/triggers", json={"kind": "webhook"})
    assert error(refused) == (
        429,
        "trigger_limit_reached",
        "A workflow can have 2 triggers. Delete one to add another.",
    )

    other = publish(alice, ORDERS, name="Other")
    add(alice, other, kind="schedule", schedule=EVERY_DAY)
    refused = alice.post(f"/workflows/{other}/triggers", json={"kind": "webhook"})
    assert refused.status_code == 429 and "the limit of 3 triggers" in refused.json()["error"]["message"]
    assert alice.delete(f"/triggers/{first['id']}").status_code == 204
    assert add(alice, other, kind="webhook")["kind"] == "webhook"


def test_another_user_has_limits_of_their_own(alice, bob, report, sales_csv, settings):
    settings.max_triggers_per_user = 1
    add(alice, report, kind="webhook")
    assert bob.upload(sales_csv, name="Orders").status_code == 201
    assert add(bob, publish(bob, ORDERS), kind="webhook")["kind"] == "webhook"


def test_the_owner_needs_the_csrf_token_and_a_sender_from_outside_needs_none(alice, report, webhook):
    for method, path, body in (
        ("POST", f"/workflows/{report}/triggers", {"kind": "webhook"}),
        ("PATCH", f"/triggers/{webhook['id']}", {"enabled": False}),
        ("POST", f"/triggers/{webhook['id']}/rotate", None),
        ("DELETE", f"/triggers/{webhook['id']}", None),
    ):
        refused = alice.request(method, path, json=body, csrf=False)
        assert refused.status_code == 403 and refused.json()["error"]["code"] == "csrf_failed", f"{method} {path}"
    [shown] = listed(alice, report)
    assert (shown["id"], shown["enabled"], shown["address_hint"]) == (webhook["id"], True, webhook["address_hint"])
    # The session of whoever sends it is not looked at either: only the address and the signature count.
    assert send(alice, webhook["address"], BODY, signed(webhook["signing_secret"], BODY)).status_code == 202


# ---------------------------------------------------------------- the secrets of a webhook


def test_the_address_and_the_signing_secret_are_shown_once_and_stored_unreadable(alice, anon, report, caplog):
    caplog.set_level(logging.DEBUG)
    created = add(alice, report, kind="webhook")
    address, secret = created["address"], created["signing_secret"]
    token = address.removeprefix("/api/v1/hooks/")
    assert len(token) >= 43 and "/" not in token and secret.startswith("whsec_") and len(secret) >= 40
    assert (created["address_hint"], created["require_signature"]) == (token[-4:], True)

    run_id = send(anon, address, BODY, signed(secret, BODY)).json()["run_id"]
    later = [
        alice.get(f"/workflows/{report}/triggers"),
        alice.patch(f"/triggers/{created['id']}", json={"enabled": True}),
        alice.get(f"/workflows/{report}"),
        alice.get(f"/runs/{run_id}"),
        alice.get(f"/runs/{run_id}/events"),
        alice.http.get("/openapi.json"),
    ]
    for answer in later:
        assert answer.status_code == 200 and token not in answer.text and secret not in answer.text
    assert not set(SECRETS) & set(later[0].json()["items"][0]) and not set(SECRETS) & set(later[1].json())

    with session_scope() as db:
        row = db.get(Trigger, uuid.UUID(created["id"]))
        assert row.token_hash == hashlib.sha256(token.encode()).hexdigest()
        stored = " ".join(str(getattr(row, column.name)) for column in Trigger.__table__.columns)
        assert token not in stored and secret not in stored and row.signing_secret.startswith("gAAAA")
    logged = log_of_the_server(caplog)
    assert '"path": "/api/v1/hooks/[redacted]"' in logged and "trigger created" in logged
    assert token not in logged and secret not in logged


def test_no_address_of_a_webhook_is_written_down():
    assert without_hook_token("/api/v1/hooks/abcDEF-123_x") == "/api/v1/hooks/[redacted]"
    assert without_hook_token("https://api.example.com/api/v1/hooks/abc?x=1") == (
        "https://api.example.com/api/v1/hooks/[redacted]?x=1"
    )
    assert without_hook_token("/api/v1/workflows/1/triggers") == "/api/v1/workflows/1/triggers"
    report = {"request": {"url": "https://api.example.com/api/v1/hooks/abc", "method": "POST"}}
    report["transaction"] = "/api/v1/hooks/abc"
    assert without_hook_address(report, {}) == {
        "request": {"url": "https://api.example.com/api/v1/hooks/[redacted]", "method": "POST"},
        "transaction": "/api/v1/hooks/[redacted]",
    }
    assert without_hook_address({"message": "no request"}) == {"message": "no request"}


def test_the_log_of_requests_shows_no_address_also_when_nobody_listens(anon, webhook, caplog):
    token = webhook["address"].removeprefix("/api/v1/hooks/")
    with caplog.at_level(logging.INFO, logger="app.request"):
        assert send(anon, webhook["address"] + "?debug=1").status_code == 401
        assert send(anon, NOBODY).status_code == 404
        assert anon.http.get(webhook["address"]).status_code == 405
    logged = log_of_the_server(caplog)
    assert logged.count('"path": "/api/v1/hooks/[redacted]"') == 3
    assert token not in logged and "x" * 43 not in logged


def test_replacing_the_address_ends_the_old_one_and_its_secret_at_once(alice, anon, report, webhook):
    replaced = alice.post(f"/triggers/{webhook['id']}/rotate")
    assert replaced.status_code == 200
    new = replaced.json()
    assert new["id"] == webhook["id"] and new["address_hint"] == new["address"][-4:]
    assert new["address"] != webhook["address"] and new["signing_secret"] != webhook["signing_secret"]

    assert error(send(anon, webhook["address"], BODY, signed(webhook["signing_secret"], BODY))) == error(
        send(anon, NOBODY)
    )
    old_secret = send(anon, new["address"], BODY, signed(webhook["signing_secret"], BODY))
    assert old_secret.status_code == 401 and "The signature is wrong" in old_secret.json()["error"]["message"]
    assert send(anon, new["address"], BODY, signed(new["signing_secret"], BODY)).status_code == 202
    [shown] = listed(alice, report)
    assert shown["address_hint"] == new["address_hint"] and not set(SECRETS) & set(shown)


def test_a_request_that_was_on_its_way_while_the_owner_changed_the_webhook_gets_the_new_rules(alice, report):
    """The request has found its webhook. What it is checked against is read again, once nobody else can change it."""
    open_one = add(alice, report, kind="webhook", require_signature=False)
    token = open_one["address"].removeprefix("/api/v1/hooks/")
    with session_scope() as db:
        found = trigger_service.find_by_token(db, token)
        required = alice.patch(f"/triggers/{open_one['id']}", json={"require_signature": True})
        assert required.status_code == 200
        with pytest.raises(AuthenticationError, match="At least one of them is missing"):
            receive(db, found, {})

        assert alice.post(f"/triggers/{open_one['id']}/rotate").status_code == 200
        with pytest.raises(NotFoundError):
            receive(db, found, signed(open_one["signing_secret"], BODY))
    assert alice.get("/runs").json()["total"] == 0


# ---------------------------------------------------------------- what the address answers


def test_a_signed_request_starts_a_run_and_the_same_request_starts_none_again(alice, anon, report, webhook):
    address, secret = webhook["address"], webhook["signing_secret"]
    headers = signed(secret, BODY)
    accepted = send(anon, address, BODY, headers)
    assert accepted.status_code == 202, accepted.text
    run_id = accepted.json()["run_id"]
    assert accepted.json() == {"status": "accepted", "run_id": run_id}
    run = alice.get(f"/runs/{run_id}").json()
    assert (run["trigger"], run["version"], run["is_test"], run["workflow_id"]) == ("webhook", 1, False, report)
    assert first_event(run_id) == (
        f"Started by a request to the webhook address that ends in {webhook['address_hint']}."
    )
    assert listed(alice, report)[0]["last_run"]["id"] == run_id

    again = send(anon, address, BODY, headers)
    assert (again.status_code, again.json()) == (200, {"status": "duplicate"})
    respelled = headers | {SIGNATURE: "sha256=" + headers[SIGNATURE].removeprefix("sha256=").upper()}
    assert send(anon, address, BODY, respelled).json() == {"status": "duplicate"}, (
        "the same signature, written otherwise"
    )

    other, named = b'{"event": "order.paid", "id": 2}', {"Idempotency-Key": "order 2"}
    busy = send(anon, address, other, signed(secret, other) | named)
    assert error(busy) == (409, "run_active", "The run that this trigger started before is still going.")
    assert "still going" in listed(alice, report)[0]["note"]
    work()
    assert alice.get(f"/runs/{run_id}").json()["status"] == "succeeded"
    assert send(anon, address, BODY, headers).json() == {"status": "duplicate"}
    following = send(anon, address, other, signed(secret, other) | named)
    assert following.status_code == 202 and following.json()["run_id"] != run_id, (
        "neither the signature nor the name of a request that was refused is remembered"
    )
    assert alice.get("/runs").json()["total"] == 2 and listed(alice, report)[0]["note"] is None


def test_a_request_without_a_valid_signature_starts_nothing(alice, anon, report, webhook):
    address, secret = webhook["address"], webhook["signing_secret"]
    good, named = signed(secret, BODY), {"Idempotency-Key": "order 17"}
    now = time.time()
    missing = "the headers X-Workflow-Timestamp and X-Workflow-Signature. At least one of them is missing."
    malformed = "The signature is malformed. X-Workflow-Timestamp is the time in seconds since 1970"
    for headers, body, said in (
        ({}, BODY, missing),
        ({SIGNATURE: good[SIGNATURE]}, BODY, missing),
        ({TIMESTAMP: good[TIMESTAMP]}, BODY, missing),
        (good | {SIGNATURE: ""}, BODY, missing),
        (good | {TIMESTAMP: "soon"}, BODY, malformed),
        (good | {TIMESTAMP: good[TIMESTAMP] + "000"}, BODY, malformed),
        (good | {SIGNATURE: good[SIGNATURE].removeprefix("sha256=")}, BODY, malformed),
        (good | {SIGNATURE: f"t={good[TIMESTAMP]},v1={good[SIGNATURE][7:]}"}, BODY, malformed),
        (signed("whsec_" + "0" * 43, BODY), BODY, "The signature is wrong"),
        (good | {TIMESTAMP: str(int(good[TIMESTAMP]) + 1)}, BODY, "The signature is wrong"),
        (good, BODY.replace(b" ", b""), "The signature is wrong"),
        (good, BODY + b"\n", "The signature is wrong"),
        (good, b"", "The signature is wrong"),
        (signed(secret, BODY, now - 310), BODY, "The signature has expired"),
        (signed(secret, BODY, now + 310), BODY, "The signature has expired"),
    ):
        refused = send(anon, address, body, headers | named)
        assert refused.status_code == 401 and refused.json()["error"]["code"] == "signature_invalid", refused.text
        assert said in refused.json()["error"]["message"], headers
        assert secret not in refused.text
    assert alice.get("/runs").json()["total"] == 0 and listed(alice, report)[0]["note"] is None
    with session_scope() as db:
        assert db.scalars(select(TriggerEvent)).all() == []

    # The name that the refused requests gave themselves was not kept either.
    assert send(anon, address, BODY, signed(secret, BODY, now - 290) | named).status_code == 202


@pytest.mark.parametrize("body", [b"", b"\x00\xff\xfe not text", b"a=1&b=2", "ü".encode() * 1000])
def test_the_body_is_signed_as_the_bytes_that_were_sent(anon, webhook, body):
    assert send(anon, webhook["address"], body, signed(webhook["signing_secret"], body)).status_code == 202


def test_an_address_that_does_not_listen_answers_like_one_that_never_existed(alice, anon, report, webhook, settings):
    headers = signed(webhook["signing_secret"], BODY)
    never = error(send(anon, NOBODY, BODY, headers))
    assert never == (404, "not_found", "Not found.")

    assert alice.patch(f"/triggers/{webhook['id']}", json={"enabled": False}).status_code == 200
    assert error(send(anon, webhook["address"], BODY, headers)) == never
    assert alice.patch(f"/triggers/{webhook['id']}", json={"enabled": True}).status_code == 200
    settings.workflows_enabled = False
    assert error(send(anon, webhook["address"], BODY, headers)) == never
    settings.workflows_enabled = True
    assert alice.get("/runs").json()["total"] == 0

    assert send(anon, webhook["address"], BODY, headers).status_code == 202
    work()
    assert alice.delete(f"/triggers/{webhook['id']}").status_code == 204
    assert error(send(anon, webhook["address"], BODY, signed(webhook["signing_secret"], b"again"))) == never
    assert alice.get("/runs").json()["items"][0]["trigger"] == "webhook", "the run stays, and says what started it"


def test_a_webhook_without_signature_starts_a_run_for_whoever_has_the_address(alice, anon, report):
    created = add(alice, report, kind="webhook", require_signature=False)
    assert created["require_signature"] is False and created["signing_secret"].startswith("whsec_")
    address = created["address"]
    assert send(anon, address).status_code == 202
    work()
    assert send(alice, address, headers={TIMESTAMP: "soon", SIGNATURE: "nonsense"}).status_code == 202, "not looked at"
    work()

    named = {"Idempotency-Key": "order 17"}
    assert send(anon, address, headers=named).status_code == 202
    work()
    again = send(anon, address, b"another body", named)
    assert (again.status_code, again.json()) == (200, {"status": "duplicate"})
    assert send(anon, address, headers={"Idempotency-Key": "order 18"}).status_code == 202
    assert alice.get("/runs").json()["total"] == 4

    required = alice.patch(f"/triggers/{created['id']}", json={"require_signature": True})
    assert required.status_code == 200 and required.json()["require_signature"] is True
    assert send(anon, address, headers=named).status_code == 401
    work()
    assert send(anon, address, BODY, signed(created["signing_secret"], BODY)).status_code == 202


def test_a_signed_request_that_is_sent_again_under_its_name_starts_nothing_again(alice, anon, report, webhook):
    """A message that is sent again keeps its Idempotency-Key and is signed anew, as a webhook message of a workflow."""
    address, secret = webhook["address"], webhook["signing_secret"]
    named, now = {"Idempotency-Key": "order 17"}, time.time()
    first = send(anon, address, BODY, signed(secret, BODY, now - 20) | named)
    assert first.status_code == 202, first.text
    work()

    # The repeat: the same name, a new time and with it a new signature. Its body may have changed as well.
    changed = BODY.replace(b"}", b', "sent": "again"}')
    for body, at in ((BODY, now - 10), (changed, now)):
        again = send(anon, address, body, signed(secret, body, at) | named)
        assert (again.status_code, again.json()) == (200, {"status": "duplicate"}), body
    assert alice.get("/runs").json()["total"] == 1
    with session_scope() as db:
        assert len(db.scalars(select(TriggerEvent)).all()) == 2, "the signature and the name of the request that ran"

    # Whoever has no valid signature does not learn which names are known: the name is not looked at.
    stranger = send(anon, address, BODY, signed("whsec_" + "0" * 43, BODY) | named)
    assert stranger.status_code == 401 and stranger.json()["error"]["code"] == "signature_invalid"


def test_another_name_with_a_fresh_signature_starts_a_run(alice, anon, report, webhook):
    address, secret, now = webhook["address"], webhook["signing_secret"], time.time()
    first = send(anon, address, BODY, signed(secret, BODY, now - 10) | {"Idempotency-Key": "order 17"})
    assert first.status_code == 202, first.text
    work()
    other = send(anon, address, BODY, signed(secret, BODY, now) | {"Idempotency-Key": "order 18"})
    assert other.status_code == 202 and other.json()["run_id"] != first.json()["run_id"]
    assert alice.get("/runs").json()["total"] == 2


def test_nobody_without_the_secret_can_leave_a_name_behind_for_a_later_request(alice, anon, report):
    """A request that is taken for a repeat starts nothing, and is answered as if all were well."""
    created = add(alice, report, kind="webhook", require_signature=False)
    address, secret, now = created["address"], created["signing_secret"], time.time()
    # Whoever has the address of a webhook that takes unsigned requests can give a request a name ...
    assert send(anon, address, headers={"Idempotency-Key": "order 18"}).status_code == 202
    work()
    # ... but once a signature is required, that is not the name of a signed request.
    assert alice.patch(f"/triggers/{created['id']}", json={"require_signature": True}).status_code == 200
    real = signed(secret, BODY, now - 20) | {"Idempotency-Key": "order 18"}
    assert send(anon, address, BODY, real).status_code == 202
    work()

    # A recorded request, sent again under another name, is known by its signature, and the new name is not kept.
    assert send(anon, address, BODY, real | {"Idempotency-Key": "order 19"}).json() == {"status": "duplicate"}
    fresh = signed(secret, BODY, now - 10) | {"Idempotency-Key": "order 19"}
    assert send(anon, address, BODY, fresh).status_code == 202
    work()

    # Replacing the address ends what the old one remembered: a name that was used there is new here.
    new = alice.post(f"/triggers/{created['id']}/rotate").json()
    again = signed(new["signing_secret"], BODY, now) | {"Idempotency-Key": "order 19"}
    assert send(anon, new["address"], BODY, again).status_code == 202
    assert alice.get("/runs").json()["total"] == 4


def test_a_request_that_a_limit_refuses_can_be_sent_again_as_it_is(alice, anon, report, webhook, settings):
    headers = signed(webhook["signing_secret"], BODY) | {"Idempotency-Key": "order 17"}
    settings.daily_run_limit = 0
    refused = send(anon, webhook["address"], BODY, headers)
    assert refused.status_code == 429 and refused.json()["error"]["code"] == "daily_run_limit_reached"
    note = listed(alice, report)[0]["note"]
    assert note.startswith("Skipped on ") and "You have used all 0 runs" in note
    with session_scope() as db:
        assert db.scalars(select(TriggerEvent)).all() == []

    settings.daily_run_limit = 100
    assert send(anon, webhook["address"], BODY, headers).status_code == 202
    assert listed(alice, report)[0]["note"] is None
    assert send(anon, webhook["address"], BODY, headers).json() == {"status": "duplicate"}


def test_requests_to_one_address_and_to_addresses_that_do_not_exist_are_limited(anon, webhook, settings):
    settings.webhook_requests_per_minute = 3
    for _ in range(3):
        assert send(anon, webhook["address"]).status_code == 401
    limited = send(anon, webhook["address"], BODY, signed(webhook["signing_secret"], BODY))
    assert limited.status_code == 429 and limited.json()["error"]["code"] == "rate_limited"
    assert int(limited.headers["Retry-After"]) > 0

    for _ in range(20):
        assert send(anon, NOBODY).status_code == 404
    guessing = send(anon, "/api/v1/hooks/" + "y" * 43)
    assert guessing.status_code == 429 and guessing.json()["error"]["code"] == "rate_limited"

    settings.webhook_requests_per_minute = 30
    assert send(anon, webhook["address"], BODY, signed(webhook["signing_secret"], BODY)).status_code == 202, (
        "whoever guesses addresses does not keep out the one who knows one"
    )


def test_a_body_that_is_too_large_is_refused_and_one_for_nobody_is_not_even_read(alice, anon, webhook):
    address, secret = webhook["address"], webhook["signing_secret"]
    large = b"x" * (64 * 1024 + 1)
    declared = send(anon, address, large, signed(secret, large))
    assert declared.status_code == 413 and declared.json()["error"]["code"] == "payload_too_large"
    in_pieces = anon.http.post(address, content=iter([large[:40_000], large[40_000:]]), headers=signed(secret, large))
    assert in_pieces.status_code == 413 and in_pieces.json()["error"]["code"] == "payload_too_large"
    assert anon.http.post(NOBODY, content=iter([large])).status_code == 404
    assert alice.get("/runs").json()["total"] == 0

    fits = b"x" * (64 * 1024)
    assert send(anon, address, fits, signed(secret, fits)).status_code == 202


# ---------------------------------------------------------------- the keys of the server


def test_a_server_without_keys_has_webhooks_without_signature_only(alice, anon, report, settings):
    settings.credentials_keys = ""
    refused = alice.post(f"/workflows/{report}/triggers", json={"kind": "webhook"})
    assert refused.status_code == 503 and refused.json()["error"]["code"] == "connections_not_configured"
    assert listed(alice, report) == []

    created = add(alice, report, kind="webhook", require_signature=False)
    assert created["signing_secret"] is None and created["address"].startswith("/api/v1/hooks/")
    assert send(anon, created["address"]).status_code == 202
    wanted = alice.patch(f"/triggers/{created['id']}", json={"require_signature": True})
    assert wanted.status_code == 409 and wanted.json()["error"]["code"] == "signing_secret_missing"
    replaced = alice.post(f"/triggers/{created['id']}/rotate").json()
    assert replaced["signing_secret"] is None and replaced["address"] != created["address"]

    settings.credentials_keys = Fernet.generate_key().decode()
    replaced = alice.post(f"/triggers/{created['id']}/rotate").json()
    assert replaced["signing_secret"].startswith("whsec_")
    assert alice.patch(f"/triggers/{created['id']}", json={"require_signature": True}).status_code == 200
    assert send(anon, replaced["address"]).status_code == 401


def test_a_signing_secret_that_cannot_be_read_any_more_refuses_every_request(alice, anon, report, webhook, settings):
    headers = signed(webhook["signing_secret"], BODY)
    for value in (Fernet.generate_key().decode(), ""):
        settings.credentials_keys = value
        for _ in range(2):
            refused = send(anon, webhook["address"], BODY, headers)
            assert refused.status_code == 503 and refused.json()["error"]["code"] == "signing_secret_unreadable"
            assert webhook["signing_secret"] not in refused.text
    [shown] = listed(alice, report)
    assert shown["note"].startswith("Requests are refused: the signing secret cannot be read any more.")
    assert shown["enabled"] and alice.get("/runs").json()["total"] == 0
    assert alice.post(f"/triggers/{webhook['id']}/rotate").status_code == 503, "it requires a signature"

    settings.credentials_keys = Fernet.generate_key().decode()
    replaced = alice.post(f"/triggers/{webhook['id']}/rotate").json()
    assert replaced["note"] is None
    assert send(anon, replaced["address"], BODY, signed(replaced["signing_secret"], BODY)).status_code == 202


def test_a_signing_secret_moved_to_another_webhook_is_refused(alice, bob, anon, report, webhook, sales_csv):
    """Somebody who can write to the database, but has no key."""
    assert bob.upload(sales_csv, name="Orders").status_code == 201
    known = add(bob, publish(bob, ORDERS), kind="webhook")
    with session_scope() as db:
        theirs = db.get(Trigger, uuid.UUID(known["id"])).signing_secret
        db.get(Trigger, uuid.UUID(webhook["id"])).signing_secret = theirs
    refused = send(anon, webhook["address"], BODY, signed(known["signing_secret"], BODY))
    assert refused.status_code == 503 and refused.json()["error"]["code"] == "signing_secret_unreadable"
    assert alice.get("/runs").json()["total"] == 0


def test_the_command_that_changes_the_key_also_renews_the_signing_secrets(
    alice, anon, report, webhook, settings, capsys, keys
):
    add(alice, report, kind="schedule", schedule=EVERY_DAY)
    new = Fernet.generate_key().decode()
    settings.credentials_keys = f"{new},{keys}"
    assert cli.main(["--reencrypt-connections"]) == 0
    said = capsys.readouterr().out
    assert "0 connections use the first key. 0 cannot be read" in said
    assert "1 signing secrets of webhook triggers use the first key. 0 cannot be read" in said

    settings.credentials_keys = new
    assert send(anon, webhook["address"], BODY, signed(webhook["signing_secret"], BODY)).status_code == 202
    with session_scope() as db:
        db.get(Trigger, uuid.UUID(webhook["id"])).signing_secret = "damaged"
    assert cli.main(["--reencrypt-connections"]) == 1
    assert "0 signing secrets of webhook triggers use the first key. 1 cannot be read" in capsys.readouterr().out


# ---------------------------------------------------------------- uploads, and what is left behind


def test_an_upload_starts_the_workflow_that_waits_for_its_name(alice, report, sales_csv, settings):
    created = add(alice, report, kind="dataset", dataset_name="  Invoices ")
    assert created["dataset_name"] == "Invoices"
    assert alice.upload(sales_csv, name="Invoices").status_code == 201
    [run] = alice.get("/runs").json()["items"]
    assert (run["trigger"], run["workflow_id"], run["version"]) == ("dataset", report, 1)
    assert first_event(run["id"]) == "Started by the upload of the dataset 'Invoices'."
    assert listed(alice, report)[0]["last_run"]["id"] == run["id"]
    work()

    assert alice.patch(f"/triggers/{created['id']}", json={"dataset_name": "Receipts"}).status_code == 200
    assert alice.upload(sales_csv, name="Invoices").status_code == 201
    assert alice.get("/runs").json()["total"] == 1
    settings.workflows_enabled = False
    assert alice.upload(sales_csv, name="Receipts").status_code == 201
    settings.workflows_enabled = True
    assert alice.get("/runs").json()["total"] == 1, "a server without workflows starts none"
    assert alice.upload(sales_csv, name="Receipts").status_code == 201
    assert alice.get("/runs").json()["total"] == 2
    work()

    assert alice.patch(f"/triggers/{created['id']}", json={"enabled": False}).status_code == 200
    assert alice.upload(sales_csv, name="Receipts").status_code == 201
    assert alice.get("/runs").json()["total"] == 2


def test_everything_but_the_address_is_gone_on_a_server_without_workflows(alice, anon, report, webhook, settings):
    settings.workflows_enabled = False
    for method, path, body in (
        ("GET", f"/workflows/{report}/triggers", None),
        ("POST", f"/workflows/{report}/triggers", {"kind": "webhook"}),
        ("PATCH", f"/triggers/{webhook['id']}", {"enabled": False}),
        ("DELETE", f"/triggers/{webhook['id']}", None),
        ("POST", f"/triggers/{webhook['id']}/rotate", None),
    ):
        assert error(alice.request(method, path, json=body)) == (404, "not_found", "Not found.")
        assert error(anon.request(method, path, json=body)) == (404, "not_found", "Not found.")
    assert error(send(anon, webhook["address"], BODY, signed(webhook["signing_secret"], BODY))) == (
        404,
        "not_found",
        "Not found.",
    )
    settings.workflows_enabled = True
    assert [(shown["id"], shown["enabled"]) for shown in listed(alice, report)] == [(webhook["id"], True)]


def test_deleting_the_account_removes_its_triggers_and_what_they_remember(alice, anon, report):
    created = add(alice, report, kind="webhook", require_signature=False)
    add(alice, report, kind="schedule", schedule=EVERY_DAY)
    assert send(anon, created["address"], headers={"Idempotency-Key": "order 17"}).status_code == 202
    work()
    assert alice.post("/users/me/delete", json={"password": PASSWORD}).status_code == 204
    with session_scope() as db:
        assert db.scalars(select(Trigger)).all() == [] and db.scalars(select(TriggerEvent)).all() == []
    assert send(anon, created["address"]).status_code == 404
