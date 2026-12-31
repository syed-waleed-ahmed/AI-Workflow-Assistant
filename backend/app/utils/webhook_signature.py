"""The signature of a webhook request, the same in both directions.

A "Deliver: webhook" step signs the message that it sends (`app.connections.delivery`), and a
webhook trigger checks the request that it receives (`app.workflows.webhook_auth`). Both take the
names of the two headers and the signature itself from here, so that the one can be pointed at
the other and the two cannot come to differ.
"""

from __future__ import annotations

import hashlib
import hmac

TIMESTAMP_HEADER = "X-Workflow-Timestamp"
SIGNATURE_HEADER = "X-Workflow-Signature"


def sign(secret: str, timestamp: str, body: bytes) -> str:
    """The value of the signature header: for this body, and for the timestamp header as it is written."""
    return "sha256=" + hmac.new(secret.encode(), f"{timestamp}.".encode() + body, hashlib.sha256).hexdigest()
