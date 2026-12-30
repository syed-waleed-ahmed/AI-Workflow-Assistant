"""The triggers of a workflow for their owner, and the address that a webhook trigger listens on."""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Body, Depends, Header, Request, Response, status
from fastapi.concurrency import run_in_threadpool

from app.api.deps import CurrentUser, DbSession, client_ip, workflows_on
from app.core.config import get_settings
from app.core.db import utcnow
from app.core.exceptions import NotFoundError
from app.core.rate_limit import rate_limiter
from app.schemas.trigger import ChangeTriggerRequest, HookAnswer, NewTrigger, TriggerCreated, TriggerList, TriggerOut
from app.services import trigger_service, workflow_service
from app.utils.webhook_signature import SIGNATURE_HEADER, TIMESTAMP_HEADER
from app.workers.workflow_worker import workflow_worker
from app.workflows.webhook_auth import TOLERANCE_SECONDS

router = APIRouter(tags=["triggers"], dependencies=[Depends(workflows_on)])
# Without sign-in and without a CSRF token: the address itself is the secret, and the signature where one is required.
hooks = APIRouter(prefix="/hooks", tags=["triggers"])

# Requests a minute from one address of the internet to webhook addresses that do not exist.
UNKNOWN_HOOKS_PER_MINUTE = 20


@router.get("/workflows/{workflow_id}/triggers", response_model=TriggerList)
def list_triggers(workflow_id: uuid.UUID, user: CurrentUser, db: DbSession) -> TriggerList:
    workflow = workflow_service.get_workflow(db, user.id, workflow_id)
    return TriggerList(items=trigger_service.list_triggers(db, workflow))


@router.post("/workflows/{workflow_id}/triggers", response_model=TriggerCreated, status_code=status.HTTP_201_CREATED)
def create_trigger(
    workflow_id: uuid.UUID,
    payload: Annotated[NewTrigger, Body(discriminator="kind")],
    user: CurrentUser,
    db: DbSession,
) -> TriggerCreated:
    """Let a schedule, a webhook or an upload start the published version. 409 before the first publishing.

    For a webhook the answer carries `address` and `signing_secret`. No later answer contains them.
    """
    workflow = workflow_service.get_workflow(db, user.id, workflow_id)
    return trigger_service.create_trigger(db, workflow, payload, utcnow())


@router.patch("/triggers/{trigger_id}", response_model=TriggerOut)
def change_trigger(
    trigger_id: uuid.UUID, payload: ChangeTriggerRequest, user: CurrentUser, db: DbSession
) -> TriggerOut:
    """Switch a trigger on or off, or change its schedule, its dataset name or whether it requires a signature."""
    trigger = trigger_service.get_trigger(db, user.id, trigger_id)
    return trigger_service.to_out(db, trigger_service.change_trigger(db, trigger, payload, utcnow()))


@router.delete("/triggers/{trigger_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_trigger(trigger_id: uuid.UUID, user: CurrentUser, db: DbSession) -> None:
    """Delete a trigger. A run that it has started goes on."""
    trigger_service.delete_trigger(db, trigger_service.get_trigger(db, user.id, trigger_id))


@router.post("/triggers/{trigger_id}/rotate", response_model=TriggerCreated)
def rotate_trigger(trigger_id: uuid.UUID, user: CurrentUser, db: DbSession) -> TriggerCreated:
    """Give a webhook a new address and a new signing secret. The old ones stop working at once."""
    return trigger_service.rotate(db, trigger_service.get_trigger(db, user.id, trigger_id))


def _listening(token: str, request: Request, db: DbSession) -> trigger_service.Listening:
    """The webhook behind an address, after the limits for it.

    An address that does not exist, one that is switched off and a server without workflows get
    the same answer, so that nobody can tell them apart. A dependency, because FastAPI then runs
    the query in a thread and before the route, which reads the body.
    """
    settings = get_settings()
    found = trigger_service.find_by_token(db, token) if settings.workflows_enabled else None
    if found is None:
        rate_limiter.check(f"hook-unknown:{client_ip(request)}", UNKNOWN_HOOKS_PER_MINUTE)
        raise NotFoundError("Not found.")
    rate_limiter.check(f"hook:{found.trigger_id}", settings.webhook_requests_per_minute)
    return found


@hooks.post(
    "/{token}",
    response_model=HookAnswer,
    response_model_exclude_none=True,
    status_code=status.HTTP_202_ACCEPTED,
    response_description="A run has started.",
    responses={
        200: {"model": HookAnswer, "description": "This request has started a run before. Nothing is started again."},
        401: {"description": "`signature_invalid`: the signature is missing, malformed, expired or wrong."},
        404: {"description": "No webhook listens on this address, or it is switched off."},
        409: {"description": "`run_active`: the run that this webhook started before is still going."},
        429: {"description": "Too many requests, or a limit of the account. Nothing was started."},
    },
)
async def receive_hook(
    request: Request,
    response: Response,
    db: DbSession,
    found: Annotated[trigger_service.Listening, Depends(_listening)],
    timestamp: Annotated[
        str | None,
        Header(
            alias=TIMESTAMP_HEADER,
            description="For a webhook that requires a signature: when the request was signed, in seconds since "
            f"1970. Accepted when it is at most {TOLERANCE_SECONDS} seconds away from the time of this server.",
        ),
    ] = None,
    signature: Annotated[
        str | None,
        Header(
            alias=SIGNATURE_HEADER,
            description="For a webhook that requires a signature: `sha256=` and the HMAC-SHA256, in hex, of the "
            "timestamp as it stands in its header, a full stop and the body exactly as it is sent, with the signing "
            "secret as the key. The same signed request starts a run once only.",
        ),
    ] = None,
    idempotency_key: Annotated[
        str | None,
        Header(
            alias="Idempotency-Key",
            description="A name that the sender gives the request. A request that repeats a key of the last 24 hours "
            "starts nothing, also when its timestamp and signature are new: a message that is sent again keeps its "
            "key. Where a signature is required, the key counts only in a request whose signature is right.",
        ),
    ] = None,
) -> HookAnswer:
    """Start a run of the workflow behind this address. For senders outside: no sign-in, no CSRF token.

    The signature is the one that a webhook message of a workflow carries, so a "Deliver: webhook"
    step that has this address and the signing secret can start the workflow. The body may be
    anything up to 64 KB. This version uses it only to check the signature: it is not handed to the
    run. A request that is refused starts nothing later either; send it again.
    """
    body = await request.body()
    received = await run_in_threadpool(
        trigger_service.receive,
        db,
        found,
        body=body,
        timestamp=timestamp,
        signature=signature,
        idempotency_key=idempotency_key,
        now=utcnow(),
    )
    if received.status == "duplicate":
        response.status_code = status.HTTP_200_OK
    else:
        workflow_worker.notify()
    return HookAnswer(status=received.status, run_id=received.run_id)
