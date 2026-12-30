"""The workflow that the workflow tests share, and short ways to change it.

Sample sales → revenue per month → if the last change is below −10% → approval → webhook.
"""

from __future__ import annotations

import copy
from typing import Any

from app.workflows.definition import WorkflowDefinition

DATASET_ID = "7b0c4b0e-6f0a-4a43-9d0c-2f6f2c1d9a10"
WEBHOOK_ID = "0d9f8f39-3f6e-4a55-8f0e-0a6c5f6a7b21"
DATABASE_ID = "5a1b7c3e-2d64-4c0f-9e59-1f3f0a9b8c32"

SALES_ALERT: dict[str, Any] = {
    "format": 1,
    "steps": [
        {
            "id": "sales",
            "name": "Sample sales",
            "type": "get_data",
            "config": {"source": "dataset", "dataset_id": DATASET_ID},
        },
        {
            "id": "revenue_by_month",
            "name": "Revenue per month",
            "type": "compute",
            "needs": [{"step": "sales"}],
            "config": {
                "input": "sales",
                "tool": "time_series",
                "args": {"date_column": "order_date", "value_column": "revenue", "freq": "M"},
            },
        },
        {
            "id": "big_drop",
            "name": "Big drop?",
            "type": "condition",
            "needs": [{"step": "revenue_by_month"}],
            "config": {
                "check": "value",
                "path": "revenue_by_month.table[last].change_pct",
                "operator": "lt",
                "value": -10,
            },
        },
        {
            "id": "approve",
            "name": "Approve the alert",
            "type": "approval",
            "needs": [{"step": "big_drop", "branch": "yes"}],
            "config": {"message": "Revenue changed by {{ revenue_by_month.table[last].change_pct }}%. Send the alert?"},
        },
        {
            "id": "notify",
            "name": "Send the alert",
            "type": "deliver",
            "needs": [{"step": "approve"}],
            "config": {
                "channel": "webhook",
                "connection_id": WEBHOOK_ID,
                "message": "Revenue in {{ revenue_by_month.values.last_period }} was "
                "{{ revenue_by_month.values.last_value }}, a change of "
                "{{ revenue_by_month.table[last].change_pct }}%.",
            },
        },
    ],
}


def sales_alert(*extra: dict[str, Any], drop: tuple[str, ...] = (), **changes: dict[str, Any]) -> dict[str, Any]:
    """The example as JSON. `changes` replaces fields of a step by its id, `drop` removes steps."""
    data = copy.deepcopy(SALES_ALERT)
    data["steps"] = [{**step, **changes.get(step["id"], {})} for step in data["steps"] if step["id"] not in drop]
    data["steps"] += extra
    return data


def step(kind: str, step_id: str, *needs: str, **config: Any) -> dict[str, Any]:
    """A step as JSON. A need is written as `"other"`, or as `"other:yes"` after a condition."""
    parts = [need.partition(":") for need in needs]
    return {
        "id": step_id,
        "name": step_id.replace("_", " ").capitalize(),
        "type": kind,
        "needs": [{"step": name, "branch": branch or None} for name, _, branch in parts],
        "config": config,
    }


def data(step_id: str = "data", *needs: str) -> dict[str, Any]:
    return step("get_data", step_id, *needs, source="dataset", dataset_id=DATASET_ID)


def approval(step_id: str, *needs: str, message: str = "Go on?") -> dict[str, Any]:
    return step("approval", step_id, *needs, message=message)


def condition(step_id: str, *needs: str, path: str = "data.values.rows") -> dict[str, Any]:
    return step("condition", step_id, *needs, check="value", path=path, operator="gt", value=0)


def workflow(*steps: dict[str, Any]) -> WorkflowDefinition:
    return WorkflowDefinition.model_validate({"steps": list(steps)})
