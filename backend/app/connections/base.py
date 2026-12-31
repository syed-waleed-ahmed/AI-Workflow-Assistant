"""What the workflow steps and the connectors have agreed on.

`fetch_file`, `run_query` and `send` raise the errors of `app.workflows.errors`, and nothing else
that a user should read:

- `StepError`: refused or impossible, and it would be again (wrong password, unknown address).
- `TransientError`: nothing was changed at the other end, and it may work in a moment.
- `OutcomeUnknown`, only from `send`: the message had left when the connection broke.
"""

from __future__ import annotations

from typing import NamedTuple


class FetchedFile(NamedTuple):
    filename: str
    content: bytes


class Message(NamedTuple):
    """What a deliver step sends. The text is final: its values are filled in and made harmless."""

    id: str  # stays the same when the message is sent again, so that a receiver can drop a repeat
    subject: str
    text: str
    workflow: str
    run_id: str
