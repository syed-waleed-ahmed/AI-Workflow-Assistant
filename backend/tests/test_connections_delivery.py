"""Messages to Slack, webhooks and email, and what each answer means."""

from __future__ import annotations

import hashlib
import hmac
import json
import socket
import time

import pytest

from app.connections.base import Message
from app.connections.delivery import send
from app.connections.details import ANY_DETAILS
from app.workflows.errors import OutcomeUnknown, StepError, TransientError
from tests.local_servers import Internet, answer, drip, read_request

MESSAGE = Message(id="d-1", subject="Weekly sales", text="Revenue: 10 €\n*North* leads", workflow="Sales", run_id="r-1")
SLACK = ANY_DETAILS.validate_python(
    {"kind": "slack", "url": "https://hooks.slack.com/services/T1/B1/s3cret", "label": "#sales"}
)
WEBHOOK = ANY_DETAILS.validate_python(
    {"kind": "webhook", "url": "https://files.example.com/hook/s3cret?a=1", "signing_secret": "s3cret-for-signing"}
)
EMAIL = ANY_DETAILS.validate_python(
    {
        "kind": "email",
        "api_key": "re_s3cret",
        "sender": "reports@example.com",
        "recipients": ["ann@example.com", "bob@example.com"],
    }
)
HOSTS = {"slack": "hooks.slack.com", "webhook": "files.example.com", "email": "api.resend.com"}
ALL = pytest.mark.parametrize("details", [SLACK, WEBHOOK, EMAIL], ids=lambda details: details.kind)


@pytest.fixture
def internet():
    world = Internet()
    yield world
    world.close()


def deliver(internet: Internet, details, **options) -> None:
    send(details, MESSAGE, network=internet.network, **{"seconds": 5.0} | options)


def parts(request: bytes) -> tuple[str, dict[str, str], bytes]:
    head, _, body = request.partition(b"\r\n\r\n")
    first, *lines = head.decode().split("\r\n")
    return first, {name.lower(): value for name, value in (line.split(": ", 1) for line in lines)}, body


def test_a_message_to_slack(internet):
    server = internet.add("hooks.slack.com", answer(body=b"ok"))
    deliver(internet, SLACK)
    first, headers, body = parts(server.requests[0])
    assert first == "POST /services/T1/B1/s3cret HTTP/1.1"
    assert headers["host"] == "hooks.slack.com" and headers["content-type"] == "application/json"
    assert json.loads(body) == {"text": MESSAGE.text, "unfurl_links": False, "unfurl_media": False}


def receive(secret: str, headers: dict[str, str], body: bytes) -> dict[str, str]:
    """What the documentation in `delivery` tells a receiver to do."""
    timestamp = headers["x-workflow-timestamp"]
    expected = hmac.new(secret.encode(), f"{timestamp}.".encode() + body, hashlib.sha256)
    assert hmac.compare_digest(f"sha256={expected.hexdigest()}", headers["x-workflow-signature"])
    assert abs(time.time() - int(timestamp)) < 300
    return json.loads(body)


def test_a_receiver_can_check_a_webhook(internet):
    server = internet.add("files.example.com", answer(204), answer(200, b"thanks"))
    deliver(internet, WEBHOOK)
    first, headers, body = parts(server.requests[0])
    assert first == "POST /hook/s3cret?a=1 HTTP/1.1"
    content = receive("s3cret-for-signing", headers, body)
    assert content.pop("sent_at").endswith("+00:00")
    assert content == {
        "id": "d-1",
        "workflow": "Sales",
        "run_id": "r-1",
        "subject": "Weekly sales",
        "text": MESSAGE.text,
    }
    for changed in (body.replace(b"10", b"99"), body + b" "):
        with pytest.raises(AssertionError):
            receive("s3cret-for-signing", headers, changed)
    with pytest.raises(AssertionError):
        receive("another-secret-000", headers, body)
    with pytest.raises(AssertionError):
        receive("s3cret-for-signing", headers | {"x-workflow-timestamp": "1"}, body)

    deliver(internet, WEBHOOK)
    again = parts(server.requests[1])[1]
    assert again["idempotency-key"] == headers["idempotency-key"] == "d-1"


def test_an_email(internet):
    server = internet.add("api.resend.com", answer(body=b'{"id": "1"}'))
    deliver(internet, EMAIL)
    first, headers, body = parts(server.requests[0])
    assert first == "POST /emails HTTP/1.1"
    assert headers["authorization"] == "Bearer re_s3cret" and headers["idempotency-key"] == "d-1"
    assert headers["user-agent"]  # Resend refuses a request without it
    assert json.loads(body) == {
        "from": "reports@example.com",
        "to": ["ann@example.com", "bob@example.com"],
        "subject": "Weekly sales",
        "text": MESSAGE.text,
    }


@ALL
@pytest.mark.parametrize(
    ("status", "headers", "error"),
    [
        (301, {"Location": "https://other.example.com/"}, StepError),
        (400, {}, StepError),
        (401, {}, StepError),
        (403, {}, StepError),
        (404, {}, StepError),
        (410, {}, StepError),
        (422, {}, StepError),
        (408, {}, TransientError),
        (425, {}, TransientError),
        (429, {}, TransientError),
        (500, {}, OutcomeUnknown),
        (501, {}, StepError),
        (502, {}, OutcomeUnknown),
        (503, {}, OutcomeUnknown),
        (503, {"Retry-After": "30"}, TransientError),
        (504, {"Retry-After": "30"}, OutcomeUnknown),
    ],
)
def test_what_a_status_means(internet, details, status, headers, error):
    server = internet.add(HOSTS[details.kind], answer(status, b"<b>internal</b> s3cret", **headers))
    other = internet.add("other.example.com", answer())
    with pytest.raises(error) as caught:
        deliver(internet, details)
    assert type(caught.value) is error
    assert "s3cret" not in str(caught.value) and "internal" not in str(caught.value)
    assert server.connections == 1 and other.connections == 0


@ALL
def test_nothing_was_sent_when_there_was_no_connection(internet, details):
    internet.name(HOSTS[details.kind], ["93.184.216.99"])
    with pytest.raises(TransientError, match="cannot be reached"):
        deliver(internet, details)
    internet.name(HOSTS[details.kind], ["10.0.0.1"])
    with pytest.raises(StepError, match="no public server"):
        deliver(internet, details)


@ALL
def test_a_connection_that_breaks_after_the_message_left(internet, details):
    def hang_up(client: socket.socket) -> None:
        read_request(client)

    internet.add(HOSTS[details.kind], hang_up, drip(b""), b"nonsense\r\n\r\n")
    for _ in range(3):
        with pytest.raises(OutcomeUnknown, match="ended before it confirmed"):
            deliver(internet, details, seconds=1.0)


@ALL
def test_a_success_counts_even_when_the_rest_of_the_answer_is_missing(internet, details):
    def half(client: socket.socket) -> None:
        read_request(client)
        client.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\no")

    internet.add(HOSTS[details.kind], half, drip(b"HTTP/1.1 200 OK\r\n\r\n"))
    started = time.monotonic()
    deliver(internet, details)
    deliver(internet, details)
    assert time.monotonic() - started < 2


def test_slack_explains_a_refusal_in_a_word(internet):
    internet.add("hooks.slack.com", answer(403, b"action_prohibited"), answer(500, b"rollup_error"))
    with pytest.raises(StepError, match=r"status 403: action_prohibited"):
        deliver(internet, SLACK)
    with pytest.raises(OutcomeUnknown, match="rollup_error"):
        deliver(internet, SLACK)


def test_what_resend_says_about_a_refusal(internet):
    def said(name: str, message: str) -> bytes:
        return json.dumps({"statusCode": 0, "name": name, "message": message}).encode()

    internet.add(
        "api.resend.com",
        answer(403, said("validation_error", "The example.com domain is not verified.\nKey: re_s3cret")),
        answer(429, said("daily_quota_exceeded", "You have reached your daily email sending quota.")),
        answer(429, said("rate_limit_exceeded", "Too many requests.")),
        answer(409, said("concurrent_idempotent_requests", "In progress.")),
        answer(409, said("invalid_idempotent_request", "Same key, other content.")),
        answer(503, said("service_unavailable", "Try later.")),
        answer(500, said("application_error", "Oops.")),
        answer(400, b"[1]"),
    )
    with pytest.raises(StepError, match=r"domain is not verified\. Key: \*\*\*"):
        deliver(internet, EMAIL)
    with pytest.raises(StepError, match="daily email sending quota"):
        deliver(internet, EMAIL)
    for error in (TransientError, TransientError, StepError, TransientError, OutcomeUnknown, StepError):
        with pytest.raises(error):
            deliver(internet, EMAIL)


def test_a_connection_that_cannot_send(internet):
    details = ANY_DETAILS.validate_python(
        {"kind": "http", "host": "files.example.com", "login": {"type": "bearer", "token": "t"}}
    )
    with pytest.raises(StepError, match="cannot send"):
        deliver(internet, details)
