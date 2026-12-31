from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, status

from app.api.deps import CurrentUser, DbSession, Pagination, workflows_on
from app.schemas.workflow import (
    ApprovalList,
    DecisionRequest,
    RetryRequest,
    RunEventOut,
    RunEventsOut,
    RunList,
    RunOut,
    RunSummary,
)
from app.services import workflow_service
from app.workers.workflow_worker import workflow_worker
from app.workflows.planning import RunState

router = APIRouter(tags=["runs"], dependencies=[Depends(workflows_on)])


@router.get("/runs", response_model=RunList)
def list_runs(
    user: CurrentUser,
    db: DbSession,
    page: Pagination,
    workflow_id: Annotated[uuid.UUID | None, Query()] = None,
    status: Annotated[RunState | None, Query()] = None,
) -> RunList:
    items, total = workflow_service.list_runs(
        db, user.id, limit=page.limit, offset=page.offset, workflow_id=workflow_id, status=status
    )
    return RunList(items=[RunSummary.model_validate(item) for item in items], total=total)


@router.get("/runs/{run_id}", response_model=RunOut)
def get_run(run_id: uuid.UUID, user: CurrentUser, db: DbSession) -> RunOut:
    return workflow_service.run_out(db, workflow_service.get_run(db, user.id, run_id))


@router.get("/runs/{run_id}/events", response_model=RunEventsOut)
def get_run_events(
    run_id: uuid.UUID, user: CurrentUser, db: DbSession, after: Annotated[int, Query(ge=0)] = 0
) -> RunEventsOut:
    """The state of the run and of its steps, and the events newer than `after`."""
    run = workflow_service.get_run(db, user.id, run_id)
    events = workflow_service.list_events(db, run, after=after)
    return RunEventsOut(
        status=run.status,
        cancel_requested=run.cancel_requested,
        steps=workflow_service.list_progress(db, run),
        events=[RunEventOut.model_validate(event) for event in events],
    )


@router.post("/runs/{run_id}/cancel", response_model=RunOut)
def cancel_run(run_id: uuid.UUID, user: CurrentUser, db: DbSession) -> RunOut:
    """Stop everything that has not started. A step that is running now still ends."""
    run = workflow_service.get_run(db, user.id, run_id)
    workflow_service.cancel_run(db, run)
    return workflow_service.run_out(db, run)


@router.post("/runs/{run_id}/retry", response_model=RunOut, status_code=status.HTTP_202_ACCEPTED)
def retry_run(run_id: uuid.UUID, payload: RetryRequest, user: CurrentUser, db: DbSession) -> RunOut:
    """Run the failed steps and those after them again. The results of all other steps are kept."""
    run = workflow_service.get_run(db, user.id, run_id)
    workflow_service.retry_run(db, run, send_again=payload.send_again)
    workflow_worker.notify()
    return workflow_service.run_out(db, run)


@router.post("/runs/{run_id}/steps/{step_run_id}/confirm-delivery", response_model=RunOut)
def confirm_delivery(run_id: uuid.UUID, step_run_id: uuid.UUID, user: CurrentUser, db: DbSession) -> RunOut:
    """Mark a message with an unknown outcome as sent, and go on with the steps after it."""
    run = workflow_service.get_run(db, user.id, run_id)
    workflow_service.confirm_delivery(db, run, step_run_id, by=user.name)
    workflow_worker.notify()
    return workflow_service.run_out(db, run)


@router.delete("/runs/{run_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_run(run_id: uuid.UUID, user: CurrentUser, db: DbSession) -> None:
    workflow_service.delete_run(db, workflow_service.get_run(db, user.id, run_id))


@router.get("/approvals", response_model=ApprovalList)
def list_approvals(user: CurrentUser, db: DbSession, page: Pagination) -> ApprovalList:
    """The approvals that wait for an answer, the oldest first."""
    items, total = workflow_service.list_approvals(db, user.id, limit=page.limit, offset=page.offset)
    return ApprovalList(items=items, total=total)


@router.post("/approvals/{approval_id}", response_model=RunOut)
def decide(approval_id: uuid.UUID, payload: DecisionRequest, user: CurrentUser, db: DbSession) -> RunOut:
    """Approve or reject. After a rejection, nothing that waited for the answer runs."""
    run_id = workflow_service.decide(
        db, user, approval_id, approve=payload.decision == "approve", comment=payload.comment
    )
    workflow_worker.notify()
    return workflow_service.run_out(db, workflow_service.get_run(db, user.id, run_id))
