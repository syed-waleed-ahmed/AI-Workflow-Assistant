"""The secret address of a webhook trigger, and the signature of a request to it.

The address ends in a token, of which only a hash is stored. A sender that also has the signing
secret proves it with one header:

    X-AWA-Signature: t=<seconds since 1970>,v1=<HMAC-SHA256 in hex>

The HMAC is taken over the timestamp, a full stop and the body exactly as it is sent, with the
signing secret as the key:

    timestamp = int(time.time())
    code = hmac.new(secret.encode(), f"{timestamp}.".encode() + body, hashlib.sha256).hexdigest()
    headers = {"X-AWA-Signature": f"t={timestamp},v1={code}"}

Nothing here reads a clock, a setting or the database: the caller passes the time.
"""

from __future__ import annotations

import hashlib
import hmac
import re
import secrets
from typing import Literal

TOLERANCE_SECONDS = 300
SIGNATURE_HEADER = "X-AWA-Signature"

Reason = Literal["missing", "malformed", "expired", "wrong"]

_MAX_HEADER_CHARS = 200
_TIMESTAMP = re.compile(r"[0-9]{1,12}")
_CODE = re.compile(r"[0-9a-fA-F]{64}")


def new_token() -> str:
    """32 random bytes as text that can stand in an address."""
    return secrets.token_urlsafe(32)


def token_hash(token: str) -> str:
    """What the table stores and looks up. The token is random enough for a fast hash, like a session token."""
    return _sha256(token)


def new_signing_secret() -> str:
    return "whsec_" + secrets.token_urlsafe(32)


def sign(secret: str, timestamp: int, body: bytes) -> str:
    """The value of the signature header for this body at this time."""
    return f"t={timestamp},v1={_code(secret, timestamp, body)}"


def check(header: str | None, secret: str, body: bytes, *, now: float) -> Reason | None:
    """None when the signature is right and fresh. Otherwise why not: "missing", "malformed", "expired" or "wrong".

    The code is compared before the time is looked at. Somebody without the secret is therefore
    told "wrong" whatever timestamp they send, and learns nothing about the clock of this server
    or about the age that it accepts. "expired" is only said to a sender who has the secret, or
    who repeats what such a sender once sent. Never raises, whatever the header contains.
    """
    if header is None or not header.strip():
        return "missing"
    parsed = _parse(header)
    if parsed is None:
        return "malformed"
    timestamp, code = parsed
    if not hmac.compare_digest(_code(secret, timestamp, body), code):
        return "wrong"
    if not abs(now - timestamp) <= TOLERANCE_SECONDS:  # written so that a time which is no number is refused
        return "expired"
    return None


def replay_key(value: str) -> str:
    """What is remembered of an accepted request: a hash of its signature header or of its Idempotency-Key.

    A signature can be written in several ways: either order, spaces, capitals, zeros in front of
    the time. All of them give the same key, or a recorded request could be sent again in another
    spelling and count as new.
    """
    parsed = _parse(value)
    return _sha256(value if parsed is None else f"t={parsed[0]},v1={parsed[1]}")


def _parse(header: str) -> tuple[int, str] | None:
    """The timestamp and the code of a signature header in lower case, or None when it is not one."""
    if len(header) > _MAX_HEADER_CHARS:
        return None
    parts: dict[str, str] = {}
    for part in header.split(","):
        name, _, value = part.strip(" \t").partition("=")
        if name in parts:
            return None
        parts[name] = value
    if parts.keys() != {"t", "v1"} or not _TIMESTAMP.fullmatch(parts["t"]) or not _CODE.fullmatch(parts["v1"]):
        return None
    return int(parts["t"]), parts["v1"].lower()


def _code(secret: str, timestamp: int, body: bytes) -> str:
    return hmac.new(_bytes(secret), f"{timestamp}.".encode() + body, hashlib.sha256).hexdigest()


def _sha256(text: str) -> str:
    return hashlib.sha256(_bytes(text)).hexdigest()


def _bytes(text: str) -> bytes:
    # Half a surrogate pair, which a header or an address can be made to contain, has no UTF-8 otherwise.
    return text.encode("utf-8", "surrogatepass")
