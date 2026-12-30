"""Messages to Slack, webhooks and email."""

from __future__ import annotations

from app.connections.base import Message
from app.connections.details import Details


def send(details: Details, message: Message) -> None:
    raise NotImplementedError
