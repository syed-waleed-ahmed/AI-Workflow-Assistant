"""Messages to Slack, webhooks and email.

A webhook receives a POST with a JSON object: `id`, `workflow`, `run_id`, `subject`, `text` and
`sent_at`. Three headers belong to it:

- `Idempotency-Key`: the same as `id`. A message that is sent again keeps it, so a receiver that
  has seen it can answer 200 and do nothing.
- `X-Workflow-Timestamp`: seconds since 1970. A receiver should refuse one that is more than five
  minutes old, so that a recorded request is worth nothing later.
- `X-Workflow-Signature`: `sha256=` and the HMAC-SHA256, in hex, of the timestamp, a full stop and
  the body exactly as received, with the signing secret of the connection as the key:

      expected = hmac.new(secret.encode(), f"{timestamp}.".encode() + body, hashlib.sha256)
      hmac.compare_digest(f"sha256={expected.hexdigest()}", signature)

What an answer means. A message is sent again without asking only when it is certain that it was
not taken:

- 2xx: taken.
- 3xx and 4xx: refused, and it would be again. Redirects are not followed, because the address is
  the one the user agreed to. The exceptions among the 4xx say "not now": 408, 425 and 429.
- 501: the server does not know what to do with a POST, so it did nothing.
- 503 with `Retry-After`: the server itself says that it is not taking requests and when to come back.
- Every other 5xx is unknown. 500 is what a program answers when it fails half-way, possibly after
  the message was posted. 502 and 504 come from a proxy that lost the program behind it, and some
  proxies answer a plain 503 in the same case. A person has to look.
- No connection at all: nothing was sent. A connection that breaks later: unknown.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import re
import time
from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any, NamedTuple

import httpx
from pydantic import SecretStr

from app.connections.base import Message
from app.connections.details import Details, EmailDetails, SlackDetails, WebhookDetails
from app.connections.http_client import Broken, Reply, parse_url, request
from app.connections.network import INTERNET, Network
from app.utils.plain_text import without_control_characters
from app.workflows.errors import OutcomeUnknown, StepError, TransientError

SEND_SECONDS = 30.0
RESEND_URL = "https://api.resend.com"
_NOT_NOW = (408, 425, 429)
_MAX_REASON = 300


class _Refusal(NamedTuple):
    """What the service itself says about a message that it did not take."""

    code: str = ""
    text: str = ""


def send(details: Details, message: Message, *, network: Network = INTERNET, seconds: float = SEND_SECONDS) -> None:
    if isinstance(details, SlackDetails):
        _to_slack(details, message, network, seconds)
    elif isinstance(details, WebhookDetails):
        _to_webhook(details, message, network, seconds)
    elif isinstance(details, EmailDetails):
        _to_email(details, message, network, seconds)
    else:
        raise StepError("This connection cannot send messages.")


def _to_slack(details: SlackDetails, message: Message, network: Network, seconds: float) -> None:
    content = {"text": message.text, "unfurl_links": False, "unfurl_media": False}
    reply = _post(details.url, content, {}, "Slack", network, seconds)
    # Slack explains a refusal in one word, such as "no_service" or "channel_is_archived".
    word = reply.content.decode("utf-8", "replace").strip()
    _judge(reply, "Slack", _Refusal(word, word) if re.fullmatch(r"[a-z_]{1,60}", word) else _Refusal())


def _to_webhook(details: WebhookDetails, message: Message, network: Network, seconds: float) -> None:
    sent_at = datetime.now(UTC).isoformat(timespec="seconds")
    content = {
        "id": message.id,
        "workflow": message.workflow,
        "run_id": message.run_id,
        "subject": message.subject,
        "text": message.text,
        "sent_at": sent_at,
    }
    timestamp, name = str(int(time.time())), f"'{details.target}'"
    signature = sign(details.signing_secret.get_secret_value(), timestamp, _to_json(content))
    headers = {
        "Idempotency-Key": message.id,
        "X-Workflow-Timestamp": timestamp,
        "X-Workflow-Signature": signature,
    }
    # What the server answers is not shown: it may be anything, and the status says enough.
    _judge(_post(details.url, content, headers, name, network, seconds), name, _Refusal())


def _to_email(details: EmailDetails, message: Message, network: Network, seconds: float) -> None:
    content = {
        "from": details.sender,
        "to": list(details.recipients),
        "subject": message.subject,
        "text": message.text,
    }
    headers = {**resend_login(details), "Idempotency-Key": message.id}
    reply = _post(SecretStr(f"{RESEND_URL}/emails"), content, headers, "Resend", network, seconds)
    refusal = resend_refusal(reply, details)
    if refusal.code in ("daily_quota_exceeded", "monthly_quota_exceeded"):
        raise StepError(f"The email was not sent: {refusal.text}")
    if refusal.code in ("concurrent_idempotent_requests", "service_unavailable"):
        raise TransientError("Resend is not taking the email at the moment.")
    _judge(reply, "Resend", refusal)


def sign(secret: str, timestamp: str, body: bytes) -> str:
    return "sha256=" + hmac.new(secret.encode(), f"{timestamp}.".encode() + body, hashlib.sha256).hexdigest()


def resend_login(details: EmailDetails) -> dict[str, str]:
    return {"Authorization": f"Bearer {details.api_key.get_secret_value()}"}


def resend_refusal(reply: Reply, details: EmailDetails) -> _Refusal:
    try:
        content: Any = json.loads(reply.content)
    except ValueError:
        return _Refusal()
    if not isinstance(content, dict):
        return _Refusal()
    text = " ".join(without_control_characters(str(content.get("message", ""))).split())
    text = text.replace(details.api_key.get_secret_value(), "***")
    return _Refusal(str(content.get("name", "")), text[:_MAX_REASON])


def _to_json(content: Mapping[str, Any]) -> bytes:
    return json.dumps(content).encode("ascii")


def _post(
    url: SecretStr, content: Mapping[str, Any], headers: Mapping[str, str], name: str, network: Network, seconds: float
) -> Reply:
    address: httpx.URL = parse_url(url.get_secret_value())
    all_headers = {"Content-Type": "application/json", **headers}
    try:
        return request(
            "POST",
            address,
            seconds=seconds,
            max_bytes=0,
            headers=all_headers,
            content=_to_json(content),
            status_only=True,
            network=network,
        )
    except Broken as exc:
        raise OutcomeUnknown(f"The connection to {name} ended before it confirmed the message.") from exc


def _judge(reply: Reply, name: str, refusal: _Refusal) -> None:
    """See the top of this file for the reasons."""
    status = reply.status
    if 200 <= status < 300:
        return
    said = f"status {status}" + (f": {refusal.text}" if refusal.text else "")
    if status in _NOT_NOW or (status == 503 and "retry-after" in reply.headers):
        raise TransientError(f"{name} is not taking messages at the moment ({said}).")
    if status >= 500 and status != 501:
        raise OutcomeUnknown(f"{name} answered with an error ({said}), so it is not known whether the message arrived.")
    if 300 <= status < 400:
        raise StepError(f"{name} forwards to another address (status {status}). Enter the final address.")
    raise StepError(f"{name} refused the message ({said}).")
