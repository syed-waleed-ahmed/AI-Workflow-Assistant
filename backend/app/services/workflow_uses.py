"""Which workflows of an owner have a step that names one of their things, such as a connection or a set-up."""

from __future__ import annotations

import uuid
from collections.abc import Mapping
from typing import Any, NamedTuple

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Workflow, WorkflowVersion


class Use(NamedTuple):
    workflow: Workflow
    in_draft: bool
    in_published: bool


def _names(definition: object, field: str, value: uuid.UUID) -> bool:
    """Whether a stored definition has a step whose settings name this id in `field`."""
    steps = definition.get("steps") if isinstance(definition, Mapping) else None
    for step in steps if isinstance(steps, list) else []:
        config: Any = step.get("config") if isinstance(step, Mapping) else None
        if isinstance(config, Mapping) and str(config.get(field, "")).lower() == str(value):
            return True
    return False


def workflows_naming(db: Session, user_id: uuid.UUID, field: str, value: uuid.UUID) -> list[Use]:
    """The owner's workflows with a step that names this id, in the draft or in what runs use, by name."""
    owned = Workflow.user_id == user_id
    running = (Workflow.id == WorkflowVersion.workflow_id) & (Workflow.published_version == WorkflowVersion.number)
    published = {
        row.workflow_id: row.definition
        for row in db.execute(
            select(WorkflowVersion.workflow_id, WorkflowVersion.definition).join(Workflow, running).where(owned)
        )
    }
    uses = []
    for workflow in db.scalars(select(Workflow).where(owned).order_by(Workflow.name, Workflow.id)):
        use = Use(workflow, _names(workflow.draft, field, value), _names(published.get(workflow.id), field, value))
        if use.in_draft or use.in_published:
            uses.append(use)
    return uses
