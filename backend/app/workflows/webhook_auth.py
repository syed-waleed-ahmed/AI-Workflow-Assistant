"""The secret address of a webhook trigger, and the signature of a request to it.

The address ends in a token, of which only a hash is stored. A sender that also has the signing
secret proves it with the two headers that a webhook message of this product carries (see
`app.connections.delivery`), so that a "Deliver: webhook" step can start another workflow:

    X-Workflow-Timestamp: <seconds since 1970>
    X-Workflow-Signature: sha256=<HMAC-SHA256 in hex>

The HMAC is taken over the timestamp as it stands in its header, a full stop and the body exactly
as it is sent, with the signing secret as the key:

    timestamp = str(int(time.time()))
    code = hmac.new(secret.encode(), f"{timestamp}.".encode() + body, hashlib.sha256).hexdigest()
    headers = {"X-Workflow-Timestamp": timestamp, "X-Workflow-Signature": f"sha256={code}"}

Nothing here reads a clock, a setting or the database: the caller passes the time.
"""

from __future__ import annotations

import hashlib
import hmac
import re
import secrets
from typing import Literal

from app.utils.webhook_signature import sign

TOLERANCE_SECONDS = 300

Reason = Literal["missing", "malformed", "expired", "wrong"]

_MAX_HEADER_CHARS = 200
_TIMESTAMP = re.compile(r"[0-9]{1,12}")
_SIGNATURE = re.compile(r"sha256=[0-9a-fA-F]{64}")


def new_token() -> str:
    """32 random bytes as text that can stand in an address."""
    return secrets.token_urlsafe(32)


def token_hash(token: str) -> str:
    """What the table stores and looks up. The token is random enough for a fast hash, like a session token."""
    return _sha256(token)


def new_signing_secret() -> str:
    return "whsec_" + secrets.token_urlsafe(32)


def check(timestamp: str | None, signature: str | None, secret: str, body: bytes, *, now: float) -> Reason | None:
    """None when the signature is right and fresh. Otherwise why not: "missing", "malformed", "expired" or "wrong".

    `timestamp` and `signature` are the two headers as they arrived. The signature is compared
    before the time is looked at. Somebody without the secret is therefore told "wrong" whatever
    timestamp they send, and learns nothing about the clock of this server or about the age that
    it accepts. "expired" is only said to a sender who has the secret, or who repeats what such a
    sender once sent. Never raises, whatever the two headers and the body contain.
    """
    if timestamp is None or signature is None or not timestamp.strip() or not signature.strip():
        return "missing"
    parsed = _parse(timestamp, signature)
    if parsed is None:
        return "malformed"
    sent_at, written = parsed
    if not hmac.compare_digest(sign(secret, sent_at, body), written):
        return "wrong"
    if not abs(now - int(sent_at)) <= TOLERANCE_SECONDS:  # written so that a time which is no number is refused
        return "expired"
    return None


def replay_key(timestamp: str, signature: str) -> str:
    """What is remembered of an accepted signed request: a hash of its two headers.

    Spaces around them and capitals in the code do not change the key, or a recorded request could
    be sent again in another spelling and count as new. The timestamp has one spelling only: it is
    signed as it is written.
    """
    return _sha256(".".join(_parse(timestamp, signature) or (timestamp, signature)))


def named_key(idempotency_key: str, *, address: str, signed: bool) -> str:
    """What is remembered of an accepted request that names itself: a hash of its Idempotency-Key, taken as it is.

    The name counts for the address that the request came to (`address` is the hash of it), and
    apart for requests that were signed and for those that were not. A request that is taken for a
    repeat starts nothing and is still answered as if all were well. So nobody may be able to leave
    a name behind for a later request: not whoever had the address while it took requests without
    a signature, once one is required, and not whoever had an address or a secret that has been
    replaced since.
    """
    return _sha256(f"{'signed' if signed else 'unsigned'} name at {address}:{idempotency_key}")


def _parse(timestamp: str, signature: str) -> tuple[str, str] | None:
    """The time as it is written and the signature in lower case, or None when the headers are not of that form."""
    if max(len(timestamp), len(signature)) > _MAX_HEADER_CHARS:
        return None
    timestamp, signature = timestamp.strip(" \t"), signature.strip(" \t")
    if not _TIMESTAMP.fullmatch(timestamp) or not _SIGNATURE.fullmatch(signature):
        return None
    return timestamp, signature.lower()  # the form has no capitals outside the code


def _sha256(text: str) -> str:
    # Half a surrogate pair, which a header or an address can be made to contain, has no UTF-8 otherwise.
    return hashlib.sha256(text.encode("utf-8", "surrogatepass")).hexdigest()
