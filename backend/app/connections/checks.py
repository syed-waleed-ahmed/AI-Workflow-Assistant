"""What can be found out about a connection without sending a message to anybody.

For files, Slack and webhooks that is little: the server exists at a public address and proves its
name. Whether a token or a channel is right shows only when it is used, and the sentences say so.
"""

from __future__ import annotations

import json

import httpx

from app.connections import postgres_source
from app.connections.delivery import RESEND_URL, resend_login, resend_refusal
from app.connections.details import Details, EmailDetails, HttpDetails, PostgresDetails, SlackDetails, WebhookDetails
from app.connections.http_client import Broken, reach, request
from app.connections.network import INTERNET, Network
from app.workflows.errors import StepError, TransientError

# Somebody is waiting for the answer, and a thread of the web server with them.
SECONDS = 15.0
_MAX_BYTES = 1024 * 1024


def check(details: Details, *, network: Network = INTERNET) -> str:
    """A sentence about what works. Raises `StepError` or `TransientError` about what does not."""
    if isinstance(details, PostgresDetails):
        return postgres_source.check(details, network=network, seconds=SECONDS)
    if isinstance(details, EmailDetails):
        return _check_email(details, network)
    if isinstance(details, SlackDetails):
        reach(httpx.URL(details.url.get_secret_value()), network=network)
        return "Slack can be reached. Whether the channel takes messages shows with the first one."
    if isinstance(details, WebhookDetails):
        reach(httpx.URL(details.url.get_secret_value()), network=network)
        return f"{details.target} can be reached. Whether it takes messages shows with the first one."
    if isinstance(details, HttpDetails):
        reach(httpx.URL(scheme="https", host=details.host, port=details.port), network=network)
        return f"{details.target} can be reached. The sign-in is used when a file is fetched."
    raise StepError("This connection cannot be tested.")


def _check_email(details: EmailDetails, network: Network) -> str:
    """Ask Resend for the domains of the account: a question that changes nothing."""
    try:
        reply = request(
            "GET",
            httpx.URL(f"{RESEND_URL}/domains"),
            seconds=SECONDS,
            max_bytes=_MAX_BYTES,
            headers=resend_login(details),
            network=network,
        )
    except Broken as exc:
        raise TransientError("Resend did not answer completely. Try again.") from exc
    domain = details.sender.rpartition("@")[2].lower()
    if reply.status == 200:
        verified = _verified_domains(reply.content)
        if domain in verified:
            return f"Resend accepts the API key, and {domain} is verified."
        return f"Resend accepts the API key, but does not list {domain} as a verified domain of the account."
    refusal = resend_refusal(reply, details)
    if refusal.code == "restricted_api_key":
        # The safest kind of key: it can send and nothing else, so not even this question.
        return f"Resend knows the API key. It may only send, so whether {domain} is verified cannot be seen."
    if reply.status == 429 or reply.status >= 500:
        raise TransientError(f"Resend cannot answer at the moment (status {reply.status}).")
    said = f": {refusal.text}" if refusal.text else "."
    raise StepError(f"Resend does not accept the API key (status {reply.status}){said}")


def _verified_domains(content: bytes) -> set[str]:
    try:
        listed = json.loads(content)["data"]
        return {str(entry["name"]).lower() for entry in listed if entry.get("status") == "verified"}
    except (ValueError, KeyError, TypeError, AttributeError):
        return set()
