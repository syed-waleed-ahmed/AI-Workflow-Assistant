from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, status

from app.api.deps import CurrentUser, DbSession
from app.core.exceptions import NotFoundError
from app.schemas.assistant import AskAssistantRequest, AssistantConversation, AssistantDecision, AssistantMessageOut
from app.services import assistant_service, workflow_service
from app.workers.analysis_worker import worker


def assistant_on() -> None:
    """For routes that do not exist on a server without workflows, or without their assistant."""
    if not assistant_service.enabled():
        raise NotFoundError("Not found.")


router = APIRouter(
    prefix="/workflows/{workflow_id}/assistant", tags=["assistant"], dependencies=[Depends(assistant_on)]
)


@router.get("", response_model=AssistantConversation)
def get_conversation(workflow_id: uuid.UUID, user: CurrentUser, db: DbSession) -> AssistantConversation:
    """What was asked about this workflow and what the assistant answered, with what is left of the daily limit."""
    return assistant_service.conversation(db, workflow_service.get_workflow(db, user.id, workflow_id))


@router.post("", response_model=AssistantMessageOut, status_code=status.HTTP_202_ACCEPTED)
def ask_assistant(
    workflow_id: uuid.UUID, payload: AskAssistantRequest, user: CurrentUser, db: DbSession
) -> AssistantMessageOut:
    """Ask for a change to the draft, or a question about it. Poll `/assistant/{id}` for the answer.

    The answer can hold a proposal: the draft with the edits of the assistant, checked like any draft
    and tried on the saved data. Nothing is changed by it. The builder saves it like any other edit
    when the person accepts it. 409 while an earlier request of the account is being answered, 429
    when the account or the site has no requests left for now.
    """
    workflow = workflow_service.get_workflow(db, user.id, workflow_id)
    message = assistant_service.ask(db, workflow, request=payload.request, definition=payload.definition)
    worker.notify()
    return assistant_service.to_out(message)


@router.delete("", status_code=status.HTTP_204_NO_CONTENT)
def clear_conversation(workflow_id: uuid.UUID, user: CurrentUser, db: DbSession) -> None:
    """Forget the conversation about this workflow. A request that is still being answered stays."""
    assistant_service.clear(db, workflow_service.get_workflow(db, user.id, workflow_id))


@router.get("/{message_id}", response_model=AssistantMessageOut)
def get_message(workflow_id: uuid.UUID, message_id: uuid.UUID, user: CurrentUser, db: DbSession) -> AssistantMessageOut:
    workflow = workflow_service.get_workflow(db, user.id, workflow_id)
    return assistant_service.to_out(assistant_service.get_message(db, workflow, message_id))


@router.patch("/{message_id}", response_model=AssistantMessageOut)
def decide_on_proposal(
    workflow_id: uuid.UUID, message_id: uuid.UUID, payload: AssistantDecision, user: CurrentUser, db: DbSession
) -> AssistantMessageOut:
    """Keep whether the person took the proposal or not. 409 when the answer has no proposal."""
    workflow = workflow_service.get_workflow(db, user.id, workflow_id)
    message = assistant_service.get_message(db, workflow, message_id)
    return assistant_service.to_out(assistant_service.decide(db, message, payload.decision))


@router.delete("/{message_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_message(workflow_id: uuid.UUID, message_id: uuid.UUID, user: CurrentUser, db: DbSession) -> None:
    """Take one request out of the conversation. This also stops one that is still being answered.

    A stopped request still counts for the daily limit, and so do the requests to the AI model that
    it made until then.
    """
    workflow = workflow_service.get_workflow(db, user.id, workflow_id)
    assistant_service.remove(db, assistant_service.get_message(db, workflow, message_id))
