"""Optional error tracking with Sentry."""

from __future__ import annotations

from typing import Any

from app import __version__
from app.core.config import Settings
from app.core.logging import without_hook_token


def without_hook_address(event: Any, _hint: Any = None) -> Any:
    """An error in a request to a webhook trigger is reported without its address, which is a secret."""
    request = event.get("request")
    if isinstance(request, dict) and isinstance(request.get("url"), str):
        request["url"] = without_hook_token(request["url"])
    if isinstance(event.get("transaction"), str):
        event["transaction"] = without_hook_token(event["transaction"])
    return event


def configure_error_tracking(settings: Settings) -> None:
    """Report unhandled errors to Sentry when a DSN is configured."""
    if not settings.sentry_dsn:
        return
    import sentry_sdk  # here, so that a deployment without a DSN does not load it

    # Nothing that can hold dataset contents or personal data is sent: no HTTP bodies, local
    # variables, LLM prompts or replies, database query values or queue payloads, and no user
    # details, client IP addresses or cookies. sentry-sdk 3 collects most of these by default
    # (`data_collection`), so each one is turned off here.
    sentry_sdk.init(
        dsn=settings.sentry_dsn,
        environment=settings.environment,
        release=__version__,
        data_collection={
            "user_info": False,
            "cookies": {"mode": "off"},
            # The built-in denylist hides auth, token, key, secret and session headers; these
            # terms also hide every header that carries the visitor's address: X-Forwarded-For,
            # X-Vercel-Forwarded-For, X-Real-IP, the proxy's X-AWA-Client-IP, True-Client-IP and
            # CF-Connecting-IP.
            "http_headers": {
                "request": {"mode": "denylist", "terms": ["forwarded", "real-ip", "client-ip", "connecting-ip"]}
            },
            "http_bodies": [],
            "gen_ai": {"inputs": False, "outputs": False},
            "mcp": {"inputs": False, "outputs": False},
            "database_query_data": False,
            "queues": False,
            "stack_frame_variables": False,
        },
        max_request_body_size="never",
        traces_sample_rate=0.0,
        before_send=without_hook_address,
    )
