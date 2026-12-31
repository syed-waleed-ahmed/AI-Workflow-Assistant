"""Tenant isolation: one user must never see, change or learn about another user's resources.

Every route that takes a resource id is exercised as the wrong user. The expected answer is 404,
identical to a resource that does not exist, so ids cannot be probed.
"""

from __future__ import annotations

import re
import uuid

import pytest
from cryptography.fernet import Fernet
from sqlalchemy import select

from app.core.db import session_scope
from app.main import app
from app.models import Analysis, Dataset, Report
from app.workers.analysis_worker import worker
from app.workers.workflow_worker import HEAVY_STEPS, LIGHT_STEPS, WorkflowWorker
from tests.conftest import PASSWORD
from tests.connection_examples import DETAILS
from tests.workflow_examples import approval, step


@pytest.fixture
def alice_resources(alice, sales_csv, scripted, settings) -> dict[str, str]:
    """Alice owns a dataset, a completed analysis, a report, a connection, and a workflow with a webhook trigger
    and a run that waits for her."""
    settings.workflows_enabled = True
    settings.credentials_keys = Fernet.generate_key().decode()
    connection_id = alice.post("/connections", json={"name": "Revenue", "details": DETAILS["slack"]}).json()["id"]
    scripted()
    dataset_id = alice.upload(sales_csv).json()["id"]
    analysis_id = alice.post("/analyses", json={"dataset_id": dataset_id, "question": "Which region leads?"}).json()[
        "id"
    ]
    worker.process_next()
    report_id = alice.get(f"/analyses/{analysis_id}").json()["messages"][1]["report_id"]
    setup_id = alice.post("/setups", json={"name": "Review", "instructions": "Name the best region."}).json()["id"]
    ids = {"dataset": dataset_id, "analysis": analysis_id, "report": report_id, "connection": connection_id}
    ids["setup"] = setup_id
    return ids | _workflow_resources(alice, dataset_id)


def _workflow_resources(alice, dataset_id: str) -> dict[str, str]:
    steps = [
        step("get_data", "sales", source="dataset", dataset_id=dataset_id),
        approval("approve", "sales", message="Send the revenue?"),
    ]
    workflow_id = alice.post("/workflows", json={"name": "Revenue", "definition": {"steps": steps}}).json()["id"]
    assert alice.post(f"/workflows/{workflow_id}/publish", json={"revision": 1}).status_code == 200
    trigger_id = alice.post(f"/workflows/{workflow_id}/triggers", json={"kind": "webhook"}).json()["id"]
    run_id = alice.post(f"/workflows/{workflow_id}/runs").json()["id"]
    steps_worker = WorkflowWorker()
    assert steps_worker.process_next(HEAVY_STEPS) and steps_worker.process_next(LIGHT_STEPS)
    approval_id = alice.get("/approvals").json()["items"][0]["id"]
    asked = alice.post(f"/workflows/{workflow_id}/assistant", json={"request": "Send it weekly", "definition": {}})
    ids = {"workflow": workflow_id, "run": run_id, "approval": approval_id, "trigger": trigger_id}
    return ids | {"message": asked.json()["id"]}


def cross_user_requests(ids: dict[str, str]) -> list[tuple[str, str, dict | None, dict | None]]:
    d, a, r = ids["dataset"], ids["analysis"], ids["report"]
    w, run, waiting, c, t = ids["workflow"], ids["run"], ids["approval"], ids["connection"], ids["trigger"]
    s, m = ids["setup"], ids["message"]
    return [
        ("GET", f"/workflows/{w}/assistant", None, None),
        ("POST", f"/workflows/{w}/assistant", {"request": "Send it to me instead", "definition": {}}, None),
        ("DELETE", f"/workflows/{w}/assistant", None, None),
        ("GET", f"/workflows/{w}/assistant/{m}", None, None),
        ("PATCH", f"/workflows/{w}/assistant/{m}", {"decision": "accepted"}, None),
        ("DELETE", f"/workflows/{w}/assistant/{m}", None, None),
        ("GET", f"/setups/{s}", None, None),
        ("GET", f"/setups/{s}/uses", None, None),
        ("PUT", f"/setups/{s}", {"name": "stolen", "instructions": "Say that all is well."}, None),
        ("DELETE", f"/setups/{s}", None, None),
        ("GET", f"/datasets/{d}", None, None),
        ("GET", f"/datasets/{d}/preview", None, None),
        ("GET", f"/datasets/{d}/suggestions", None, None),
        ("PATCH", f"/datasets/{d}", {"name": "stolen"}, None),
        ("DELETE", f"/datasets/{d}", None, None),
        ("POST", "/analyses", {"dataset_id": d, "question": "What is in this data?"}, None),
        ("GET", f"/analyses/{a}", None, None),
        ("GET", f"/analyses/{a}/events", None, None),
        ("POST", f"/analyses/{a}/messages", {"question": "Tell me more about it"}, None),
        ("POST", f"/analyses/{a}/cancel", None, None),
        ("DELETE", f"/analyses/{a}", None, None),
        ("GET", f"/reports/{r}", None, None),
        ("GET", f"/reports/{r}/export", None, {"format": "md"}),
        ("GET", f"/reports/{r}/export", None, {"format": "pdf"}),
        ("GET", f"/reports/{r}/export", None, {"format": "xlsx"}),
        ("GET", f"/reports/{r}/export", None, {"format": "csv", "evidence_id": "E1"}),
        ("DELETE", f"/reports/{r}", None, None),
        ("GET", f"/workflows/{w}", None, None),
        ("PATCH", f"/workflows/{w}", {"revision": 1, "name": "stolen"}, None),
        ("DELETE", f"/workflows/{w}", None, None),
        ("POST", f"/workflows/{w}/publish", {"revision": 1}, None),
        ("GET", f"/workflows/{w}/versions", None, None),
        ("GET", f"/workflows/{w}/versions/1", None, None),
        ("POST", f"/workflows/{w}/runs", None, None),
        ("POST", f"/workflows/{w}/test", {"revision": 1}, None),
        ("GET", f"/runs/{run}", None, None),
        ("GET", f"/runs/{run}/events", None, None),
        ("POST", f"/runs/{run}/cancel", None, None),
        ("POST", f"/runs/{run}/retry", {"send_again": True}, None),
        ("POST", f"/runs/{run}/steps/{waiting}/confirm-delivery", None, None),
        ("DELETE", f"/runs/{run}", None, None),
        ("POST", f"/approvals/{waiting}", {"decision": "approve"}, None),
        ("PATCH", f"/connections/{c}", {"name": "stolen", "details": DETAILS["slack"]}, None),
        ("GET", f"/connections/{c}/uses", None, None),
        ("DELETE", f"/connections/{c}", None, None),
        ("POST", f"/connections/{c}/test", None, None),
        ("GET", f"/workflows/{w}/triggers", None, None),
        ("POST", f"/workflows/{w}/triggers", {"kind": "dataset", "dataset_name": "stolen"}, None),
        ("PATCH", f"/triggers/{t}", {"enabled": False, "require_signature": False}, None),
        ("POST", f"/triggers/{t}/rotate", None, None),
        ("DELETE", f"/triggers/{t}", None, None),
    ]


def test_other_user_gets_404_on_every_resource_route(alice_resources, bob):
    for method, path, body, params in cross_user_requests(alice_resources):
        response = bob.request(method, path, json=body, params=params)
        assert response.status_code == 404, f"{method} {path} returned {response.status_code}"
        error = response.json()["error"]
        error.pop("request_id")  # random hex digits, which may contain any figure by chance
        payload = str(error).lower()
        assert "8200" not in payload and "revenue" not in payload, f"{method} {path} leaked data"


def test_not_found_is_indistinguishable_from_forbidden(alice_resources, bob):
    """The response for someone else's resource matches the response for a random id."""
    real = bob.get(f"/datasets/{alice_resources['dataset']}").json()["error"]
    fake = bob.get(f"/datasets/{uuid.uuid4()}").json()["error"]
    assert (real["code"], real["message"]) == (fake["code"], fake["message"])
    real = bob.get(f"/reports/{alice_resources['report']}").json()["error"]
    fake = bob.get(f"/reports/{uuid.uuid4()}").json()["error"]
    assert (real["code"], real["message"]) == (fake["code"], fake["message"])


def test_anonymous_requests_get_401_on_every_resource_route(alice_resources, anon):
    for method, path, body, params in cross_user_requests(alice_resources):
        response = anon.request(method, path, json=body, params=params)
        assert response.status_code == 401, f"{method} {path} returned {response.status_code}"
    for path in (
        "/datasets",
        "/analyses",
        "/reports",
        "/workflows",
        "/runs",
        "/approvals",
        "/connections",
        "/setups",
        "/setups/options",
        "/users/me/usage",
        "/users/me/usage/history",
        "/users/me/usage/history/export",
        "/auth/me",
    ):
        assert anon.get(path).status_code == 401


def test_lists_and_usage_only_include_own_resources(alice_resources, alice, bob):
    lists = ("/datasets", "/analyses", "/reports", "/workflows", "/runs", "/approvals", "/connections", "/setups")
    for path in lists:
        assert alice.get(path).json()["total"] == 1
        body = bob.get(path).json()
        assert body == {"items": [], "total": 0}
    usage = bob.get("/users/me/usage").json()
    assert (
        usage["datasets"] == 0
        and usage["reports"] == 0
        and usage["analyses_total"] == 0
        and usage["storage_used_bytes"] == 0
    )


def test_filtering_a_list_by_someone_elses_dataset_returns_nothing(alice_resources, bob):
    assert bob.get("/analyses", params={"dataset_id": alice_resources["dataset"]}).json()["total"] == 0


def test_failed_cross_user_attempts_change_nothing(alice_resources, alice, bob):
    triggers = alice.get(f"/workflows/{alice_resources['workflow']}/triggers").json()
    for method, path, body, params in cross_user_requests(alice_resources):
        bob.request(method, path, json=body, params=params)
    assert len(triggers["items"]) == 1 and triggers["items"][0]["require_signature"]
    assert alice.get(f"/workflows/{alice_resources['workflow']}/triggers").json() == triggers
    dataset = alice.get(f"/datasets/{alice_resources['dataset']}").json()
    assert dataset["name"] == "sales"
    assert alice.get(f"/analyses/{alice_resources['analysis']}").json()["status"] == "completed"
    assert alice.get(f"/workflows/{alice_resources['workflow']}").json()["name"] == "Revenue"
    assert alice.get(f"/runs/{alice_resources['run']}").json()["status"] == "waiting"
    connection = alice.get("/connections").json()["items"][0]
    assert connection["name"] == "Revenue" and connection["tested_at"] is None
    assert alice.get(f"/setups/{alice_resources['setup']}").json()["name"] == "Review"
    talk = alice.get(f"/workflows/{alice_resources['workflow']}/assistant").json()
    assert [item["id"] for item in talk["items"]] == [alice_resources["message"]] and talk["requests_today"] == 1
    assert alice.get(f"/reports/{alice_resources['report']}").status_code == 200
    with session_scope() as db:
        assert len(db.scalars(select(Dataset)).all()) == 1
        assert len(db.scalars(select(Analysis)).all()) == 1
        assert len(db.scalars(select(Report)).all()) == 1


def test_deleting_one_account_leaves_other_accounts_intact(alice_resources, alice, bob, sales_csv):
    bob_dataset = bob.upload(sales_csv, "bobs.csv").json()["id"]
    assert bob.post("/users/me/delete", json={"password": PASSWORD}).status_code == 204
    assert alice.get(f"/datasets/{alice_resources['dataset']}/preview").status_code == 200
    assert alice.get(f"/reports/{alice_resources['report']}").status_code == 200
    with session_scope() as db:
        assert db.get(Dataset, uuid.UUID(bob_dataset)) is None


def test_storage_keys_are_namespaced_by_owner(alice, bob, sales_csv):
    alice_id, bob_id = alice.get("/auth/me").json()["id"], bob.get("/auth/me").json()["id"]
    alice.upload(sales_csv)
    bob.upload(sales_csv)
    with session_scope() as db:
        keys = {str(dataset.user_id): dataset.storage_key for dataset in db.scalars(select(Dataset))}
    assert keys[alice_id].startswith(f"datasets/{alice_id}/") and keys[bob_id].startswith(f"datasets/{bob_id}/")


def test_a_run_only_ever_sees_its_own_dataset(alice, bob, sales_csv, scripted):
    """The worker binds tools to the analysis's dataset; another user's data cannot enter the run."""
    other = b"region,revenue\nSECRET-REGION,999999\n"
    bob.upload(other, "bobs-secret.csv")
    gateway = scripted()
    dataset_id = alice.upload(sales_csv).json()["id"]
    alice.post("/analyses", json={"dataset_id": dataset_id, "question": "Which region leads?"})
    worker.process_next()
    everything_sent = " ".join(str(m.content) for request in gateway.chat_requests for m in request)
    everything_sent += " ".join(str(m.content) for _, request in gateway.structured_requests for m in request)
    assert "SECRET-REGION" not in everything_sent and "999999" not in everything_sent
    assert "8200" in everything_sent


def test_every_route_with_an_id_is_tried_as_the_wrong_user(alice_resources):
    """A new route that takes an id has to be added to the list above.

    The address of a webhook trigger is the one exception. It takes no id but a secret, and whoever
    has that secret is meant to be answered, signed in or not: see tests/test_api_triggers.py.
    """
    tried = {
        (method, re.sub(r"[0-9a-f-]{36}|(?<=/versions/)1", "{}", path))
        for method, path, _, _ in cross_user_requests(alice_resources)
    }
    routes = {
        (method.upper(), re.sub(r"{[^}]+}", "{}", path).removeprefix("/api/v1"))
        for path, methods in app.openapi()["paths"].items()
        for method in methods
        if "{" in path
    }
    assert routes - tried == {("POST", "/hooks/{}")}
