"""One valid set of sign-in details for each kind. Every secret in it contains the marker."""

from __future__ import annotations

from typing import Any

MARKER = "s3cret"

DETAILS: dict[str, dict[str, Any]] = {
    "http": {
        "kind": "http",
        "host": "files.example.com",
        "login": {"type": "bearer", "token": f"{MARKER}-token"},
    },
    "postgresql": {
        "kind": "postgresql",
        "host": "db.example.com",
        "database": "shop",
        "user": "reader",
        "password": f"{MARKER}-password",
    },
    "slack": {
        "kind": "slack",
        "url": f"https://hooks.slack.com/services/T1/B1/{MARKER}",
        "label": "#sales",
    },
    "webhook": {
        "kind": "webhook",
        "url": f"https://files.example.com/hook/{MARKER}?key={MARKER}",
        "signing_secret": f"{MARKER}-for-signing",
    },
    "email": {
        "kind": "email",
        "api_key": f"re_{MARKER}",
        "sender": "reports@example.com",
        "recipients": ["ann@example.com", "bob@example.com"],
    },
}
TARGETS = {
    "http": "files.example.com",
    "postgresql": "shop on db.example.com",
    "slack": "#sales on Slack",
    "webhook": "files.example.com",
    "email": "ann@example.com, bob@example.com",
}


def details(kind: str, **changes: Any) -> dict[str, Any]:
    return DETAILS[kind] | changes
