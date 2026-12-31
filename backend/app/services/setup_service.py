"""Set-ups of the analyst: what a person saves once and chooses for an analysis or a workflow step."""

from __future__ import annotations

import logging
import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.db import count_rows, lock_row, utcnow
from app.core.exceptions import NotFoundError, QuotaExceededError, UnprocessableError
from app.models import AnalystSetup, User
from app.schemas.setup import INSTRUCTIONS_MAX, SetupOptions, SetupRequest, ToolChoice
from app.services.workflow_uses import Use, workflows_naming
from app.workflows.tool_forms import tool_forms

logger = logging.getLogger(__name__)


def options() -> SetupOptions:
    settings = get_settings()
    return SetupOptions(
        tools=[ToolChoice(name=form.name, title=form.title, description=form.description) for form in tool_forms()],
        max_rounds=settings.max_agent_rounds,
        max_tool_calls=settings.max_tool_calls,
        instructions_max=INSTRUCTIONS_MAX,
        max_setups=settings.max_setups_per_user,
    )


def list_setups(db: Session, user_id: uuid.UUID) -> list[AnalystSetup]:
    """All of a person's set-ups, by name. There are few of them, so the list has no pages."""
    statement = select(AnalystSetup).where(AnalystSetup.user_id == user_id)
    return list(db.scalars(statement.order_by(AnalystSetup.name, AnalystSetup.id)))


def find_setup(db: Session, user_id: uuid.UUID, setup_id: uuid.UUID) -> AnalystSetup | None:
    return db.scalar(select(AnalystSetup).where(AnalystSetup.id == setup_id, AnalystSetup.user_id == user_id))


def get_setup(db: Session, user_id: uuid.UUID, setup_id: uuid.UUID) -> AnalystSetup:
    """Fetch a set-up the user owns. Someone else's set-up is reported as not found."""
    setup = find_setup(db, user_id, setup_id)
    if setup is None:
        raise NotFoundError("Set-up not found.")
    return setup


def _within_the_server(payload: SetupRequest) -> None:
    """A set-up can lower the limits of the server, never raise them."""
    settings = get_settings()
    if payload.max_rounds is not None and payload.max_rounds > settings.max_agent_rounds:
        raise UnprocessableError(
            f"This server allows at most {settings.max_agent_rounds} rounds of computations.", code="setup_limit"
        )
    if payload.max_tool_calls is not None and payload.max_tool_calls > settings.max_tool_calls:
        raise UnprocessableError(
            f"This server allows at most {settings.max_tool_calls} computations in an analysis.", code="setup_limit"
        )


def _write(setup: AnalystSetup, payload: SetupRequest) -> None:
    setup.name = payload.name
    setup.instructions = payload.instructions
    setup.tools = list(payload.tools) if payload.tools is not None else None
    setup.max_rounds = payload.max_rounds
    setup.max_tool_calls = payload.max_tool_calls


def create_setup(db: Session, user_id: uuid.UUID, payload: SetupRequest) -> AnalystSetup:
    _within_the_server(payload)
    lock_row(db, User, user_id)
    limit = get_settings().max_setups_per_user
    if count_rows(db, AnalystSetup, AnalystSetup.user_id == user_id) >= limit:
        raise QuotaExceededError(
            f"You have reached the limit of {limit} set-ups. Delete one to create another.",
            code="setup_limit_reached",
        )
    setup = AnalystSetup(user_id=user_id)
    _write(setup, payload)
    db.add(setup)
    db.commit()
    logger.info("set-up created", extra={"setup_id": str(setup.id)})
    return setup


def change_setup(db: Session, setup: AnalystSetup, payload: SetupRequest) -> AnalystSetup:
    """Replace it as a whole. Analyses that were started with it keep the copy they took."""
    _within_the_server(payload)
    _write(setup, payload)
    setup.updated_at = utcnow()
    db.commit()
    return setup


def workflows_using(db: Session, setup: AnalystSetup) -> list[Use]:
    """The owner's workflows that have a step with this set-up, in the draft or in what runs use."""
    return workflows_naming(db, setup.user_id, "setup_id", setup.id)


def delete_setup(db: Session, setup: AnalystSetup) -> None:
    """Delete it, also when a workflow step names it. That step then fails and says why."""
    db.delete(setup)
    db.commit()
    logger.info("set-up deleted", extra={"setup_id": str(setup.id)})


def snapshot(setup: AnalystSetup) -> dict[str, Any]:
    """The copy that an analysis keeps."""
    return {
        "name": setup.name,
        "instructions": setup.instructions,
        "tools": list(setup.tools) if setup.tools is not None else None,
        "max_rounds": setup.max_rounds,
        "max_tool_calls": setup.max_tool_calls,
    }
