"""The routes for workflows, runs and approvals."""

from __future__ import annotations

import uuid
from datetime import timedelta
from typing import Any

import pytest
from sqlalchemy import select, update

from app.core.db import session_scope, utcnow
from app.models import RunEvent, RunStart, StepRun, Workflow, WorkflowRun, WorkflowVersion
from app.services import workflow_service
from app.workers.workflow_worker import HEAVY_STEPS, LIGHT_STEPS, WorkflowWorker
from tests.conftest import PASSWORD
from tests.workflow_examples import approval, condition, step


@pytest.fixture(autouse=True)
def _workflows_on(settings) -> None:
    settings.workflows_enabled = True


def work() -> None:
    worker = WorkflowWorker()
    while worker.collect_analyses() or worker.process_next(LIGHT_STEPS) or worker.process_next(HEAVY_STEPS):
        pass


@pytest.fixture
def definition(alice, sales_csv) -> dict[str, Any]:
    """Sample sales → are there enough rows? → approval."""
    dataset_id = alice.upload(sales_csv).json()["id"]
    return {
        "steps": [
            step("get_data", "sales", source="dataset", dataset_id=dataset_id),
            condition("enough", "sales", path="sales.values.rows"),
            approval("approve", "enough:yes", message="{{ sales.values.rows }} rows. Go on?"),
        ]
    }


@pytest.fixture
def created(alice, definition) -> dict[str, Any]:
    response = alice.post("/workflows", json={"name": "Weekly check", "definition": definition})
    assert response.status_code == 201, response.text
    return response.json()


def publish(client, workflow: dict[str, Any]) -> dict[str, Any]:
    response = client.post(f"/workflows/{workflow['id']}/publish", json={"revision": workflow["revision"]})
    assert response.status_code == 200, response.text
    return response.json()


def run(client, workflow: dict[str, Any]) -> dict[str, Any]:
    response = client.post(f"/workflows/{workflow['id']}/runs")
    assert response.status_code == 202, response.text
    work()
    return client.get(f"/runs/{response.json()['id']}").json()


def steps(run_out: dict[str, Any]) -> dict[str, str]:
    return {item["step_id"]: item["status"] for item in run_out["steps"]}


def test_from_an_empty_draft_to_a_finished_run(alice, definition):
    workflow = alice.post("/workflows", json={"name": "  Weekly \n check "}).json()
    assert workflow["name"] == "Weekly check"
    assert [problem["code"] for problem in workflow["problems"]["errors"]] == ["no_steps"]
    assert alice.post(f"/workflows/{workflow['id']}/runs").json()["error"]["code"] == "not_published"

    saved = alice.patch(f"/workflows/{workflow['id']}", json={"revision": 1, "definition": definition}).json()
    assert saved["problems"]["errors"] == [] and saved["revision"] == 2
    published = publish(alice, saved)
    assert (published["published_version"], published["has_unpublished_changes"]) == (1, False)

    result = run(alice, workflow)
    assert (result["status"], result["version"], result["trigger"]) == ("waiting", 1, "manual")
    assert steps(result) == {"sales": "succeeded", "enough": "succeeded", "approve": "waiting"}

    waiting = alice.get("/approvals").json()
    assert waiting["total"] == 1
    assert (waiting["items"][0]["message"], waiting["items"][0]["workflow_name"]) == ("12 rows. Go on?", "Weekly check")
    decided = alice.post(f"/approvals/{waiting['items'][0]['id']}", json={"decision": "approve", "comment": " ok "})
    assert decided.json()["status"] == "succeeded"
    assert decided.json()["steps"][2]["output"]["values"] == {"decided_by": "Alice", "comment": "ok"}
    assert alice.get("/approvals").json() == {"items": [], "total": 0}

    listed = alice.get("/workflows").json()["items"][0]
    assert listed["last_run"]["id"] == result["id"] and listed["last_run"]["status"] == "succeeded"


def test_events_can_be_read_piece_by_piece(alice, created):
    result = run(alice, publish(alice, created))
    first = alice.get(f"/runs/{result['id']}/events").json()
    assert first["status"] == "waiting" and first["events"][0]["message"] == "The run has started."
    assert steps(first) == {"sales": "succeeded", "enough": "succeeded", "approve": "waiting"}
    assert first["steps"] == [{key: item[key] for key in first["steps"][0]} for item in result["steps"]]
    last = first["events"][-1]["id"]
    assert alice.get(f"/runs/{result['id']}/events", params={"after": last}).json()["events"] == []


def test_publishing_with_errors_names_all_of_them(alice, created, definition):
    definition["steps"][1]["config"]["path"] = "nothing.values.rows"
    definition["steps"][2]["config"]["message"] = ""
    saved = alice.patch(f"/workflows/{created['id']}", json={"revision": 1, "definition": definition}).json()
    for path in ("publish", "test"):
        response = alice.post(f"/workflows/{created['id']}/{path}", json={"revision": saved["revision"]})
        assert response.status_code == 422
        error = response.json()["error"]
        assert error["code"] == "workflow_invalid" and error["message"] == "The workflow has 2 problems to solve first."
        assert [(item["step"], item["code"]) for item in error["details"]["errors"]] == [
            ("enough", "unknown_step"),
            ("approve", "missing_setting"),
        ]


def test_two_tabs_cannot_undo_each_other(alice, created, definition):
    url = f"/workflows/{created['id']}"
    definition["steps"].pop()
    assert alice.patch(url, json={"revision": 1, "definition": definition}).status_code == 200
    late = alice.patch(url, json={"revision": 1, "name": "Old tab"})
    assert late.status_code == 409 and late.json()["error"]["code"] == "workflow_changed"
    assert alice.post(f"{url}/publish", json={"revision": 1}).status_code == 409
    assert alice.get(url).json()["name"] == "Weekly check"
    # A new name is a save like any other: the tab that still shows the old one cannot bring it back.
    renamed = alice.patch(url, json={"revision": 2, "name": "Monthly check"}).json()
    assert renamed["revision"] == 3
    late = alice.patch(url, json={"revision": 2, "name": "Weekly check", "description": "From the older tab."})
    assert late.status_code == 409 and alice.get(url).json()["name"] == "Monthly check"
    assert alice.patch(url, json={"revision": 3, "name": "Monthly check"}).json()["revision"] == 3


def test_a_workflow_that_is_deleted_while_it_is_saved_is_not_found(alice, created, monkeypatch):
    """It was an error of the server, with a trace in the log."""
    url = f"/workflows/{created['id']}"
    lock = workflow_service.lock_row

    def delete_in_another_tab_first(*args: Any) -> None:
        monkeypatch.setattr(workflow_service, "lock_row", lock)
        assert alice.delete(url).status_code == 204
        lock(*args)

    monkeypatch.setattr(workflow_service, "lock_row", delete_in_another_tab_first)
    assert alice.patch(url, json={"revision": 1, "name": "Too late"}).status_code == 404


def test_a_new_name_needs_no_publishing_and_versions_stay_as_they_are(alice, created, definition):
    url = f"/workflows/{created['id']}"
    publish(alice, created)
    renamed = alice.patch(url, json={"revision": 1, "name": "New name"}).json()
    assert (renamed["revision"], renamed["has_unpublished_changes"]) == (2, False)
    publish(alice, renamed)  # nothing to publish: no second version
    assert [item["number"] for item in alice.get(f"{url}/versions").json()["items"]] == [1]

    definition["steps"].pop()
    changed = alice.patch(url, json={"revision": 2, "definition": definition}).json()
    assert changed["has_unpublished_changes"] and changed["published_version"] == 1
    changed = alice.patch(url, json={"revision": 3, "description": "Shorter."}).json()
    assert changed["has_unpublished_changes"]  # a new description does not publish the steps
    assert len(run(alice, changed)["steps"]) == 3
    assert publish(alice, changed)["published_version"] == 2
    assert len(run(alice, changed)["steps"]) == 2
    assert len(alice.get(f"{url}/versions/1").json()["definition"]["steps"]) == 3
    assert alice.get(f"{url}/versions/9").status_code == 404


def test_a_draft_can_be_tested_before_it_is_published(alice, created):
    response = alice.post(f"/workflows/{created['id']}/test", json={"revision": 1})
    assert response.status_code == 202
    work()
    result = alice.get(f"/runs/{response.json()['id']}").json()
    assert (result["is_test"], result["version"], result["status"]) == (True, None, "waiting")


def test_a_run_can_be_cancelled_and_deleted_but_not_the_other_way_round(alice, created):
    result = run(alice, publish(alice, created))
    url = f"/runs/{result['id']}"
    assert alice.delete(url).status_code == 409
    assert alice.delete(f"/workflows/{created['id']}").status_code == 409
    assert alice.post(f"{url}/cancel").json()["status"] == "cancelled"
    assert alice.post(f"{url}/cancel").status_code == 409
    assert alice.post(f"{url}/retry", json={}).status_code == 409
    assert alice.delete(url).status_code == 204
    assert alice.get(url).status_code == 404
    assert alice.delete(f"/workflows/{created['id']}").status_code == 204
    assert alice.get("/workflows").json()["total"] == 0


def test_a_failed_run_can_be_tried_again(alice, definition, sales_csv):
    definition["steps"] = [step("get_data", "latest", source="newest_dataset", name="weekly")]
    created = alice.post("/workflows", json={"name": "Latest", "definition": definition}).json()
    result = run(alice, publish(alice, created))
    assert result["status"] == "failed"
    assert result["steps"][0]["error"] == "There is no dataset with the name 'weekly'."
    alice.upload(sales_csv, "weekly.csv")
    assert alice.post(f"/runs/{result['id']}/retry", json={}).status_code == 202
    work()
    assert alice.get(f"/runs/{result['id']}").json()["status"] == "succeeded"


def test_runs_can_be_filtered(alice, created):
    published = publish(alice, created)
    first, second = run(alice, published), run(alice, published)
    alice.post(f"/runs/{first['id']}/cancel")
    waiting = alice.get("/runs", params={"status": "waiting"}).json()
    assert [item["id"] for item in waiting["items"]] == [second["id"]] and waiting["total"] == 1
    assert alice.get("/runs", params={"workflow_id": created["id"]}).json()["total"] == 2
    assert alice.get("/runs", params={"workflow_id": str(uuid.uuid4())}).json()["total"] == 0
    assert alice.get("/runs", params={"status": "nonsense"}).status_code == 422


def test_limits(alice, created, definition, settings):
    published = publish(alice, created)
    settings.max_active_runs_per_user = 1
    assert alice.post(f"/workflows/{created['id']}/runs").status_code == 202
    busy = alice.post(f"/workflows/{created['id']}/runs")
    assert busy.status_code == 409 and busy.json()["error"]["code"] == "too_many_active_runs"
    work()  # it waits for a person now, which uses nothing
    assert run(alice, published)["status"] == "waiting"
    settings.daily_run_limit = 2
    full = alice.post(f"/workflows/{created['id']}/runs")
    assert full.status_code == 429 and full.json()["error"]["code"] == "daily_run_limit_reached"
    settings.max_workflows_per_user = 1
    assert alice.post("/workflows", json={"name": "Second"}).status_code == 429


def test_the_daily_limit_counts_every_start_and_new_try_whatever_is_deleted(alice, definition, settings):
    """It counted the runs, so deleting one made room for the next, and a new try was never counted."""
    definition["steps"] = [step("get_data", "latest", source="newest_dataset", name="weekly")]
    created = alice.post("/workflows", json={"name": "Latest", "definition": definition}).json()
    published = publish(alice, created)
    settings.daily_run_limit = 3
    first, second = run(alice, published), run(alice, published)
    assert (first["status"], second["status"]) == ("failed", "failed")
    assert alice.delete(f"/runs/{first['id']}").status_code == 204
    assert alice.post(f"/runs/{second['id']}/retry", json={}).status_code == 202
    work()
    for refused in (
        alice.post(f"/workflows/{created['id']}/runs"),
        alice.post(f"/runs/{second['id']}/retry", json={}),
    ):
        assert refused.status_code == 429 and refused.json()["error"]["code"] == "daily_run_limit_reached"
    assert alice.get(f"/runs/{second['id']}").json()["status"] == "failed"
    with session_scope() as db:
        db.execute(update(RunStart).values(created_at=utcnow() - timedelta(hours=25)))
    assert alice.post(f"/workflows/{created['id']}/runs").status_code == 202


def test_only_the_newest_versions_are_kept(alice, created, definition, monkeypatch):
    """Every publishing added a copy of the definition, without an end."""
    monkeypatch.setattr(workflow_service, "MAX_VERSIONS_KEPT", 2)
    url = f"/workflows/{created['id']}"
    workflow = publish(alice, created)
    for number in (2, 3):
        definition["steps"][2]["config"]["message"] = f"Version {number}. Go on?"
        saved = alice.patch(url, json={"revision": workflow["revision"], "definition": definition})
        workflow = publish(alice, saved.json())
    assert [item["number"] for item in alice.get(f"{url}/versions").json()["items"]] == [3, 2]
    assert alice.get(f"{url}/versions/1").status_code == 404
    assert run(alice, workflow)["version"] == 3


def test_a_definition_that_makes_no_sense_is_refused(alice):
    for steps_value in ([{"id": "x"}], "text", [{"id": "a", "name": "A", "type": "shell", "config": {}}]):
        response = alice.post("/workflows", json={"name": "Odd", "definition": {"steps": steps_value}})
        assert response.status_code == 422, steps_value


def test_without_workflows_the_routes_do_not_exist(alice, created, settings):
    settings.workflows_enabled = False
    for path in ("/workflows", f"/workflows/{created['id']}", "/runs", "/approvals"):
        assert alice.get(path).status_code == 404


def test_deleting_the_account_removes_its_workflows(alice, created):
    run(alice, publish(alice, created))
    assert alice.post("/users/me/delete", json={"password": PASSWORD}).status_code == 204
    with session_scope() as db:
        for table in (Workflow, WorkflowVersion, WorkflowRun, StepRun, RunEvent):
            assert db.scalars(select(table)).all() == []


def test_a_test_can_stop_at_a_step_while_the_rest_is_unfinished(alice, definition):
    """The values of a calculation are known only after it has run, and later steps need them."""
    definition["steps"].append(condition("unfinished", "approve", path=""))
    workflow = alice.post("/workflows", json={"name": "Half", "definition": definition}).json()
    route = f"/workflows/{workflow['id']}/test"
    assert alice.post(route, json={"revision": 1}).json()["error"]["code"] == "workflow_invalid"

    started = alice.post(route, json={"revision": 1, "until": "enough"})
    assert started.status_code == 202, started.text
    work()
    result = alice.get(f"/runs/{started.json()['id']}").json()
    assert result["is_test"] and result["status"] == "succeeded"
    assert steps(result) == {"sales": "succeeded", "enough": "succeeded"}
    assert alice.post(route, json={"revision": 1, "until": "nowhere"}).status_code == 404
    assert alice.post(route, json={"revision": 1, "until": "unfinished"}).json()["error"]["code"] == "workflow_invalid"
