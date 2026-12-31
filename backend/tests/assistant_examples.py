"""Edits and replies as the model of the assistant writes them."""

from __future__ import annotations

import json
from typing import Any

from app.assistant.edits import Edit, NeedEdit, Reply
from tests.workflow_examples import step


def edit(
    action: str, step_id: str, kind: str | None = None, *needs: str, name: str | None = None, **settings: Any
) -> Edit:
    """An edit as the model writes it. Settings given by keyword become the JSON text."""
    parts = [need.partition(":") for need in needs]
    return Edit(
        action=action,  # type: ignore[arg-type]
        step=step_id,
        type=kind,  # type: ignore[arg-type]
        name=name or (step_id.capitalize() if action == "add" else None),
        needs=[NeedEdit(step=other, branch=branch or None) for other, _, branch in parts]  # type: ignore[arg-type]
        if needs or action == "add"
        else None,
        settings=json.dumps(settings) if settings or action == "add" else None,
    )


def total(step_id: str = "total", source: str = "data", column: str = "revenue") -> dict[str, Any]:
    args = {"metrics": [{"column": column, "agg": "sum"}]}
    return step("compute", step_id, source, input=source, tool="aggregate", args=args)


def reply(message: str, *edits: Edit) -> Reply:
    return Reply(message=message, edits=list(edits))
