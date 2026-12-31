from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, status

from app.api.deps import CurrentUser, DbSession, Pagination, workflows_on
from app.schemas.workflow import (
    CreateWorkflowRequest,
    RevisionRequest,
    RunOut,
    SaveWorkflowRequest,
    TemplateList,
    TestRequest,
    ToolList,
    VersionDetail,
    VersionList,
    VersionOut,
    WorkflowList,
    WorkflowOut,
)
from app.services import workflow_service
from app.workers.workflow_worker import workflow_worker
from app.workflows.templates import templates
from app.workflows.tool_forms import tool_forms

router = APIRouter(prefix="/workflows", tags=["workflows"], dependencies=[Depends(workflows_on)])


@router.get("", response_model=WorkflowList)
def list_workflows(user: CurrentUser, db: DbSession, page: Pagination) -> WorkflowList:
    items, total = workflow_service.list_workflows(db, user.id, limit=page.limit, offset=page.offset)
    return WorkflowList(items=items, total=total)


@router.post("", response_model=WorkflowOut, status_code=status.HTTP_201_CREATED)
def create_workflow(payload: CreateWorkflowRequest, user: CurrentUser, db: DbSession) -> WorkflowOut:
    """Create a workflow. Its steps may be unfinished; `problems` says what is missing."""
    workflow = workflow_service.create_workflow(
        db, user.id, name=payload.name, description=payload.description, definition=payload.definition
    )
    return workflow_service.to_out(db, workflow)


@router.get("/tools", response_model=ToolList)
def list_tools(user: CurrentUser) -> ToolList:
    """The calculations of a compute step, with the fields to fill in for each."""
    return ToolList(items=list(tool_forms()))


@router.get("/templates", response_model=TemplateList)
def list_templates(user: CurrentUser) -> TemplateList:
    """Workflows to start from. Create one by sending a template's definition to `POST /workflows`.

    Each runs on the sample sales, and `problems` names what is left to set: where its message goes.
    """
    return TemplateList(items=list(templates()))


@router.get("/{workflow_id}", response_model=WorkflowOut)
def get_workflow(workflow_id: uuid.UUID, user: CurrentUser, db: DbSession) -> WorkflowOut:
    return workflow_service.to_out(db, workflow_service.get_workflow(db, user.id, workflow_id))


@router.patch("/{workflow_id}", response_model=WorkflowOut)
def save_workflow(
    workflow_id: uuid.UUID, payload: SaveWorkflowRequest, user: CurrentUser, db: DbSession
) -> WorkflowOut:
    """Save the draft. Runs keep using the published version. 409 when it was saved elsewhere meanwhile."""
    workflow = workflow_service.save_workflow(
        db,
        workflow_service.get_workflow(db, user.id, workflow_id),
        revision=payload.revision,
        name=payload.name,
        description=payload.description,
        definition=payload.definition,
    )
    return workflow_service.to_out(db, workflow)


@router.delete("/{workflow_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_workflow(workflow_id: uuid.UUID, user: CurrentUser, db: DbSession) -> None:
    """Delete a workflow with its versions and runs. Analyses and reports that it made stay."""
    workflow_service.delete_workflow(db, workflow_service.get_workflow(db, user.id, workflow_id))


@router.post("/{workflow_id}/publish", response_model=WorkflowOut)
def publish_workflow(workflow_id: uuid.UUID, payload: RevisionRequest, user: CurrentUser, db: DbSession) -> WorkflowOut:
    """Make the draft the version that runs use. 422 with every problem when it has errors."""
    workflow = workflow_service.get_workflow(db, user.id, workflow_id)
    return workflow_service.to_out(db, workflow_service.publish(db, workflow, revision=payload.revision))


@router.get("/{workflow_id}/versions", response_model=VersionList)
def list_versions(workflow_id: uuid.UUID, user: CurrentUser, db: DbSession) -> VersionList:
    versions = workflow_service.list_versions(db, workflow_service.get_workflow(db, user.id, workflow_id))
    return VersionList(items=[VersionOut.model_validate(version) for version in versions])


@router.get("/{workflow_id}/versions/{number}", response_model=VersionDetail)
def get_version(workflow_id: uuid.UUID, number: int, user: CurrentUser, db: DbSession) -> VersionDetail:
    workflow = workflow_service.get_workflow(db, user.id, workflow_id)
    return VersionDetail.model_validate(workflow_service.get_version(db, workflow, number))


@router.post("/{workflow_id}/runs", response_model=RunOut, status_code=status.HTTP_202_ACCEPTED)
def start_run(workflow_id: uuid.UUID, user: CurrentUser, db: DbSession) -> RunOut:
    """Run the published version. Poll `/runs/{id}/events` for progress."""
    run = workflow_service.start_run(db, workflow_service.get_workflow(db, user.id, workflow_id))
    workflow_worker.notify()
    return workflow_service.run_out(db, run)


@router.post("/{workflow_id}/test", response_model=RunOut, status_code=status.HTTP_202_ACCEPTED)
def test_draft(workflow_id: uuid.UUID, payload: TestRequest, user: CurrentUser, db: DbSession) -> RunOut:
    """Run the draft, or its first steps, with real data, but without sending any message."""
    workflow = workflow_service.get_workflow(db, user.id, workflow_id)
    run = workflow_service.start_test(db, workflow, revision=payload.revision, until=payload.until)
    workflow_worker.notify()
    return workflow_service.run_out(db, run)
