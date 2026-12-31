"""Connections through the API: what is stored, what is shown, and what a run does with them."""

from __future__ import annotations

import functools
import json
import logging
import uuid
from collections.abc import Iterator

import pytest
from cryptography.fernet import Fernet
from sqlalchemy import select, update

from app import cli
from app.connections import encryption, store
from app.connections.details import ANY_DETAILS
from app.core.db import session_scope, utcnow
from app.models import Connection, Delivery, User
from app.workers.workflow_worker import HEAVY_STEPS, LIGHT_STEPS, WorkflowWorker
from app.workflows import runners
from app.workflows.errors import StepError
from tests.conftest import PASSWORD
from tests.connection_examples import DETAILS, MARKER, TARGETS, details
from tests.local_servers import Internet, answer
from tests.workflow_examples import step

KINDS = pytest.mark.parametrize("kind", list(DETAILS))


@pytest.fixture(autouse=True)
def keys(settings) -> str:
    settings.workflows_enabled = True
    settings.credentials_keys = Fernet.generate_key().decode()
    return settings.credentials_keys


@pytest.fixture
def internet(monkeypatch) -> Iterator[Internet]:
    """The API and the step runners, connected to servers on this machine."""
    world = Internet()
    for module, name in (
        (store, "try_connection"),
        (runners.http_source, "fetch_file"),
        (runners.postgres_source, "run_query"),
        (runners.delivery, "send"),
    ):
        monkeypatch.setattr(module, name, functools.partial(getattr(module, name), network=world.network))
    yield world
    world.close()


def create(client, kind: str = "slack", name: str = "Sales", **changes) -> dict:
    response = client.post("/connections", json={"name": name, "details": details(kind, **changes)})
    assert response.status_code == 201, response.text
    return response.json()


def user_id() -> uuid.UUID:
    with session_scope() as db:
        return db.scalar(select(User.id))


# ---------------------------------------------------------------- the routes


@KINDS
def test_the_life_of_a_connection(alice, kind, caplog):
    caplog.set_level(logging.DEBUG)
    created = alice.post("/connections", json={"name": " My\n connection ", "details": DETAILS[kind]})
    assert created.status_code == 201
    body = created.json()
    assert (body["name"], body["kind"], body["summary"]) == ("My connection", kind, TARGETS[kind])
    assert body["tested_at"] is None and body["test_error"] is None and body["signing_secret"] is None
    path = f"/connections/{body['id']}"
    renamed = alice.patch(path, json={"name": "Renamed"})
    replaced = alice.patch(path, json={"details": DETAILS[kind]})
    listed = alice.get("/connections")
    assert listed.json()["total"] == 1 and listed.json()["items"][0]["name"] == "Renamed"
    with session_scope() as db:
        row = db.scalars(select(Connection)).one()
        assert MARKER not in row.encrypted and MARKER not in row.summary
        assert store.open_connection(db, row.user_id, row.id, kind) == ANY_DETAILS.validate_python(DETAILS[kind])
    deleted = alice.delete(path)
    assert deleted.status_code == 204 and alice.get("/connections").json() == {"items": [], "total": 0}
    for response in (created, renamed, replaced, listed, deleted):
        assert MARKER not in response.text
    assert MARKER not in caplog.text


def test_a_made_signing_secret_is_shown_once(alice):
    created = create(alice, "webhook", signing_secret="")
    shown = created["signing_secret"]
    assert shown.startswith("whsec_") and len(shown) > 40
    assert shown not in alice.get("/connections").text
    path = f"/connections/{created['id']}"
    assert alice.patch(path, json={"name": "Other"}).json()["signing_secret"] is None
    again = alice.patch(path, json={"details": details("webhook", signing_secret=None)}).json()["signing_secret"]
    assert again.startswith("whsec_") and again != shown
    with session_scope() as db:
        row = db.scalars(select(Connection)).one()
        opened = store.open_connection(db, row.user_id, row.id, "webhook")
        assert opened.signing_secret.get_secret_value() == again


@pytest.mark.parametrize(
    "body",
    [
        {"name": "x", "details": details("slack", url=f"https://example.com/{MARKER}")},
        {"name": "x", "details": details("webhook", signing_secret=MARKER)},
        {"name": "x", "details": details("email", api_key=f"{MARKER} {MARKER}")},
        {"name": "x", "details": details("http", login={"type": "bearer", "token": f"{MARKER}\n{MARKER}"})},
        {"name": "x", "details": details("postgresql", password=f"{MARKER}\0")},
        {"name": "x", "details": {**DETAILS["slack"], "password": MARKER}},
        {"name": "x", "details": DETAILS["slack"], "password": MARKER},
        {"name": "", "details": DETAILS["slack"]},
        {"name": "x" * 81, "details": DETAILS["slack"]},
        {"name": "x", "details": {"kind": "ftp"}},
        {"name": "x"},
    ],
)
def test_a_refused_request_does_not_repeat_what_was_typed(alice, body, caplog):
    caplog.set_level(logging.DEBUG)
    response = alice.post("/connections", json=body)
    assert response.status_code == 422
    assert MARKER not in response.text and MARKER not in caplog.text


def test_replacing_the_details(alice):
    created = create(alice, "postgresql")
    path = f"/connections/{created['id']}"
    with session_scope() as db:
        db.execute(update(Connection).values(tested_at=utcnow(), test_error="refused"))
    changed = alice.patch(path, json={"details": details("postgresql", host="new.example.com")}).json()
    assert changed["summary"] == "shop on new.example.com" and changed["name"] == "Sales"
    assert changed["tested_at"] is None and changed["test_error"] is None
    # The password cannot be left out: with the old one kept, a new host would receive it.
    without = {key: value for key, value in DETAILS["postgresql"].items() if key != "password"}
    assert alice.patch(path, json={"details": without}).status_code == 422
    other_kind = alice.patch(path, json={"details": DETAILS["slack"]})
    assert other_kind.status_code == 422 and other_kind.json()["error"]["code"] == "connection_kind_fixed"


def test_the_number_of_connections_is_limited(alice, bob, settings):
    settings.max_connections_per_user = 2
    create(alice), create(alice)
    refused = alice.post("/connections", json={"name": "x", "details": DETAILS["slack"]})
    assert refused.status_code == 429 and refused.json()["error"]["code"] == "connection_limit_reached"
    create(bob)


def test_without_keys_nothing_is_stored(alice, settings):
    assert alice.get("/auth/me").json()["connections_ready"] is True
    for value in ("", "not a key"):
        settings.credentials_keys = value
        refused = alice.post("/connections", json={"name": "x", "details": DETAILS["slack"]})
        assert refused.status_code == 503
        assert refused.json()["error"]["code"] == "connections_not_configured"
        # The page can say so before anybody has typed a password into its form.
        assert alice.get("/auth/me").json()["connections_ready"] is False
    assert alice.get("/connections").json()["total"] == 0


def test_the_routes_do_not_exist_while_workflows_are_off(alice, settings):
    created = create(alice)
    settings.workflows_enabled = False
    path = f"/connections/{created['id']}"
    for method, where, body in (
        ("GET", "/connections", None),
        ("POST", "/connections", {"name": "x", "details": DETAILS["slack"]}),
        ("PATCH", path, {"name": "x"}),
        ("DELETE", path, None),
        ("POST", f"{path}/test", None),
    ):
        response = alice.request(method, where, json=body)
        assert response.status_code == 404 and response.json()["error"]["message"] == "Not found."


# ---------------------------------------------------------------- trying out


def test_trying_out_sends_nothing(alice, internet):
    servers = [internet.add(host, answer()) for host in ("hooks.slack.com", "files.example.com")]
    internet.add("files.example.com", answer(), answer())
    for kind, said in (("slack", "Slack can be reached"), ("webhook", "first one"), ("http", "when a file is fetched")):
        created = create(alice, kind)
        body = alice.post(f"/connections/{created['id']}/test").json()
        assert (body["ok"], said in body["message"]) == (True, True), body
        assert MARKER not in str(body)
        assert body["connection"]["tested_at"] and body["connection"]["test_error"] is None
    assert not any(request for server in servers for request in server.requests)


def test_the_result_of_a_failed_try_is_kept(alice, internet):
    internet.name("hooks.slack.com", ["10.0.0.1"])
    created = create(alice)
    body = alice.post(f"/connections/{created['id']}/test").json()
    assert body["ok"] is False and "no public server" in body["message"]
    listed = alice.get("/connections").json()["items"][0]
    assert listed["test_error"] == body["message"] == body["connection"]["test_error"] and listed["tested_at"]


@pytest.mark.parametrize(
    ("status", "content", "ok", "said"),
    [
        (200, {"data": [{"name": "Example.com", "status": "verified"}]}, True, "example.com is verified"),
        (200, {"data": [{"name": "example.com", "status": "pending"}]}, True, "does not list example.com"),
        (200, {"data": "x"}, True, "does not list example.com"),
        (401, {"name": "restricted_api_key", "message": "Only sending."}, True, "may only send"),
        (401, {"name": "missing_api_key", "message": f"Wrong key re_{MARKER}"}, False, "Wrong key ***"),
        (403, {}, False, "does not accept the API key"),
        (500, {}, False, "at the moment"),
        (429, {}, False, "at the moment"),
    ],
)
def test_an_api_key_for_email(alice, internet, status, content, ok, said):
    server = internet.add("api.resend.com", answer(status, json.dumps(content).encode()))
    body = alice.post(f"/connections/{create(alice, 'email')['id']}/test").json()
    assert body["ok"] is ok and said in body["message"] and MARKER not in str(body)
    assert server.requests[0].startswith(b"GET /domains HTTP/1.1\r\n")


def test_a_try_does_not_judge_details_that_were_replaced_meanwhile(alice, internet, monkeypatch):
    created = create(alice)

    def replace_meanwhile(*_args, **_options) -> str:
        assert alice.patch(f"/connections/{created['id']}", json={"details": DETAILS["slack"]}).status_code == 200
        raise StepError("Refused.")

    monkeypatch.setattr(store.checks, "check", replace_meanwhile)
    body = alice.post(f"/connections/{created['id']}/test").json()
    assert body["ok"] is False and body["connection"]["tested_at"] is None and body["connection"]["test_error"] is None


def test_a_connection_that_is_deleted_while_it_is_tried_out(alice, monkeypatch):
    path = f"/connections/{create(alice)['id']}"

    def delete_meanwhile(*_args, **_options) -> str:
        assert alice.delete(path).status_code == 204
        return "Works."

    monkeypatch.setattr(store.checks, "check", delete_meanwhile)
    assert alice.post(f"{path}/test").status_code == 404


def test_only_a_few_are_tried_out_at_once(alice, monkeypatch):
    """Each keeps a thread of the web server, and a server that never answers keeps it for long."""
    path = f"/connections/{create(alice)['id']}/test"
    answers = []

    def try_another_meanwhile(*_args, **_options) -> str:
        answers.append(alice.post(path))
        return "Works."

    monkeypatch.setattr(store.checks, "check", try_another_meanwhile)
    assert alice.post(path).status_code == 200
    refused, *others = answers
    assert refused.status_code == 503 and refused.json()["error"]["code"] == "server_busy"
    assert refused.headers["Retry-After"] and [other.status_code for other in others] == [200] * 3


def test_the_number_of_tries_is_limited(alice, bob, monkeypatch):
    monkeypatch.setattr(store.checks, "check", lambda *_args, **_options: "Works.")
    mine, others = create(alice), create(bob)
    answers = [alice.post(f"/connections/{mine['id']}/test").status_code for _ in range(11)]
    assert answers == [200] * 10 + [429]
    assert bob.post(f"/connections/{others['id']}/test").status_code == 200


def test_a_deleted_account_leaves_no_connection(alice, bob):
    create(alice), create(bob)
    assert alice.post("/users/me/delete", json={"password": PASSWORD}).status_code == 204
    with session_scope() as db:
        assert db.scalars(select(Connection.user_id)).all() == db.scalars(select(User.id)).all() != []


# ---------------------------------------------------------------- opening


def test_opening_a_connection(alice, bob, settings):
    connection_id = uuid.UUID(create(alice)["id"])
    with session_scope() as db:
        alice_id = db.scalar(select(User.id).where(User.email == "alice@example.com"))
        bob_id = db.scalar(select(User.id).where(User.email == "bob@example.com"))
        assert store.open_connection(db, alice_id, connection_id, "slack").target == "#sales on Slack"
        for owner, which, kind, said in (
            (alice_id, None, "slack", "has no connection"),
            (alice_id, uuid.uuid4(), "slack", "was deleted"),
            (bob_id, connection_id, "slack", "was deleted"),
            (alice_id, connection_id, "webhook", "another kind"),
        ):
            with pytest.raises(StepError, match=said):
                store.open_connection(db, owner, which, kind)
        settings.credentials_keys = Fernet.generate_key().decode()
        with pytest.raises(StepError, match="cannot be read any more"):
            store.open_connection(db, alice_id, connection_id, "slack")
        settings.credentials_keys = ""
        with pytest.raises(StepError, match="not set up"):
            store.open_connection(db, alice_id, connection_id, "slack")


def test_details_moved_to_another_row_are_refused(alice, bob):
    """Somebody who can write to the database, but has no key."""
    mine, stolen = uuid.UUID(create(alice)["id"]), uuid.UUID(create(bob)["id"])
    with session_scope() as db:
        bobs = db.get(Connection, stolen).encrypted
        db.get(Connection, mine).encrypted = bobs
    with session_scope() as db:
        row = db.get(Connection, mine)
        with pytest.raises(StepError, match="cannot be read any more"):
            store.open_connection(db, row.user_id, mine, "slack")


def test_the_command_that_changes_the_key(alice, settings, capsys):
    old = settings.credentials_keys
    first, second = (uuid.UUID(create(alice, kind)["id"]) for kind in ("slack", "webhook"))
    new = Fernet.generate_key().decode()
    settings.credentials_keys = f"{new},{old}"
    assert cli.main(["--reencrypt-connections"]) == 0
    assert "2 connections use the first key. 0 cannot be read" in capsys.readouterr().out
    settings.credentials_keys = new
    owner = user_id()
    with session_scope() as db:
        assert store.open_connection(db, owner, first, "slack").target == "#sales on Slack"
        db.get(Connection, second).encrypted = "damaged"
    assert cli.main(["--reencrypt-connections"]) == 1
    assert "1 connections use the first key. 1 cannot be read" in capsys.readouterr().out
    settings.credentials_keys = ""
    assert cli.main(["--reencrypt-connections"]) == 2
    assert "CREDENTIALS_KEYS cannot be used" in capsys.readouterr().err


def test_the_command_says_when_a_server_with_the_old_keys_stored_something_meanwhile(
    alice, settings, capsys, monkeypatch
):
    """It counted that connection as done, and the key that it still needs could be removed."""
    old = settings.credentials_keys
    create(alice)
    both = f"{Fernet.generate_key().decode()},{old}"
    settings.credentials_keys = both
    renew = store.seal_again

    def a_server_that_was_not_restarted_stores_one(text: str) -> str:
        monkeypatch.setattr(store, "seal_again", renew)
        settings.credentials_keys = old
        create(alice, "webhook")
        settings.credentials_keys = both
        return renew(text)

    monkeypatch.setattr(store, "seal_again", a_server_that_was_not_restarted_stores_one)
    assert cli.main(["--reencrypt-connections"]) == 1
    said = capsys.readouterr()
    assert "1 connections use the first key. 0 cannot be read" in said.out
    assert "1 still need an older key" in said.err and "before removing a key" in said.err
    assert cli.main(["--reencrypt-connections"]) == 0
    assert "2 connections use the first key" in capsys.readouterr().out


def test_keys_that_cannot_be_used_are_named_when_the_server_starts(settings, caplog):
    encryption.report_unusable_keys()
    assert caplog.text == ""
    for value, problem in (("", "there is no key"), ("not a key", "a key cannot be used")):
        settings.credentials_keys = value
        encryption.report_unusable_keys()
        assert f"CREDENTIALS_KEYS cannot be used ({problem})" in caplog.text and "not a key" not in caplog.text


def test_trying_out_without_keys_is_a_fault_of_the_server_and_not_of_the_connection(alice, settings):
    """The sentence about the server was stored as what is wrong with the connection."""
    created = create(alice)
    keys, settings.credentials_keys = settings.credentials_keys, ""
    refused = alice.post(f"/connections/{created['id']}/test")
    assert refused.status_code == 503 and refused.json()["error"]["code"] == "connections_not_configured"
    settings.credentials_keys = keys
    listed = alice.get("/connections").json()["items"][0]
    assert listed["tested_at"] is None and listed["test_error"] is None


# ---------------------------------------------------------------- in a run


def run_workflow(client, *steps: dict) -> dict:
    created = client.post("/workflows", json={"name": "Report", "definition": {"steps": list(steps)}}).json()
    published = client.post(f"/workflows/{created['id']}/publish", json={"revision": 1})
    assert published.status_code == 200, published.text
    run = client.post(f"/workflows/{created['id']}/runs").json()
    worker = WorkflowWorker()
    while worker.process_next(LIGHT_STEPS) or worker.process_next(HEAVY_STEPS):
        pass
    return client.get(f"/runs/{run['id']}").json()


def report_steps(source: dict, target: dict, channel: str) -> list[dict]:
    url = "https://files.example.com/sales.csv"
    message = "North made {{ total.table[first].sum_revenue }}."
    metrics = [{"column": "revenue", "agg": "sum"}]
    return [
        step("get_data", "sales", source="url", url=url, connection_id=source["id"]),
        step("compute", "total", "sales", input="sales", tool="aggregate", args={"metrics": metrics}),
        step("deliver", "tell", "total", channel=channel, connection_id=target["id"], message=message),
    ]


def test_a_run_fetches_a_file_and_sends_the_result(alice, internet, caplog):
    caplog.set_level(logging.DEBUG)
    files = internet.add("files.example.com", answer(body=b"region,revenue\nNorth,10\nNorth,20\n"))
    slack = internet.add("hooks.slack.com", answer(body=b"ok"))
    run = run_workflow(alice, *report_steps(create(alice, "http"), create(alice, "slack"), "slack"))
    assert run["status"] == "succeeded", run
    assert f"Bearer {MARKER}-token".encode() in files.requests[0]
    assert b"North made 30" in slack.requests[0]
    assert MARKER not in json.dumps(run) and MARKER not in caplog.text
    with session_scope() as db:
        sent = db.scalars(select(Delivery)).one()
        assert (sent.target, sent.status) == ("#sales on Slack", "sent")


def test_a_run_whose_message_has_an_unknown_end(alice, internet):
    internet.add("files.example.com", answer(body=b"region,revenue\nNorth,10\n"))
    internet.add("hooks.slack.com", answer(502))
    run = run_workflow(alice, *report_steps(create(alice, "http"), create(alice, "slack"), "slack"))
    assert run["status"] == "failed"
    with session_scope() as db:
        assert db.scalars(select(Delivery)).one().status == "unknown"


def test_a_connection_names_the_workflows_that_use_it(alice, bob):
    source, target, spare = create(alice, "http", "Files"), create(alice, "slack"), create(alice, "slack", "Spare")

    def uses(connection: dict) -> list[dict]:
        return alice.get(f"/connections/{connection['id']}/uses").json()["workflows"]

    assert uses(source) == []

    steps = report_steps(source, target, "slack")
    report = alice.post("/workflows", json={"name": "Report", "definition": {"steps": steps}}).json()
    drafted = {"workflow_id": report["id"], "name": "Report", "in_draft": True, "in_published": False}
    assert uses(source) == [drafted] and uses(target) == [drafted] and uses(spare) == []

    assert alice.post(f"/workflows/{report['id']}/publish", json={"revision": 1}).status_code == 200
    assert uses(target) == [{**drafted, "in_published": True}]

    # The draft gets another connection for its message. Runs still use the published version.
    steps[2]["config"]["connection_id"] = spare["id"]
    saved = alice.patch(f"/workflows/{report['id']}", json={"revision": 1, "definition": {"steps": steps}})
    assert saved.status_code == 200, saved.text
    assert uses(target) == [{**drafted, "in_draft": False, "in_published": True}]
    assert uses(spare) == [drafted]

    # In the order of their names, and never the workflows or the connections of somebody else.
    alice.post("/workflows", json={"name": "Alert", "definition": {"steps": steps}})
    assert [use["name"] for use in uses(source)] == ["Alert", "Report"]
    assert bob.get(f"/connections/{source['id']}/uses").status_code == 404
    theirs = create(bob, "http", "Files")
    assert bob.get(f"/connections/{theirs['id']}/uses").json() == {"workflows": []}


def test_a_deleted_connection_fails_its_step(alice, internet):
    source, target = create(alice, "http"), create(alice, "slack")
    steps = report_steps(source, target, "slack")
    created = alice.post("/workflows", json={"name": "Report", "definition": {"steps": steps}}).json()
    assert alice.post(f"/workflows/{created['id']}/publish", json={"revision": 1}).status_code == 200
    assert alice.delete(f"/connections/{source['id']}").status_code == 204
    run_id = alice.post(f"/workflows/{created['id']}/runs").json()["id"]
    WorkflowWorker().process_next(HEAVY_STEPS)
    assert "The connection of this step was deleted" in alice.get(f"/runs/{run_id}").text
